import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "../content",
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          "three-engine": ["three"],
          "react-runtime": ["react", "react-dom"],
        },
      },
    },
  },
});
