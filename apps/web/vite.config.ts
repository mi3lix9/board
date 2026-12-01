import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  build: { chunkSizeWarningLimit: 700, outDir: "dist", target: "es2023" },
  plugins: [tailwindcss()],
  preview: { port: 4317, strictPort: false },
  server: { port: 4317, strictPort: false },
});
