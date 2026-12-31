import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const cli = resolve(process.env.PAPERCLIP_EXE ?? "build/paperclip");
const runner = process.env.PAPERCLIP_TEST_RUNNER;
const compiler = process.env.PAPER_CLI;
const program = runner ?? cli;
const prefix = runner ? [cli] : [];

async function project(t) {
  const parent = await mkdtemp(join(tmpdir(), "paperclip-cli-"));
  const path = join(parent, "Example Project");
  await mkdir(path);
  t.after(() => rm(parent, { recursive: true, force: true }));
  return path;
}

function run(cwd, ...args) {
  return exec(program, [...prefix, ...args], { cwd, timeout: 60000 });
}

test("reports zero packages for an empty project", async t => {
  const cwd = await project(t);
  await writeFile(join(cwd, "paperclip.json"), '{"manifestVersion":1,"name":"empty-project"}');
  const { stdout } = await run(cwd, "install");
  assert.equal(stdout.trim(), "Installed 0 packages.");
});

function interactive(cwd, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...prefix, "init"], { cwd, timeout: 10000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", data => { stdout += data; });
    child.stderr.setEncoding("utf8").on("data", data => { stderr += data; });
    child.stdin.on("error", reject);
    child.once("error", reject);
    child.once("close", code => {
      if (code === 0) resolve(stdout);
      else reject(new Error("init failed with exit code " + code + "\n" + stderr));
    });
    child.stdin.end(input);
  });
}

test("shows general and command-specific help without side effects", async t => {
  const cwd = await project(t);
  for (const args of [[], ["--help"], ["-h"], ["help"]]) {
    const { stdout } = await run(cwd, ...args);
    assert.match(stdout, /init[\s\S]+install[\s\S]+add[\s\S]+start[\s\S]+help/);
    assert.match(stdout, /https:\/\/clip\.paperlang\.org/);
  }
  for (const command of ["init", "install", "add", "publish", "start"]) {
    for (const args of [["help", command], [command, "--help"], [command, "-h"]]) {
      const { stdout } = await run(cwd, ...args);
      assert.match(stdout, new RegExp("Usage: paperclip " + command));
    }
  }
  await assert.rejects(run(cwd, "bad-command"), /Unknown command/);
  await assert.rejects(readFile(join(cwd, "paperclip.json")), { code: "ENOENT" });
});

test("publish sends only the manifest and allowed files to the registry with a token", async t => {
  const cwd = await project(t);
  await mkdir(join(cwd, "src"));
  const contents = "function main(): void {}\n";
  await writeFile(join(cwd, "src", "main.paper"), contents);
  await writeFile(join(cwd, "local.txt"), "not included");
  await writeFile(join(cwd, "paperclip.json"), JSON.stringify({
    manifestVersion: 1, name: "@example/tool", version: "1.1.0", files: ["src"], main: "./src/main.paper",
  }));
  const token = "pcl_" + "a".repeat(43);
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ method: request.method, url: request.url, headers: request.headers, data: Buffer.concat(chunks) });
    const duplicate = requests.length === 2;
    response.writeHead(duplicate ? 409 : 201, { "Content-Type": "application/json" });
    response.end(JSON.stringify(duplicate ? { error: "@example/tool@1.1.0 already exists" } : {}));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const launch = (token, ...args) => exec(program, [...prefix, "publish", ...args], {
    cwd, env: { ...process.env, PAPERCLIP_TOKEN: token, PAPERCLIP_REGISTRY: origin }, timeout: 60000,
  });
  await assert.rejects(launch(""), /PAPERCLIP_TOKEN/);
  await assert.rejects(launch(token, "--registry", "http://example.org"), /requires an HTTPS registry/);
  const manifestPath = join(cwd, "paperclip.json");
  const validManifest = await readFile(manifestPath, "utf8");
  for (const field of ["name", "version"]) {
    await writeFile(manifestPath, JSON.stringify({ ...JSON.parse(validManifest), [field]: 42 }));
    await assert.rejects(launch(token), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, new RegExp(field + " must be a string"));
      assert.doesNotMatch(error.stderr, /runtime error/);
      return true;
    });
  }
  assert.equal(requests.length, 0);
  await writeFile(manifestPath, validManifest);
  const result = await launch(token, ".", "--registry", origin);
  assert.match(result.stdout, /Published @example\/tool@1\.1\.0/);
  assert.ok(!result.stdout.includes(token));
  const [{ method, url, headers, data }] = requests;
  assert.equal(method, "POST");
  assert.equal(url, "/v1/publish");
  assert.equal(headers.authorization, "Bearer " + token);
  assert.equal(headers["content-type"], "application/x-tar");
  assert.equal(headers["transfer-encoding"], "chunked");

  const files = [];
  for (let offset = 0; data[offset] !== 0;) {
    const name = data.toString("ascii", offset, offset + 100).split("\0")[0];
    const size = parseInt(data.toString("ascii", offset + 124, offset + 135), 8);
    assert.equal(data.toString("ascii", offset + 257, offset + 262), "ustar");
    files.push({ name, content: data.toString("utf8", offset + 512, offset + 512 + size) });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert.deepEqual(files.map(file => file.name), ["paperclip.json", "src/main.paper"]);
  assert.equal(files[1].content, contents);
  await assert.rejects(launch(token), error => {
    assert.match(error.stderr, /already exists/);
    return !error.stderr.includes(token);
  });
  const personal = { ...JSON.parse(files[0].content), name: "personal-tool" };
  await writeFile(join(cwd, "paperclip.json"), JSON.stringify(personal));
  assert.match((await launch(token)).stdout, /Published personal-tool@1\.1\.0/);
  assert.equal(requests.length, 3);
});

