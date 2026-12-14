import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  define: {
    global: 'globalThis',
    'process.env': '{}',
  },
  resolve: {
    alias: { buffer: 'buffer' },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
