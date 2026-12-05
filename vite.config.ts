import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudSelfTestPlugin } from './scripts/cloud-selftest/plugin';

export default defineConfig({
  plugins: [react(), cloudSelfTestPlugin()],
  base: './',
  publicDir: false,
  server: {
    host: '127.0.0.1',
    port: 5180,
  },
});
