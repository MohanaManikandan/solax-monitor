import { defineConfig } from "vite";

// The dev server hands every API request to the solax server.
export default defineConfig({
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8081", "/healthz": "http://127.0.0.1:8081" } },
});
