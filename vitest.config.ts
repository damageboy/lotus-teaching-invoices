import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    exclude: [...configDefaults.exclude, '.claude/**', 'tests/build/android-oauth-bundle.test.ts'],
  },
});
