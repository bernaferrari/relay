import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ["react", "react-dom"] },
  build: {
    outDir: "out/fleet",
    target: "es2022",
    sourcemap: false,
    rolldownOptions: { input: resolve(import.meta.dirname, "fleet.html") },
  },
});
