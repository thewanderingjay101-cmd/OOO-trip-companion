// Ops portal build (task 67): portal/ is built into ../beta/ops/, served at justfollow.app/beta/ops/ (test backend).
// The output is committed like the repo's other generated pages; CI rebuilds it and fails if it differs.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/beta/ops/',
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL('../beta/ops', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false
  },
  server: { fs: { allow: ['..'] } }
});
