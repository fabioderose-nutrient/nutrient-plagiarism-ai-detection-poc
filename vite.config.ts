import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = `http://localhost:${process.env.API_PORT ?? 8787}`;

export default defineConfig({
  root: "client",
  plugins: [react()],
  server: { port: Number(process.env.PORT ?? 5173), strictPort: true, proxy: { "/api": api, "/files": api } },
  build: { outDir: "../dist", emptyOutDir: true, chunkSizeWarningLimit: 2500 },
});
