import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function minifyCssPlugin() {
  return {
    name: "verso-minify-css",
    setup(build) {
      build.onLoad({ filter: /\.css$/ }, async (args) => {
        const source = await readFile(args.path, "utf8");
        const { code } = await esbuild.transform(source, { loader: "css", minify: true });
        return { contents: code.trim(), loader: "text" };
      });

      build.onLoad({ filter: /[/\\]src[/\\]styles\.ts$/ }, async (args) => {
        const source = await readFile(args.path, "utf8");
        const match = source.match(/export const overlayCss = `([\s\S]*?)`;/);
        if (!match) {
          throw new Error(`Could not locate overlayCss template literal in ${args.path}`);
        }
        const { code } = await esbuild.transform(match[1], { loader: "css", minify: true });
        return {
          contents: `export const overlayCss = ${JSON.stringify(code.trim())};\n`,
          loader: "ts",
        };
      });
    },
  };
}

export async function buildBundle({ outfile = path.join(ROOT, "dist", "verso.js"), metafilePath } = {}) {
  const result = await esbuild.build({
    entryPoints: [path.join(ROOT, "src", "index.ts")],
    bundle: true,
    format: "esm",
    target: "es2022",
    minify: true,
    metafile: true,
    outfile,
    plugins: [minifyCssPlugin()],
  });
  if (metafilePath && result.metafile) {
    await writeFile(metafilePath, JSON.stringify(result.metafile, null, 2));
  }
  return result;
}

function arg(name) {
  const prefix = `--${name}=`;
  const eq = process.argv.find((a) => a.startsWith(prefix));
  if (eq) return eq.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outfile = arg("outfile") ?? path.join(ROOT, "dist", "verso.js");
  const metafilePath = arg("metafile");
  const result = await buildBundle({ outfile, metafilePath });
  const output = Object.values(result.metafile.outputs)[0];
  console.log(`  ${path.relative(ROOT, outfile)}  ${(output.bytes / 1024).toFixed(1)}kb`);
}
