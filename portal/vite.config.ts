// Ops portal build (task 67): portal/ is built once, with relative asset links, into ../beta/ops/ and copied to
// ../ops/. justfollow.app/ops/ is the live portal and /beta/ops/ the test one: the page picks its backend and sign-in
// from its own path (src/api.ts), so the two copies are the same files. Both are committed like the repo's other
// generated pages; CI rebuilds them and fails if they differ. `npm run dev` serves it at /beta/ops/.
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../beta/ops', import.meta.url));
const live = fileURLToPath(new URL('../ops', import.meta.url));

/** After the build: ../ops/ becomes an exact copy of ../beta/ops/. */
function copyLive(): Plugin {
  return {
    name: 'copy-live-ops',
    apply: 'build',
    closeBundle() {
      rmSync(live, { recursive: true, force: true });
      cpSync(out, live, { recursive: true });
    }
  };
}

export default defineConfig(({ command }) => ({
  base: command === 'build' ? './' : '/beta/ops/',
  plugins: [react(), copyLive()],
  build: {
    outDir: out,
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false
  },
  server: { fs: { allow: ['..'] } }
}));
