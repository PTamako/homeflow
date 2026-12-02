import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
export default defineConfig({ plugins: [vue()], build: {
  outDir: 'dist',
  // The service worker warms the generated static graph after window.load,
  // including panels that have not been opened yet, for offline navigation.
  manifest: 'asset-manifest.json'
} })
