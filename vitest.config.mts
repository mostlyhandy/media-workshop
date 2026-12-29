import { defineConfig } from 'vitest/config';
import { resolve } from './vite.web.config.mts';

export default defineConfig({
  resolve,
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000 },
});
