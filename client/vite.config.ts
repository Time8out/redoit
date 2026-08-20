import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Default base ('/') is correct for Render, where the Express server
  // serves the build from the domain root. GitHub Pages serves this repo
  // at github.io/redoit/ instead, so that build passes --base=/redoit/
  // via the build:pages script — don't hardcode it here, or one of the
  // two deployments always gets 404s on its JS bundle.
  server: {
    proxy: {
      '/api': 'http://localhost:4000',
    },
  },
});
