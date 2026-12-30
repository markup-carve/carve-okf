import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The first import of the engine can take over 5 seconds on a busy machine.
    testTimeout: 30_000,
  },
});
