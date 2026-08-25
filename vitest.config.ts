import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/cli.ts', 'src/gateway/**', 'src/controlPlane/**', 'src/store/**'],
      thresholds: {
        lines: 70,
        statements: 70,
        functions: 75,
        branches: 70,
      },
    },
  },
});
