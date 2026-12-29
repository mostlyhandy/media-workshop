import { defineConfig } from 'vitest/config';
import { resolve } from './vite.web.config.mts';

export default defineConfig({
  resolve,
  test: { include: ['scripts/benchmark.test.ts'], testTimeout: 30000 },
});
