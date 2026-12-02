import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // web tests opt into jsdom per file with `// @vitest-environment jsdom`
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/web/test-setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/generated/**', 'src/web/test-setup.ts', 'src/web/vite.config.ts', '**/dist/**'],
      reporter: ['text', 'json-summary', 'lcov'],
      thresholds: {
        lines: 95,
        statements: 95,
        functions: 95,
        branches: 95,
      },
    },
  },
});
