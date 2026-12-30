# Paperclip

Paperclip installs Paper packages from a [Paperclip registry](https://github.com/Paperclip-lang/paperclip-registry). The CLI and the bundled USTAR reader are written in Paper.

## Usage

Set `PAPERCLIP_REGISTRY` or pass `--registry URL`. The default registry is `http://127.0.0.1:4873`.

```sh
paperclip add @network/fetch --registry https://packages.example.org
paperclip install
paperclip install @network/fetch@0.2.0
```

`install` without arguments reads the local `paperclip.json`. `add` and `install <package...>` add packages to `dependencies` and create the manifest when needed. A bare package name saves the resolved exact version. An explicit SemVer range is preserved. Installation resolves runtime dependencies recursively, includes the project's development dependencies, skips optional packages on 404 and checks peer requirements against the installed versions.

Packages are staged before replacing `paper_modules/`. This first version uses a flat install with one version per package and reports conflicts when the selected versions are incompatible. It performs fresh registry resolution on every install. Package scripts are metadata at this stage.

### Importing a package

The manifest name is `@network/fetch`. Current Paper imports use relative paths into the installed directory.

```typescript
import { fetch } from "./paper_modules/@network/fetch/src/fetch";

function main(): void {
    const response = fetch("https://example.org");
    print(response.status);
}
```

The async entry in the Fetch package requires a Paper compiler with async HTTP. The synchronous example works on Paper 0.1.0.

## Build and test

Use the [Paper v0.1.0 compiler](https://github.com/nedobylskiy/paper-compiler/releases/tag/v0.1.0). Run the registry's `npm ci` in a sibling `paperclip-registry` checkout and put `network-fetch` beside this repo for the integration test.

```sh
export PAPER_CLI=/path/to/unpacked/paper/bin/paper.mjs
node "$PAPER_CLI" build src/main.paper -O2 -o build/paperclip
node --test tests/install.test.mjs
```

The test seeds a local registry, installs `@network/fetch`, resolves a transitive dependency graph and compiles a Paper program using the installed package. The registry and Fetch source checkouts can be overridden with `PAPERCLIP_REGISTRY_SOURCE` and `PAPERCLIP_FETCH_SOURCE`. On Windows set `PAPERCLIP_EXE` to the built EXE. For cross-build tests, also set `PAPERCLIP_TEST_RUNNER` to the Wine launcher.

GitHub Actions build and test Linux and Windows x64 binaries. CI uses a loopback server implementing the registry protocol. Run with `PAPERCLIP_TEST_FIXTURE=1` and GNU tar to use that fixture locally. A push of a `v*` tag adds both executable archives to [GitHub Releases](https://github.com/Paperclip-lang/paperclip/releases). Linux builds require a glibc-based distribution. Windows uses the system UCRT.
