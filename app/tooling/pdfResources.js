import { readdirSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";

// Keep the engine's named resources local in both development and packaged builds.
/** @returns {import("vite").Plugin} */
export function pdfResources() {
  /** @type {Map<string, URL>} */
  const files = new Map();
  for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs", "images"]) {
    const root = new URL(`../node_modules/pdfjs-dist/${directory === "images" ? "web/images" : directory}/`, import.meta.url);
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile()) {
        files.set(`/pdf-resources/${directory}/${entry.name}`, new URL(entry.name, root));
      }
    }
  }
  return {
    name: "pdf-resources",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = files.get(req.url?.split("?")[0] ?? "");
        if (!file) return next();
        const mime = new Map([[".wasm", "application/wasm"], [".js", "text/javascript"], [".svg", "image/svg+xml"], [".png", "image/png"]]);
        res.setHeader("Content-Type", mime.get(extname(file.pathname)) ?? "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const [name, path] of files) {
        this.emitFile({ type: "asset", fileName: name.slice(1), source: readFileSync(fileURLToPath(path)) });
      }
    },
  };
}
