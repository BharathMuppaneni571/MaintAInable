// Builds an installable .vsix for one platform, with the analyzer inside, so
// the extension works offline from the first start: nothing is downloaded.
//
//   npm run package
//       Builds the analyzer for this machine and packages for this machine.
//   npm run package -- --target linux-arm64 --binary path/to/maintainable
//       Packages a binary built elsewhere (CI cross-builds), for that target.
//
// Targets: win32-x64, win32-arm64, darwin-x64, darwin-arm64, linux-x64, linux-arm64.
// Nothing is published; install the file with `code --install-extension`.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const TARGETS = ["win32-x64", "win32-arm64", "darwin-x64", "darwin-arm64", "linux-x64", "linux-arm64"];

const ext = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(ext, "..");
const { values } = parseArgs({ options: { target: { type: "string" }, binary: { type: "string" } } });
const target = values.target ?? `${process.platform}-${process.arch}`;
if (!TARGETS.includes(target)) {
  console.error(`Unknown target ${target}. Use one of: ${TARGETS.join(", ")}.`);
  process.exit(1);
}
const exe = target.startsWith("win32") ? "maintainable.exe" : "maintainable";
const shell = process.platform === "win32"; // npx and cargo are .cmd/.exe shims there
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell });

let binary = values.binary && resolve(values.binary);
if (!binary) {
  if (target !== `${process.platform}-${process.arch}`) {
    console.error(`To package for ${target} on this machine, build the analyzer for it and pass --binary.`);
    process.exit(1);
  }
  run("cargo", ["build", "--release", "-p", "maintainable"], repo);
  binary = join(repo, "target", "release", exe);
}
if (!existsSync(binary)) {
  console.error(`No analyzer at ${binary}.`);
  process.exit(1);
}

// Only this target's analyzer goes in, where the extension looks first.
rmSync(join(ext, "bin"), { recursive: true, force: true });
const dir = join(ext, "bin", target);
mkdirSync(dir, { recursive: true });
copyFileSync(binary, join(dir, exe));
if (!target.startsWith("win32")) chmodSync(join(dir, exe), 0o755);

run("node", ["esbuild.mjs", "--production"], ext);
// The README's pictures and links are relative to extension/, so point vsce there.
const home = "https://github.com/BharathMuppaneni571/MaintAInable";
run("npx", ["--yes", "@vscode/vsce@3", "package", "--no-dependencies", "--target", target,
  "--baseImagesUrl", `${home}/raw/HEAD/extension`, "--baseContentUrl", `${home}/blob/HEAD/extension`], ext);

const { version } = JSON.parse(readFileSync(join(ext, "package.json"), "utf8"));
console.log(`\nInstall it with:\n  code --install-extension maintainable-${target}-${version}.vsix`);
