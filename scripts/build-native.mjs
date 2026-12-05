import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const crateDir = path.join(rootDir, "native", "collab");
const manifestPath = path.join(crateDir, "Cargo.toml");

const platform = process.platform;
const arch = process.arch;
const libName =
  platform === "darwin"
    ? "libmerak_native_collab.dylib"
    : platform === "win32"
      ? "merak_native_collab.dll"
      : "libmerak_native_collab.so";

const outFile = path.join(crateDir, `merak-native-collab.${platform}-${arch}.node`);

console.log(`[merak:native] building Rust yrs N-API addon (${platform}-${arch})...`);
execFileSync("cargo", ["build", "--release", "--manifest-path", manifestPath], {
  cwd: rootDir,
  stdio: "inherit",
});

const builtLib = path.join(crateDir, "target", "release", libName);
if (!existsSync(builtLib)) {
  throw new Error(`Expected built cdylib at ${builtLib}`);
}

copyFileSync(builtLib, outFile);
console.log(`[merak:native] wrote ${path.relative(rootDir, outFile)}`);
