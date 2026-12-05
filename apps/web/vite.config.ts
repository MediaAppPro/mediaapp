import optimizeLocales from "@react-aria/optimize-locales-plugin";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    tailwind(),
    // Keep only React Aria's own strings for the languages we ship.
    {
      ...optimizeLocales.vite({ locales: ["en-US", "ar-AE"] }),
      enforce: "pre",
    },
  ],
  server: {
    // The API, so the browser sees one origin and the session cookie works.
    proxy: { "/api": process.env["API_URL"] ?? "http://localhost:3000" },
  },
});
