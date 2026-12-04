import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// The same scratch database as the root vitest.config.ts gives the suite, for a run started here:
// `bunx vitest run test/projects.test.ts` from packages/backend reads this configuration, and
// without it read none — the backend modules then opened the real data/auth.db, and a test's
// `DELETE FROM projects` emptied the user's projects (Dec 1, 2026; rebuilt from project.json.migrated
// and the file's free pages). The configuration module refuses a test run without it as well.
const scratch = mkdtempSync(join(tmpdir(), 'typst-vitest-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

export default defineConfig({
  test: {
    env: { AUTH_DATA_DIR: scratch, AUTH_DB: join(scratch, 'auth.db'), TYPST_DATA_DIR: scratch },
    // The .mjs files run under `bun test` (the backend's own test script).
    include: ['test/**/*.test.ts'],
  },
});
