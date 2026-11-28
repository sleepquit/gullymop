import { defineConfig } from "vite";

const target = process.env["GULLYMOP_SERVER"] ?? "http://localhost:8787";

export default defineConfig({
  base: "./",
  // JSX is compiled by esbuild for Preact; no Babel plugin needed.
  esbuild: { jsx: "automatic", jsxImportSource: "preact" },
  server: {
    host: true,
    proxy: {
      "/api": target,
      "/ws": { target, ws: true },
    },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 1200 },
});
