import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configDefaults, defineConfig } from 'vitest/config';

// Backend modules open and migrate the database the moment they are imported, and default to
// the real packages/backend/data. As in packages/backend/test/*.mjs, the suite must only ever
// see a private scratch directory.
const scratch = mkdtempSync(join(tmpdir(), 'typst-vitest-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

export default defineConfig({
  test: {
    env: { AUTH_DATA_DIR: scratch, AUTH_DB: join(scratch, 'auth.db'), TYPST_DATA_DIR: scratch },
    // A file with no tests in it yet is not a failure of the suite.
    passWithNoTests: true,
    // This one runs under `bun test` (the backend's own test script): it imports TypeScript
    // source directly, which vitest's root configuration does not transform.
    exclude: [...configDefaults.exclude, 'packages/backend/test/local-package-thumbnails.test.mjs'],
  },
});
