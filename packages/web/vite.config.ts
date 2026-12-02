import { defineConfig } from "vite";

/**
 * Address of the render server. The viewer's `/api` requests are proxied to it
 * during development; it matches the default `RAYLAB_PORT`.
 */
const RENDER_SERVER = "http://127.0.0.1:8790";

export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: RENDER_SERVER },
    },
  },
  build: {
    // The server sends `default-src 'self'`, which rejects `data:` URLs, so
    // every asset stays a separate file.
    assetsInlineLimit: 0,
  },
});
