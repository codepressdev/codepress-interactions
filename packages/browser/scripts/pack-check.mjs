// Checks the files npm would publish: the built entry points, types, license and
// README, and nothing else (no sources, tests or environment files). Then checks
// the boot module: at most 400 bytes minified and gzipped, and kept by a bundler
// although nothing is imported from it.
import { buildSync, transformSync } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8" }),
);
const files = pack.files.map((file) => file.path).sort();
const required = [
  "LICENSE",
  "README.md",
  "package.json",
  "dist/index.js",
  "dist/index.cjs",
  "dist/index.d.ts",
  "dist/index.d.cts",
  "dist/detect.js",
  "dist/detect.cjs",
  "dist/detect.d.ts",
  "dist/detect.d.cts",
  "dist/page-script.js",
  "dist/page-script.cjs",
  "dist/page-script.d.ts",
  "dist/page-script.d.cts",
  "dist/renders.js",
  "dist/renders.cjs",
  "dist/renders.d.ts",
  "dist/renders.d.cts",
  "dist/renders-boot.js",
  "dist/renders-boot.cjs",
  "dist/renders-boot.d.ts",
  "dist/renders-boot.d.cts",
];
const missing = required.filter((file) => !files.includes(file));
const unexpected = files.filter(
  (file) => !required.includes(file) && !/^dist\/[\w.-]+\.(js|cjs|d\.ts|d\.cts|map)$/.test(file),
);
console.log(`${pack.name}@${pack.version}: ${files.length} files, ${pack.size} bytes packed`);
for (const file of files) console.log(`  ${file}`);
if (missing.length || unexpected.length) {
  console.error(`missing: ${missing.join(", ") || "none"}; unexpected: ${unexpected.join(", ") || "none"}`);
  process.exit(1);
}

const BOOT_MAX_GZIP = 400;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const file of ["dist/renders-boot.js", "dist/renders-boot.cjs"]) {
  const { code } = transformSync(readFileSync(resolve(root, file), "utf8"), { minify: true, target: "es2022" });
  const gzip = gzipSync(code).byteLength;
  console.log(`${file}: ${Buffer.byteLength(code)} bytes minified, ${gzip} gzipped (at most ${BOOT_MAX_GZIP})`);
  if (gzip > BOOT_MAX_GZIP) process.exit(1);
}
const app = buildSync({
  stdin: { contents: `import "${pack.name}/renders-boot";`, resolveDir: root },
  bundle: true,
  format: "esm",
  write: false,
}).outputFiles[0].text;
if (!app.includes("onCommitFiberRoot")) {
  console.error("a bundler drops the boot module: see sideEffects in package.json");
  process.exit(1);
}
