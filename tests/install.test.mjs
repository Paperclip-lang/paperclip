import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";

const run = promisify(execFile);
const registryRoot = resolve(process.env.PAPERCLIP_REGISTRY_SOURCE ?? "../paperclip-registry");
const fetchRoot = resolve(process.env.PAPERCLIP_FETCH_SOURCE ?? "../network-fetch");
const compiler = process.env.PAPER_CLI;
const runner = process.env.PAPERCLIP_TEST_RUNNER;
const cli = resolve(process.env.PAPERCLIP_EXE ?? "build/paperclip");
const fixture = process.env.PAPERCLIP_TEST_FIXTURE === "1";
const { publish } = await import(fixture ? "./fixture-registry.mjs" : pathToFileURL(join(registryRoot, "src/publish.mjs")));
const { registry } = await import(fixture ? "./fixture-registry.mjs" : pathToFileURL(join(registryRoot, "src/server.mjs")));

test("installs and imports @network/fetch by name, resolves transitive dependencies and preserves a prior install on failure", async t => {
  assert.ok(compiler, "PAPER_CLI must point to the Paper v0.2.0 compiler's bin/paper.mjs");
  const temp = await mkdtemp(join(tmpdir(), "paperclip-e2e-"));
  const project = join(temp, "project");
  const source = join(temp, "fixture");
  const data = join(temp, "data");
  const server = registry(data);
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  await mkdir(project);
  await mkdir(source);
  const fetchPackage = await publish(fetchRoot, data);
  assert.equal(fetchPackage.name, "@network/fetch");
  await writeFile(join(source, "index.paper"), "export function answer(): i32 { return 42; }\n");
  for (const [name, version, dependencies, peerDependencies] of [
    ["@example/helper", "1.1.0", {}, {}],
    ["@example/helper", "1.2.0", { "@example/wrapper": "^1.0.0" }, {}],
    ["@example/wrapper", "1.0.0", { "@example/helper": "^1.0.0" }, { "@network/fetch": "^0.2.0" }],
  ]) {
    await writeFile(join(source, "paperclip.json"), JSON.stringify({
      manifestVersion: 1, name, version, files: ["index.paper"], main: "./index.paper", dependencies, peerDependencies,
    }));
    await publish(source, data);
  }
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const args = ["--registry", "http://127.0.0.1:" + server.address().port];
  const cliRun = (...command) => run(runner ?? cli, [...(runner ? [cli] : []), ...command, ...args],
    { cwd: project, timeout: 30000 });
  const manifestPath = join(project, "paperclip.json");
  const getManifest = async () => JSON.parse(await readFile(manifestPath, "utf8"));
  const installed = (...parts) => join(project, "paper_modules", ...parts);

  const added = await cliRun("add", "@network/fetch");
  assert.match(added.stdout, /@network\/fetch@0\.2\.0/);
  const manifest = await getManifest();
  assert.equal(manifest.dependencies["@network/fetch"], "0.2.0");
  assert.equal(await readFile(installed("@network", "fetch", "src", "fetch.paper"), "utf8"),
    await readFile(join(fetchRoot, "src", "fetch.paper"), "utf8"));

  manifest.description = "preserved by Paperclip";
  manifest.dependencies["@example/wrapper"] = "^1.0.0";
  manifest.optionalDependencies = { "missing-optional": "1.0.0" };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const all = await cliRun("install");
  assert.match(all.stdout, /@example\/helper@1\.2\.0/);
  assert.equal((await getManifest()).description, manifest.description);
  assert.equal(JSON.parse(await readFile(installed("@example", "helper", "paperclip.json"), "utf8")).version, "1.2.0");

  await assert.rejects(cliRun("add", "@network/absent@9.0.0"), /Cannot resolve/);
  assert.deepEqual(await getManifest(), manifest);
  assert.ok((await stat(installed("@network", "fetch", "src", "fetch.paper"))).isFile());

  const usage = join(project, "main.paper");
  const url = "http://127.0.0.1:" + server.address().port + "/v1/packages?name=%40network%2Ffetch";
  await writeFile(usage, `
    import { fetch } from "@network/fetch";
    function main(): void {
      const result = fetch("${url}");
      print(result.ok);
      print(result.status);
    }
  `);
  const { stdout } = await run(process.execPath, [compiler, "run", usage], { cwd: project, timeout: 30000 });
  assert.equal(stdout.replaceAll("\r\n", "\n"), "true\n200\n");
});
