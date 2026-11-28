import { readFile, mkdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const license = (await readFile(new URL("node_modules/@maplibre/mlt/LICENSE.txt", root), "utf8")).replaceAll("*/", "* /").trim();

await mkdir(new URL("vendor/", root), { recursive: true });
await build({
  entryPoints: ["@maplibre/mlt"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node26",
  outfile: new URL("vendor/mlt.js", root).pathname,
  banner: { js: `/*!\n@maplibre/mlt\n\n${license}\n*/` },
  logLevel: "warning",
});
await writeFile(new URL("vendor/mlt.d.ts", root), "export * from \"@maplibre/mlt\";\n");
