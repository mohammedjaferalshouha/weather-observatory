import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Local stand-in for the Netlify cyclone function (dev and preview only).
const cycloneProxy = {
  '/.netlify/functions/getCyclones': {
    target: 'https://www.gdacs.org',
    changeOrigin: true,
    rewrite: () => '/gdacsapi/api/Events/geteventlist/SEARCH?eventlist=TC'
  }
};

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    port: 3000,
    strictPort: true,
    proxy: cycloneProxy,
    watch: {
      ignored: ['**/.netlify/**']
    }
  },
  preview: {
    proxy: cycloneProxy
  },
  build: {
    sourcemap: false,
    target: 'es2020',
    // maplibre-gl (~1 MB) is already lazy-loaded with the map; it is the only large chunk.
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        // Keep the large map library in its own long-cached chunk.
        manualChunks: { maplibre: ['maplibre-gl'] }
      }
    }
  }
});
