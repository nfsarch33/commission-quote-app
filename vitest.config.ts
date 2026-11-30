import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // web tests opt into jsdom per file with `// @vitest-environment jsdom`
    environment: 'node',
    setupFiles: ['./src/web/test-setup.ts'],
  },
});
