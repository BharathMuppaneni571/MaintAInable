# Building and testing MaintAInable

The repository has two parts:

- `crates/`: the analyzer and the `maintainable` command, in Rust.
- `extension/`: the VS Code extension, in TypeScript. It runs the analyzer as a separate program.

You need git, the Rust toolchain (1.82 or newer, from https://rustup.rs), Node.js 20 or newer, and VS Code.

## The analyzer

```sh
cargo test
cargo build --release          # the extension uses target/release/maintainable
```

The tests check hand-counted metrics in `fixtures/metrics`, scoring, git history, verdicts, the extra checks and duplicate detection against throwaway git repositories.

## The extension

```sh
cd extension
npm install
npm run build
npm run typecheck
npm test                       # unit tests, and a run of the real bundle against this repo
```

To try it in VS Code, open the `extension` folder and press **F5**. A second VS Code window opens with MaintAInable loaded; open any project in it.

`test/smoke.js` checks the same things inside a real VS Code:

```sh
code --extensionDevelopmentPath=$PWD --extensionTestsPath=$PWD/test/smoke.js ..
```

To see the dashboard in a browser without VS Code:

```sh
../target/release/maintainable analyze .. --changes --json report.json
npm run preview -- report.json   # then open dist/preview.html
```

## Packages

Each package carries the analyzer for one platform, so the extension works offline with nothing else to install. `npm run package` builds one for the machine you're on:

```sh
cd extension
npm run package
code --install-extension maintainable-<platform>-0.0.2.vsix
```

For another platform, build its analyzer first and pass it in:

```sh
node scripts/package.mjs --target linux-arm64 --binary path/to/maintainable
```

The targets are `win32-x64`, `win32-arm64`, `darwin-x64`, `darwin-arm64`, `linux-x64` and `linux-arm64`.

To check a package the way a user gets it, with only the files inside the `.vsix`:

```sh
MAINTAINABLE_VSIX=maintainable-linux-x64-0.0.2.vsix npm run test:vsix
```

It unpacks the package, runs its own analyzer on a small git project and checks the results.

### All six at once

The **Package** workflow in `.github/workflows/package.yml` builds and tests all six packages and uploads them as build artifacts. Start it by hand from the Actions tab to build without publishing. A `v*` tag runs it too, and then it also publishes the packages to the Marketplace.

## Commits

Keep the version in `extension/package.json` as it is unless a release is planned. Run `cargo test`, `npm run typecheck` and `npm test` before pushing.
