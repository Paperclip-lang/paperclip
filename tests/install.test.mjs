import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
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
  assert.match(added.stdout.trimEnd(), /Installed 1 package\.$/);
  assert.doesNotMatch(added.stdout, /\r(?!\n)|Downloading|Installing/);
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
  assert.match(all.stdout.trimEnd(), /Installed 3 packages\.$/);
  assert.equal((await getManifest()).description, manifest.description);
  assert.equal(JSON.parse(await readFile(installed("@example", "helper", "paperclip.json"), "utf8")).version, "1.2.0");

  await assert.rejects(cliRun("add", "@network/absent@9.0.0"), error => {
    assert.match(error.stderr, /Cannot resolve/);
    assert.doesNotMatch(error.stdout, /Installed \d+ packages?\./);
    return true;
  });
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

test("globally installs and upgrades commands without modifying the project", async t => {
  const temp = await mkdtemp(join(tmpdir(), "paperclip-global-"));
  const project = join(temp, "project");
  const source = join(temp, "fixture");
  const home = join(temp, "Global Store");
  const data = join(temp, "data");
  const server = registry(data);
  const windows = process.platform === "win32" || Boolean(runner);
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  await mkdir(project);
  await mkdir(join(source, "bin"), { recursive: true });
  await writeFile(join(source, "bin", "tool"), "#!/bin/sh\nprintf '<%s>\\n' \"$1\"\nexit 7\n", { mode: 0o755 });
  await writeFile(join(source, "bin", "tool.cmd"), "@echo off\r\necho [%~1]\r\nexit /b 7\r\n");
  const targets = { linux: "./bin/tool", win32: "./bin/tool.cmd", darwin: "./bin/tool" };
  for (const [name, version, bin] of [
    ["@example/tool", "1.0.0", { "demo-tool": targets }],
    ["@example/tool", "2.0.0", { "new-tool": targets }],
    ["@example/conflict", "1.0.0", { "demo-tool": targets }],
  ]) {
    await writeFile(join(source, "paperclip.json"), JSON.stringify({
      manifestVersion: 1, name, version, files: ["bin"], bin,
    }));
    await publish(source, data);
  }
  const native = windows ? "native.exe" : "native";
  await copyFile(cli, join(source, "bin", native));
  await chmod(join(source, "bin", native), 0o755);
  await writeFile(join(source, "paperclip.json"), JSON.stringify({
    manifestVersion: 1, name: "@example/second", version: "1.0.0", files: ["bin/" + native], bin: "./bin/" + native,
  }));
  await publish(source, data);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const args = ["--registry", "http://127.0.0.1:" + server.address().port];
  const cliRun = (...command) => run(runner ?? cli, [...(runner ? [cli] : []), ...command, ...args], {
    cwd: project, env: { ...process.env, PAPERCLIP_HOME: "../Global Store" }, timeout: 30000,
  });
  const binDir = join(home, "global", "bin");
  const commandEnv = { ...process.env, PATH: binDir + delimiter + process.env.PATH };
  const commandPath = name => join(binDir, name + (windows ? ".cmd" : ""));
  const localManifest = '{ "manifestVersion": 1, "name": "local" }\n';
  await writeFile(join(project, "paperclip.json"), localManifest);
  await assert.rejects(cliRun("install", "-g"), /Specify a package to install globally/);
  const first = await cliRun("install", "-g", "@example/tool@1.0.0");
  assert.match(first.stdout, /add to PATH/);
  assert.match(first.stdout.trimEnd(), /Installed 1 package\.$/);
  if (windows) {
    const active = (await readFile(join(home, "global", ".active"), "utf8")).trim();
    const launcher = join(home, ".global-generations", active, "image", "bin", "demo-tool.cmd");
    assert.match(await readFile(launcher, "utf8"), /%~dp0\.\.\\paper_modules\\@example\\tool\\bin\\tool\.cmd/);
    if (!runner) {
      await assert.rejects(run("cmd.exe", ["/d", "/c", "demo-tool.cmd", "two words"], { cwd: project, env: commandEnv }),
        { code: 7, stdout: "[two words]\r\n" });
    }
  } else {
    assert.equal(await readlink(commandPath("demo-tool")), "../paper_modules/@example/tool/bin/tool");
    await assert.rejects(run("demo-tool", ["two words"], { cwd: project, env: commandEnv }),
      { code: 7, stdout: "<two words>\n" });
  }
  await assert.rejects(cliRun("add", "--global", "@example/conflict"), /Conflicting global command: demo-tool/);
  assert.ok(await lstat(commandPath("demo-tool")));
  await cliRun("add", "--global", "@example/second");
  await cliRun("install", "@example/tool@2.0.0", "--global");
  await assert.rejects(lstat(commandPath("demo-tool")), { code: "ENOENT" });
  assert.ok(await lstat(commandPath("new-tool")));
  assert.ok(await lstat(commandPath("second")));
  if (!runner) {
    const installed = windows ? await run("cmd.exe", ["/d", "/c", "second.cmd", "--help"], { cwd: project, env: commandEnv })
      : await run("second", ["--help"], { cwd: project, env: commandEnv });
    assert.match(installed.stdout, /Paperclip.*Package manager for Paper/);
  }
  assert.equal(await readFile(join(project, "paperclip.json"), "utf8"), localManifest);
  await assert.rejects(stat(join(project, "paper_modules")), { code: "ENOENT" });
});

const hasLinuxPty = process.platform === "linux" && !runner &&
  spawnSync("script", ["--version"]).status === 0;

