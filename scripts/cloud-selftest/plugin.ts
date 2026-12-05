import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

// Dev-only harness for headless cloud refresh verification. The production
// build never requests this URL, so nothing here ships in `dist`.
export function cloudSelfTestPlugin(): Plugin {
  const htmlPath = resolve(here, 'index.html');
  return {
    name: 'cloud-self-test',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__cloud_selftest', (_req, res) => {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(readFileSync(htmlPath));
      });
    },
  };
}
