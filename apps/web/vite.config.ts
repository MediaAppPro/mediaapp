import { fileURLToPath } from "node:url";
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const api = process.env["API_URL"] ?? "http://localhost:3000";
  // The origin the API trusts: PUBLIC_URL from the repository's .env, or
  // the API's own address, which is its default outside production.
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const trusted = loadEnv(mode, root, "PUBLIC_URL")["PUBLIC_URL"] || api;
  return {
    plugins: [react(), tailwind()],
    server: {
      proxy: {
        // The API, so the browser sees one origin and the session cookie
        // works, as behind a reverse proxy in production.
        "/api": {
          target: api,
          // The API is asked under its own host name, as Vite does for a
          // target given as a string.
          changeOrigin: true,
          configure(proxy) {
            // The API refuses a request that changes something unless its
            // Origin is the one it trusts. A page served by this server is
            // the app itself, so its requests go on under that origin.
            // Requests from any other page keep their Origin and are still
            // refused.
            proxy.on("proxyReq", (forwarded, request) => {
              const { origin, host } = request.headers;
              if (origin !== undefined && origin === `http://${host}`) {
                forwarded.setHeader("origin", trusted);
              }
            });
          },
        },
      },
    },
  };
});
