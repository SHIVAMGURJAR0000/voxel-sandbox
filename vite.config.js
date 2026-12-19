import { defineConfig } from 'vite';

export default defineConfig({
  root: './',
  publicDir: 'assets',
  build: {
    outDir: 'dist',
    target: 'esnext',
    rollupOptions: {
      output: {
        // three.js changes only when it is upgraded, the game code changes every
        // deploy: separate chunks mean returning players re-download only the latter.
        manualChunks: (id) => (id.includes('node_modules/three/') ? 'three' : undefined),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 3000,
    open: false,
  },
});
