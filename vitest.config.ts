import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    exclude: [
      ...configDefaults.exclude,
      'tests/build/android-oauth-bundle.test.ts',
      'tests/scripts/android-apk.test.ts',
    ],
  },
});
