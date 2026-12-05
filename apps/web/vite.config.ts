import path from "node:path";
import react from "@vitejs/plugin-react";
import stylex from "@stylexjs/unplugin/vite";
import { defineConfig } from "vite";

const apiTarget = process.env.MERAK_API_URL ?? "http://localhost:3000";
const wsTarget = apiTarget.replace(/^http/, "ws");

export default defineConfig({
  plugins: [
    stylex({
      useCSSLayers: {
        before: ["reset", "ui-sdk", "thirdparty"],
      },
      externalPackages: ["@merak/ui"],
      unstable_moduleResolution: {
        type: "commonJS",
        rootDir: path.resolve(import.meta.dirname, "../.."),
      },
    }),
    react(),
  ],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|zustand)[\\/]/,
              priority: 40,
            },
            {
              name: "vendor-query",
              test: /[\\/]node_modules[\\/](@tanstack|zod)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-yjs",
              test: /[\\/]node_modules[\\/](yjs|y-protocols|y-prosemirror|lib0)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-canvas",
              test: /[\\/]node_modules[\\/](@xyflow|d3-)[\\/]/,
              priority: 25,
            },
            {
              name: "vendor-codemirror",
              test: /[\\/]node_modules[\\/](@codemirror|@lezer|codemirror)[\\/]/,
              priority: 25,
            },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": apiTarget,
      "/ui-sdk": apiTarget,
      "/ws": {
        target: wsTarget,
        ws: true,
      },
      "/mcp": apiTarget,
    },
  },
});