test("init supports defaults and interactive metadata without overwriting existing files", async t => {
  const cwd = await project(t);
  const manifestPath = join(cwd, "paperclip.json");
  await run(cwd, "init", "--yes");
  const original = await readFile(manifestPath, "utf8");
  assert.deepEqual(JSON.parse(original), {
    manifestVersion: 1, name: "example-project", version: "1.0.0", description: "",
    main: "./main.paper", files: ["main.paper"], dependencies: {},
  });
  await assert.rejects(run(cwd, "init", "-y"), /already exists/);
  assert.equal(await readFile(manifestPath, "utf8"), original);

  const other = join(cwd, "other");
  await mkdir(other);
  const answers = ["@example/tool", "2.0.1-rc.1", "A Paper tool", "src/main.paper",
    "https://example.org/repo", "paper, tools", "Contributor", "MIT"];
  assert.match(await interactive(other, [...answers, "no"].join("\n") + "\n"), /cancelled/);
  await assert.rejects(readFile(join(other, "paperclip.json")), { code: "ENOENT" });
  await interactive(other, [...answers, "yes"].join("\r\n"));
  assert.deepEqual(JSON.parse(await readFile(join(other, "paperclip.json"), "utf8")), {
    manifestVersion: 1, name: "@example/tool", version: "2.0.1-rc.1", description: "A Paper tool",
    main: "./src/main.paper", files: ["src/main.paper"], repository: "https://example.org/repo",
    keywords: ["paper", "tools"], author: "Contributor", license: "MIT", dependencies: {},
  });
});

test("interactive init reports EOF before an answer", async t => {
  const cwd = await project(t);
  await assert.rejects(interactive(cwd, ""), /exit code 1\s+Input ended\. Use paperclip init -y to accept defaults\./);
  await assert.rejects(readFile(join(cwd, "paperclip.json")), { code: "ENOENT" });
});

const hostToolsUnavailable = runner && process.platform !== "win32" && "Requires native Windows Node.js and PowerShell";

test("start runs hooks and the configured shell command from the project root", { skip: hostToolsUnavailable }, async t => {
  const cwd = await project(t);
  const child = join(cwd, "subdirectory");
  await mkdir(child);
  await writeFile(join(cwd, "inspect.cjs"), [
    'const { basename } = require("node:path");',
    'console.log(JSON.stringify([basename(process.cwd()), ...process.argv.slice(2)]));',
    'if (process.argv[2] === "failure") process.exit(7);',
  ].join("\n"));
  const manifest = join(cwd, "paperclip.json");
  await writeFile(manifest, JSON.stringify({
    manifestVersion: 1, scripts: {
      prestart: "echo prestart",
      start: "node inspect.cjs",
      poststart: "echo poststart",
    },
  }));
  const args = ["has spaces", "", "--help", "a&b", 'say "hi"', "tail\\", "%PATH%!", "бумага"];
  const { stdout } = await run(child, "start", "--", ...args);
  const lines = stdout.trim().split(/\r?\n/);
  assert.deepEqual(lines, ["prestart", JSON.stringify(["Example Project", ...args]), "poststart"]);
  await assert.rejects(run(child, "start", "--", "failure"), error => {
    assert.equal(error.code, 7);
    assert.match(error.stdout, /prestart/);
    assert.doesNotMatch(error.stdout, /poststart/);
    return true;
  });
});

test("start runs a Paper entry point when scripts.start is absent", { skip: hostToolsUnavailable || !compiler }, async t => {
  const cwd = await project(t);
  await run(cwd, "init", "-y");
  await writeFile(join(cwd, "main.paper"), [
    'import { process } from "std:process";',
    'function main(): i32 {',
    '    print(process.argv[1]);',
    '    return 9;',
    '}',
  ].join("\n"));
  await assert.rejects(run(cwd, "start", "--", "hello Paper"), error => {
    assert.equal(error.code, 9, error.stderr);
    assert.equal(error.stdout.trim(), "hello Paper");
    return true;
  });
});
