import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The browser only ever talks to its own origin. Vite forwards /api to the BFF,
// so there is no CORS to configure and no vendor URL or key in the bundle.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api/': `http://localhost:${process.env.BFF_PORT ?? 3000}` } },
});
