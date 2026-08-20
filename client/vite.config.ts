import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves this repo at github.io/redoit/, not the domain
  // root, so asset URLs need the /redoit/ prefix or they'll 404.
  base: '/redoit/',
  server: {
    proxy: {
      '/api': 'http://localhost:4000',
    },
  },
});
