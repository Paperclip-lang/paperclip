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

In an interactive terminal, Paperclip displays byte-based progress bars while each package archive downloads and extracts. After a successful local or global install it reports the number of packages installed, including dependencies. Redirected output contains the package names and the summary.

### Publish a package

Create a publishing token in your registry account and set `PAPERCLIP_TOKEN` in your environment. From the directory containing `paperclip.json`, run:

```sh
paperclip publish
```

Use `paperclip publish /path/to/checkout` to publish a different directory. Set `PAPERCLIP_REGISTRY` or pass `--registry URL` to use another registry. Publishing uses HTTPS, with HTTP accepted for local loopback testing.

The manifest must specify the package name, its version, and the files to include. Publish a personal package as `package-name`. The first successful publication claims an available name for your account. Only the owner can update or delete it. Publish an organization package as `@organization/package` if you own the organization or belong to it. Every update requires a SemVer version greater than all previous releases of the package, including prereleases and deleted releases.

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

### Global commands

```sh
paperclip install --global @example/tool
```

`-g` and `--global` work with `install` and `add`. Paperclip prints the commands directory to add to your `PATH`. It defaults to `$HOME/.paperclip/global/bin` on Linux and `%LOCALAPPDATA%\Paperclip\global\bin` on Windows. Set `PAPERCLIP_HOME` to use a different installation directory. The global dependency graph is stored outside the current project.

A package can declare several commands in `paperclip.json`. Each command can use one shared path or specify targets by platform:

```json
{
  "manifestVersion": 1,
  "name": "@example/tool",
  "version": "1.0.0",
  "files": ["bin"],
  "bin": {
    "tool": {
      "linux": "./bin/tool",
      "win32": "./bin/tool.exe"
    }
  }
}
```

For one command named after the package, use `"bin": "./bin/tool"`. In a command map, a string also sets a shared path for that command. Paths must be bundled files relative to the package. Windows targets must end in `.exe`, `.cmd`, or `.bat`. Packages that only expose commands can omit `main`.

Paperclip creates symlinks on Linux and `.cmd` launchers on Windows. On Linux, scripts that locate companion files relative to themselves should resolve their own symlink before using its directory. Only explicitly installed packages expose commands. A command name shared by two packages fails installation. Reinstalling a package replaces its exposed commands.

Windows keeps the commands directory in place and switches launchers to a freshly staged package tree. This lets a global install complete while an older executable or working directory is still open. If Paperclip is interrupted during publication, check that no global install is running and remove `.global-lock` under `PAPERCLIP_HOME` (or its default). Retry the install to reuse the saved manifest.

### Install and update Paperclip itself

With a Paperclip binary that supports global installs, run the same command to install Paperclip from the registry or update it to the latest version:

```sh
paperclip install -g paperclip
```

Use `paperclip install -g paperclip@0.2.0` to select an exact version. Put the global commands directory earlier on `PATH` than the directory containing the bootstrap binary so subsequent invocations use the installed version.

The build bundles both x64 executables and the [registry package manifest](packaging/paperclip.json) into `paperclip-package.zip`. Tagged builds use the release tag as the package version. To publish from a registry checkout, extract that ZIP to a directory and run `npm run publish:local -- /path/to/extracted-package` with the registry's `PAPERCLIP_DATA_DIR`.

## Build and test

Build with [Paper v0.8.0 or later](https://github.com/Paperclip-lang/paper-compiler/releases/tag/v0.8.0). The compatibility tests use the [Paper v0.2.0 Node driver](https://github.com/nedobylskiy/paper-compiler/releases/tag/v0.2.0). Put the released [Paperclip v0.1.0](https://github.com/Paperclip-lang/paperclip/releases/tag/v0.1.0) on your PATH to install the build dependencies. Run the registry's `npm ci` in a sibling `paperclip-registry` checkout and put `network-fetch` beside this repo for the integration test.

```sh
export PAPER_CLI=/path/to/paper-v0.2.0/bin/paper.mjs
paperclip install
paper build src/main.paper -O2 -o build/paperclip
node --test tests/*.test.mjs
```

The test seeds a local registry, installs `@network/fetch`, resolves a transitive dependency graph and compiles and runs a Paper program that imports the installed package by name. The registry and Fetch source checkouts can be overridden with `PAPERCLIP_REGISTRY_SOURCE` and `PAPERCLIP_FETCH_SOURCE`. On Windows set `PAPERCLIP_EXE` to the built EXE. For cross-build tests, also set `PAPERCLIP_TEST_RUNNER` to the Wine launcher.

GitHub Actions build and test Linux and Windows x64 binaries. CI uses a loopback server implementing the registry protocol. Run with `PAPERCLIP_TEST_FIXTURE=1` and GNU tar to use that fixture locally. A push of a `v*` tag adds both executable archives to [GitHub Releases](https://github.com/Paperclip-lang/paperclip/releases). Linux builds require a glibc-based distribution. Windows uses the system UCRT.

## License

Paperclip is licensed under the [Apache License 2.0](LICENSE). The binary archives include the applicable OpenSSL licensing notices.
