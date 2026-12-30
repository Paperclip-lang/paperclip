# Paperclip

Paperclip installs Paper packages from a [Paperclip registry](https://github.com/Paperclip-lang/paperclip-registry). The CLI and the bundled USTAR reader are written in Paper.

[Paperclip website](https://clip.paperlang.org)

## Usage

Run `paperclip --help` for the command list or `paperclip help start` for help with a specific command.

### Create and start a project

    paperclip init
    paperclip init -y
    paperclip start
    paperclip start -- arg1 "two words"

`init` prompts for package metadata and shows the new `paperclip.json` for confirmation. Use `-y` or `--yes` for defaults. The default name comes from the current directory and the default entry point is `./main.paper`. Add that source file or set `main` to your existing Paper entry point.

`start` looks for the nearest `paperclip.json` in the current directory or its parents and runs from that project root. Add a shell command to `scripts.start` to customize startup. It runs optional `scripts.prestart` before starting and `scripts.poststart` after success. Arguments after `--` go to the start command, and Paperclip returns its exit status.

When `scripts.start` is absent, Paperclip uses `paper run` on the manifest's `main` path, defaulting to `./main.paper`. Put the Paper compiler on `PATH` or set `PAPER_CLI` to the compiler's `bin/paper.mjs`. On Windows, `start` uses Windows PowerShell to launch `cmd.exe` with inherited standard streams. On Linux, it uses the system shell.

### Install packages

Set `PAPERCLIP_REGISTRY` or pass `--registry URL`. The default registry is `https://registry.paperlang.org`.

```sh
paperclip add @network/fetch
paperclip install
paperclip install @network/fetch@0.2.0
```

`install` without arguments reads the local `paperclip.json`. `add` and `install <package...>` add packages to `dependencies` and create the manifest when needed. A bare package name saves the resolved exact version. An explicit SemVer range is preserved. Installation resolves runtime dependencies recursively, includes the project's development dependencies, skips optional packages on 404 and checks peer requirements against the installed versions.

Packages are staged before replacing `paper_modules/`. This first version uses a flat install with one version per package and reports conflicts when the selected versions are incompatible. It performs fresh registry resolution on every install. Installation does not run package scripts.

### Importing a package

After `paperclip install`, Paper v0.2.0 resolves `@network/fetch` through `paper_modules/` and the package manifest.

```typescript
import { fetch } from "@network/fetch";

function main(): void {
    const response = fetch("https://example.org");
    print(response.status);
}
```

Use `@network/fetch/async` for the async entry. On the Paper `v0.1.0` release, use `./paper_modules/@network/fetch/src/fetch` for the synchronous API.

## Build and test

Use the [Paper v0.2.0 compiler](https://github.com/nedobylskiy/paper-compiler/releases/tag/v0.2.0) and put the released [Paperclip v0.1.0](https://github.com/Paperclip-lang/paperclip/releases/tag/v0.1.0) on your PATH to install the build dependencies. Run the registry's `npm ci` in a sibling `paperclip-registry` checkout and put `network-fetch` beside this repo for the integration test.

```sh
export PAPER_CLI=/path/to/unpacked/paper/bin/paper.mjs
paperclip install
node "$PAPER_CLI" build src/main.paper -O2 -o build/paperclip
node --test tests/*.test.mjs
```

The test seeds a local registry, installs `@network/fetch`, resolves a transitive dependency graph and compiles and runs a Paper program that imports the installed package by name. The registry and Fetch source checkouts can be overridden with `PAPERCLIP_REGISTRY_SOURCE` and `PAPERCLIP_FETCH_SOURCE`. On Windows set `PAPERCLIP_EXE` to the built EXE. For cross-build tests, also set `PAPERCLIP_TEST_RUNNER` to the Wine launcher.

GitHub Actions build and test Linux and Windows x64 binaries. CI uses a loopback server implementing the registry protocol. Run with `PAPERCLIP_TEST_FIXTURE=1` and GNU tar to use that fixture locally. A push of a `v*` tag adds both executable archives to [GitHub Releases](https://github.com/Paperclip-lang/paperclip/releases). Linux builds require a glibc-based distribution. Windows uses the system UCRT.
