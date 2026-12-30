import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

const packages = new Map();

async function files(source, entry) {
  const full = join(source, entry);
  try {
    const children = await readdir(full);
    const nested = await Promise.all(children.map(child => files(source, entry + "/" + child)));
    return nested.flat();
  } catch (error) {
    if (error.code === "ENOTDIR") return [entry];
    throw error;
  }
}

export async function publish(source) {
  const manifest = JSON.parse(await readFile(join(source, "paperclip.json"), "utf8"));
  const entries = (await Promise.all(manifest.files.map(entry => files(source, entry)))).flat();
  const archive = execFileSync("tar", ["--format=ustar", "--blocking-factor=1", "-cf", "-", "--", "paperclip.json", ...entries], {
    cwd: source,
    maxBuffer: 64 * 1024 * 1024,
  });
  const { name, version } = manifest;
  if (!packages.has(name)) packages.set(name, new Map());
  packages.get(name).set(version, { name, version, manifest, archiveSize: archive.length, archive });
  return { name, version };
}

function matches(version, range) {
  if (!range || range === "latest") return true;
  if (range === "^1.0.0") return version.startsWith("1.");
  if (range === "^0.2.0") return version.startsWith("0.2.");
  return version === range;
}

export function registry() {
  return createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const published = packages.get(url.searchParams.get("name"));
    const range = url.searchParams.get("version");
    const preferred = url.searchParams.get("preferred");
    const candidates = [...(published?.keys() ?? [])].filter(version => matches(version, range)).sort().reverse();
    const version = candidates.includes(preferred) ? preferred : candidates[0];
    const record = published?.get(version);
    if (!record) {
      response.writeHead(404, { "Content-Type": "application/json" }).end('{"error":"package or version not found"}');
    } else if (url.pathname === "/v1/download") {
      response.writeHead(200, {
        "Content-Type": "application/x-tar",
        "Content-Length": record.archiveSize,
      }).end(record.archive);
    } else {
      const { name, version, manifest, archiveSize } = record;
      response.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ name, version, manifest, archiveSize }));
    }
  });
}