test("shows byte progress for downloading and installing in a terminal", { skip: !hasLinuxPty }, async t => {
  const project = await mkdtemp(join(tmpdir(), "paperclip-progress-"));
  const source = join(project, "fixture");
  const data = join(project, "data");
  const server = registry(data);
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(project, { recursive: true, force: true });
  });
  await mkdir(source);
  await writeFile(join(source, "index.paper"), "export function answer(): i32 { return 42; }\n");
  await writeFile(join(source, "payload.bin"), Buffer.alloc(256 * 1024));
  await writeFile(join(source, "paperclip.json"), JSON.stringify({
    manifestVersion: 1, name: "@example/progress", version: "1.0.0",
    main: "./index.paper", files: ["index.paper", "payload.bin"],
  }));
  await publish(source, data);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { stdout } = await run("script", ["-qefc",
    'exec "$PAPERCLIP_TEST_CLI" install --registry "$PAPERCLIP_TEST_REGISTRY" @example/progress', "/dev/null"], {
    cwd: project,
    env: { ...process.env, TERM: "xterm", COLUMNS: "50", PAPERCLIP_TEST_CLI: cli,
      PAPERCLIP_TEST_REGISTRY: "http://127.0.0.1:" + server.address().port },
    timeout: 30000,
  });
  for (const phase of ["Downloading", "Installing"]) {
    const frames = [...stdout.matchAll(new RegExp("\\r(" + phase + " [^\\r\\n]+ (\\d+)%)", "g"))];
    assert.equal(Number(frames[0]?.[2]), 0, stdout);
    assert.equal(Number(frames.at(-1)?.[2]), 100, stdout);
    assert.ok(frames.some(frame => Number(frame[2]) > 0 && Number(frame[2]) < 100), stdout);
    assert.ok(frames.every(frame => frame[1].length < 50), stdout);
  }
  assert.match(stdout.trimEnd(), /Installed 1 package\.$/);
});

test("the installed Paperclip command can update itself with the global directory in use", async t => {
  const temp = await mkdtemp(join(tmpdir(), "paperclip-self-update-"));
  const source = join(temp, "fixture");
  const data = join(temp, "data");
  const home = join(temp, "Global Store");
  const server = registry(data);
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  const manifest = JSON.parse(await readFile(new URL("../packaging/paperclip.json", import.meta.url), "utf8"));
  const windows = process.platform === "win32" || Boolean(runner);
  const targets = manifest.bin.paperclip;
  const native = windows ? targets.win32 : targets.linux;
  const other = windows ? targets.linux : targets.win32;
  await mkdir(join(source, "bin"), { recursive: true });
  await copyFile(cli, join(source, native));
  await chmod(join(source, native), 0o755);
  await writeFile(join(source, other), "Unused target for this test platform.\n");
  await writeFile(join(source, "README.md"), "# Paperclip\n");
  await copyFile(new URL("../LICENSE", import.meta.url), join(source, "LICENSE"));
  for (const notice of ["OPENSSL-LICENSE-LINUX.txt", "OPENSSL-LICENSE-WINDOWS.txt"]) {
    await writeFile(join(source, notice), "OpenSSL license notice fixture.\n");
  }
  const publishVersion = async version => {
    await writeFile(join(source, "paperclip.json"), JSON.stringify({ ...manifest, version }));
    await publish(source, data);
  };
  await publishVersion("0.2.0");
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const remote = ["--registry", "http://127.0.0.1:" + server.address().port];
  const global = join(home, "global");
  const bin = join(global, "bin");
  const options = {
    cwd: temp,
    env: { ...process.env, PAPERCLIP_HOME: "Global Store", PATH: bin + delimiter + process.env.PATH },
    timeout: 30000,
  };
  const install = ["install", "-g", "paperclip", ...remote];
  const activeImage = async () => {
    if (!windows) return global;
    const active = await readFile(join(global, ".active"), "utf8").catch(error => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    return active ? join(home, ".global-generations", active.trim(), "image") : global;
  };
  const installed = async (...args) => {
    if (runner) return run(runner, [join(await activeImage(), "paper_modules", "paperclip", native), ...args], options);
    if (windows) return run("cmd.exe", ["/d", "/c", "paperclip.cmd", ...args], options);
    return run("paperclip", args, options);
  };
  if (windows) {
    const legacy = join(global, "paper_modules", "paperclip", native);
    await mkdir(join(global, "paper_modules", "paperclip", "bin"), { recursive: true });
    await mkdir(bin);
    await copyFile(cli, legacy);
    await writeFile(join(global, "paperclip.json"), JSON.stringify({
      manifestVersion: 1, dependencies: { paperclip: "0.2.0" },
    }));
    await writeFile(join(bin, "paperclip.cmd"),
      '@echo off\r\n@setlocal DisableDelayedExpansion\r\n"%~dp0..\\paper_modules\\paperclip\\bin\\paperclip.exe" %*\r\n');
  } else {
    await run(cli, install, options);
  }
  const hold = windows && !runner ? spawn(process.execPath, ["-e", 'console.log("ready"); setInterval(() => {}, 1000)'],
    { cwd: global }) : null;
  try {
    if (hold) await once(hold.stdout, "data");
    for (const version of ["0.2.1", "0.2.2", "0.2.3"]) {
      await publishVersion(version);
      assert.ok((await installed(...install)).stdout.includes("paperclip@" + version));
      const active = JSON.parse(await readFile(join(await activeImage(), "paper_modules", "paperclip", "paperclip.json"), "utf8"));
      assert.equal(active.version, version);
      await assert.rejects(lstat(join(home, ".global-lock")), { code: "ENOENT" });
      assert.match((await installed("--help")).stdout, /Package manager for Paper/);
    }
    if (windows) assert.equal((await readdir(join(home, ".global-generations"))).length, 2);
  } finally {
    if (hold) {
      const ended = once(hold, "exit");
      hold.kill();
      await ended;
    }
  }
});
