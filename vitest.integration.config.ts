import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/build/android-oauth-bundle.test.ts', 'tests/scripts/android-apk.test.ts'],
  },
});
