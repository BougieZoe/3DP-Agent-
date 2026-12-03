import path from "node:path";
import { fileURLToPath } from "node:url";

// Resolves the directory this code should treat as "next to me", under BOTH runtimes:
// - ESM / tsx dev: `__dirname` is undefined → falls back to import.meta.url (source folder).
// - esbuild CJS bundle: `__dirname` is defined → used directly, i.e. `dist/`. The build
//   script passes `--define:import.meta={}` so the ESM branch is a known dead branch and
//   esbuild stops emitting `empty-import-meta`; every file spliced onto `currentDir`
//   (mesh_process.py, colmapPipeline.mjs, the Swift sources) is copied into `dist/`.
export const currentDir: string = (() => {
  if (typeof __dirname !== "undefined") return __dirname;
  return path.dirname(fileURLToPath(import.meta.url));
})();
