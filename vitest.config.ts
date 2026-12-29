import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each workspace package is its own project; apps join as they are added.
    projects: ['packages/*', 'apps/server', 'apps/launcher', 'packaging'],
    passWithNoTests: true,
  },
});
