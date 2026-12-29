import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import tailwind from '@tailwindcss/vite';

export const resolve = { alias: { $lib: fileURLToPath(new URL('./src/shared', import.meta.url)) } };
const fontLicenses: Plugin = {
  name: 'workshop-font-licenses',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'font-licenses.txt',
      source: readFileSync(new URL('./out/menu/licenses.txt', import.meta.url)),
    });
  },
};

export const renderer = {
  root: fileURLToPath(new URL('./src/renderer', import.meta.url)),
  publicDir: fileURLToPath(new URL('./static', import.meta.url)),
  resolve,
  plugins: [tailwind(), fontLicenses],
};
export default defineConfig({ ...renderer, build: { outDir: '../../out/web', emptyOutDir: true } });
