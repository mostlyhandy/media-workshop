import { defineConfig } from 'electron-vite';
import { renderer, resolve } from './vite.web.config.mts';

export default defineConfig({
  main: { resolve },
  preload: {},
  renderer: { ...renderer, build: { minify: 'oxc' } },
});
