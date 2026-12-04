import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// In development the UI calls /api, which is proxied to the API gateway (same as nginx in Docker).
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: process.env.GATEWAY_URL || 'http://localhost:8080', rewrite: (p) => p.replace(/^\/api/, '') } } },
});
