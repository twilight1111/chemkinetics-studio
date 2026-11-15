import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Numerical engine tests (multi-start LM + ODE solves) can exceed the
    // default 5s under full-suite parallel load; assertions stay unchanged.
    testTimeout: 30000,
  },
});