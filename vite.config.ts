import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const keyPath = path.resolve(__dirname, '.cert/key.pem');
const certPath = path.resolve(__dirname, '.cert/cert.pem');
const hasLocalCert = fs.existsSync(keyPath) && fs.existsSync(certPath);

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5179,
    https: hasLocalCert
      ? {
          key: fs.readFileSync(keyPath),
          cert: fs.readFileSync(certPath),
        }
      : undefined,
  },
  build: {
    target: 'es2022',
  },
});
