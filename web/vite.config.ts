// App shell build (task 71): web/ is built into ../beta/shell/shell.js, one classic script (IIFE, no module) that
// app/build_appscript.py puts in beta/index.html where the template's shell markup was. A classic script runs before
// the page's own scripts after it, so the shell is drawn by the time they look for #title, #chatbar or nav.tabbar.
// The output is committed like the repo's other generated pages; CI rebuilds it and fails if it differs.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: fileURLToPath(new URL('../beta/shell', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false,
    minify: true,
    lib: {
      entry: fileURLToPath(new URL('src/main.tsx', import.meta.url)),
      name: 'JFShell',
      formats: ['iife'],
      fileName: () => 'shell.js'
    }
  },
  server: { fs: { allow: ['..'] } }
});
