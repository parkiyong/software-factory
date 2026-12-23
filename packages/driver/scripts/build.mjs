import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "dist");
fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "src/bin/main.ts")],
  outfile: path.join(outDir, "driver.mjs"),
  bundle: true,
  platform: "node",
  target: "node26",
  format: "esm",
  sourcemap: false,
  minify: false,
});

await esbuild.build({
  entryPoints: [path.join(root, "src/report-mcp/main.ts")],
  outfile: path.join(outDir, "report-mcp.mjs"),
  bundle: true,
  platform: "node",
  target: "node26",
  format: "esm",
  sourcemap: false,
  minify: false,
});

console.log("Built driver.mjs and report-mcp.mjs");
