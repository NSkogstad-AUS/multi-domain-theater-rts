import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { copyRuntimeContent } from "./tooling/runtimeContent.mjs";

export default defineConfig({
  publicDir: "../content",
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: {
    copyPublicDir: false,
    rollupOptions: {
      output: {
        manualChunks: {
          "three-engine": ["three"],
          "react-runtime": ["react", "react-dom"],
        },
      },
    },
  },
  plugins: [
    {
      name: "runtime-content-only",
      apply: "build",
      writeBundle(options) {
        copyRuntimeContent(
          fileURLToPath(new URL("../content", import.meta.url)),
          resolve(options.dir ?? "dist"),
        );
      },
    },
  ],
});
