import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const local = relative => fileURLToPath(new URL(relative, import.meta.url));

// Measurement-only dependency probes. Production configuration is untouched.
export default defineConfig({
  root: local('../../'),
  resolve: { alias: [
    { find: '@dataconnect/admin-generated', replacement: local('../../functions/src/dataconnect-admin-generated/esm/index.esm.js') },
    { find: /^firebase-admin$/, replacement: local('../../functions/node_modules/firebase-admin/lib/index.js') },
    { find: 'firebase-functions/logger', replacement: local('../../functions/node_modules/firebase-functions/lib/esm/logger/index.mjs') },
  ] },
  test: {
    environment: 'node',
    include: ['e2e/performance/member-directory/backend-dependencies.test.ts'],
    fileParallelism: false,
    testTimeout: 5000,
  },
});
