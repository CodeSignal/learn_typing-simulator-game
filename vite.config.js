import { defineConfig } from 'vite';

export default defineConfig({
  root: './client',
  server: {
    host: '0.0.0.0',
    hmr: true,
    allowedHosts: true,
    port: 3000,
    proxy: {
      '/save-stats': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/play': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/plays': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/notes': {
        target: 'http://localhost:3001',
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true
  }
});
