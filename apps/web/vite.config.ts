import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Repository-level assets (flags, environments, audio) are served at their
  // documented paths, e.g. /flags/jp.png from assets/flags/jp.png.
  publicDir: fileURLToPath(new URL("../../assets", import.meta.url)),
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  optimizeDeps: {
    // Workspace packages stay out of the pre-bundle so the dev server resolves
    // their ESM output directly and never serves stale exports.
    include: ["three", "@dimforge/rapier3d-compat"],
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/, /shared-types/],
    },
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        bench: fileURLToPath(new URL("./bench.html", import.meta.url)),
        render: fileURLToPath(new URL("./render.html", import.meta.url)),
      },
    },
  },
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 5173,
    strictPort: true,
  },
});
