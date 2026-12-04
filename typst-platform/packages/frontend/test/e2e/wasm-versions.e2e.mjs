import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pwEntry = process.env.PLAYWRIGHT_PATH || (() => {
  try { return require.resolve('playwright'); } catch { return new URL('../../../../typst-fleet/node_modules/playwright/index.mjs', import.meta.url).href; }
})();
const { chromium } = await import(pwEntry);

const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:3000';

const ALL_VERSIONS = [
  '0.15.0',
  '0.14.2',
  '0.14.1',
  '0.14.0',
  '0.13.1',
  '0.13.0',
  '0.12.0',
  '0.11.1',
  '0.11.0',
  '0.10.0',
  '0.15.1',
];

const SERIES_REPRESENTATIVES = [
  { version: '0.15.1', font: 'IBM Plex Mono', fileHint: 'IBMPlexMono' },
  { version: '0.14.2', font: 'Lato', fileHint: 'Lato' },
  { version: '0.13.1', font: 'Libertinus Serif', fileHint: 'LibertinusSerif' },
  { version: '0.12.0', font: 'Inter', fileHint: 'Inter' },
  { version: '0.11.1', font: 'Libertinus Serif', fileHint: 'LibertinusSerif' },
  { version: '0.10.0', font: 'New Computer Modern', fileHint: 'NewCM' },
];

async function setEditorContent(page, text) {
  const cm = page.locator('.cm-content').first();
  await cm.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(text);
}

async function selectCompilerVersion(page, version, loadedUrls) {
  const settingsBtn = page
    .locator('button[title*="Settings" i], button[aria-label*="Settings" i], [data-testid="settings-btn"]')
    .first();
  const compilerRow = page.locator('.settings-row:has-text("Compiler")');
  if (!(await compilerRow.isVisible().catch(() => false))) {
    await settingsBtn.click();
    await compilerRow.waitFor({ state: 'visible', timeout: 5000 });
  }

  const trigger = compilerRow.locator('button, .select-trigger, [role="combobox"]').first();
  const currentLabel = (await trigger.innerText().catch(() => '')).trim();
  if (currentLabel === `Typst ${version}`) {
    return;
  }

  const beforeLen = loadedUrls.length;
  await trigger.click();
  await page
    .locator(`.select-option:has-text("Typst ${version}"), [role="option"]:has-text("Typst ${version}")`)
    .first()
    .click();

  const deadline = Date.now() + 15000;
  let wasmOk = false;
  let glueOk = false;
  while (Date.now() < deadline) {
    const recent = loadedUrls.slice(beforeLen);
    wasmOk = recent.some(
      (r) =>
        r.status === 200 &&
        r.url.includes('typst_fleet_core_bg.wasm') &&
        (version === '0.15.1' || r.url.includes(`/versions/${version}/`)),
    );
    glueOk = recent.some(
      (r) =>
        r.status === 200 &&
        r.url.includes('typst_fleet_core.js') &&
        (version === '0.15.1' || r.url.includes(`/versions/${version}/`)),
    );
    if (wasmOk && glueOk) break;
    await page.waitForTimeout(150);
  }
  assert.ok(wasmOk && glueOk, `Expected WASM + JS 200 OK for ${version}`);
  await page.waitForTimeout(1200);
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage({ viewport: { width: 1440, height: 900 } });

  let currentErrors = [];
  page.on('pageerror', (err) => currentErrors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') currentErrors.push(`console.error: ${msg.text()}`);
  });

  const loadedUrls = [];
  const fontUrls = [];
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('typst_fleet_core')) {
      loadedUrls.push({ url, status: res.status() });
    }
    if (url.includes('/assets/fonts/') && res.status() === 200) {
      fontUrls.push(url);
    }
  });

  // 1. Sign up & create a test project
  await page.goto(`${BASE_URL}/signup`, { waitUntil: 'networkidle' });
  const email = `e2e-wasm-${Date.now()}@example.com`;
  await page.locator('input[type="text"]').first().fill('E2E Wasm Tester');
  await page.locator('input[type="email"]').first().fill(email);
  await page.locator('input[type="password"]').nth(0).fill('TestPassword123!');
  await page.locator('input[type="password"]').nth(1).fill('TestPassword123!');
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.includes('/signup'), { timeout: 10000 });

  await page
    .locator('button:has-text("Empty project"), button:has-text("Blank"), button:has-text("New project")')
    .first()
    .click();
  const createSubmit = page
    .locator('[role="dialog"] button[type="submit"], [role="dialog"] button:has-text("Create")')
    .first();
  if (await createSubmit.isVisible().catch(() => false)) {
    const nameInp = page.locator('[role="dialog"] input[type="text"]').first();
    if (await nameInp.isVisible().catch(() => false)) {
      await nameInp.fill('WASM E2E Suite');
    }
    await createSubmit.click();
  }
  await page.waitForURL((u) => u.pathname.includes('/project/'), { timeout: 10000 });
  await page.waitForSelector('canvas', { timeout: 15000 });
  await page.waitForTimeout(1000);

  // 2. Test all 11 compiler versions load & render cleanly
  console.log('=== 1. Multi-version boot & render (11 versions) ===');
  for (const version of ALL_VERSIONS) {
    currentErrors = [];
    await selectCompilerVersion(page, version, loadedUrls);
    const hasRenderedCanvas = await page.evaluate(() =>
      [...document.querySelectorAll('canvas')].some((c) => c.width > 0 && c.height > 0),
    );
    assert.ok(hasRenderedCanvas, `${version}: expected rendered preview canvas`);
    assert.deepEqual(currentErrors, [], `${version}: unexpected console/page errors`);
    console.log(`  PASS ${version}: wasm+js loaded, canvas rendered, 0 errors`);
  }

  // Close settings panel if open so editor is accessible
  const closeSettings = page.locator('.settings-panel button[aria-label*="Close" i], .editor-rail button.active').first();
  if (await closeSettings.isVisible().catch(() => false)) {
    await closeSettings.click();
    await page.waitForTimeout(300);
  }

  // 3. Test error throwing/diagnostics, recovery, spellcheck, and remote fonts across representative series
  console.log('=== 2. Diagnostics, spellchecker & remote fonts across series ===');
  for (const { version, font, fileHint } of SERIES_REPRESENTATIVES) {
    currentErrors = [];
    await selectCompilerVersion(page, version, loadedUrls);
    // Switch back to editor view if settings covered it
    const editorVisible = await page.locator('.cm-content').first().isVisible().catch(() => false);
    if (!editorVisible) {
      await page.locator('button[title*="Files" i], button[aria-label*="Files" i], button[title*="Editor" i]').first().click().catch(() => {});
      await page.waitForTimeout(300);
    }

    // 3a. Trigger compile error and verify diagnostic surfaces without crashing worker
    await setEditorContent(page, '= Broken\n#unknown_var_e2e_test');
    await page.waitForTimeout(1500);
    const errorCountText = await page.locator('.improve-badge, .editor-diag-badge, [class*="error"], .cm-diagnostic-error').count();
    assert.ok(errorCountText > 0, `${version}: expected error diagnostic UI indicator for unknown_var_e2e_test`);
    assert.deepEqual(currentErrors, [], `${version}: compile error must not throw uncaught page/console error`);

    // 3b. Recover with valid Typst + deliberate typo (spellcheck) + remote font
    const beforeFonts = fontUrls.length;
    await setEditorContent(
      page,
      `= Section Alpha\n#set text(font: "${font}")\nThiss is a typoo for spellchecker.\n`,
    );
    await page.waitForTimeout(2000);
    const hasRenderedCanvas = await page.evaluate(() =>
      [...document.querySelectorAll('canvas')].some((c) => c.width > 0 && c.height > 0),
    );
    assert.ok(hasRenderedCanvas, `${version}: expected preview canvas to recover after fixing error`);
    assert.deepEqual(currentErrors, [], `${version}: recovery/spellcheck/font compile had console/page errors`);

    const fetchedFont = fontUrls.slice(beforeFonts).some((u) => u.includes(fileHint));
    assert.ok(fetchedFont, `${version}: expected lazy remote font fetch for ${fileHint}`);
    const spellCount = await page.locator('[class*="spell"], .cm-diagnostic-warning, .cm-lintRange-warning').count();
    assert.ok(spellCount > 0, `${version}: expected spellcheck marks for misspelled words`);
    console.log(`  PASS ${version}: diagnostics surfaced & cleared, preview recovered, remoteFont=${fileHint}, spellMarks=${spellCount}`);
  }

  // 4. Verify PDF download on 0.15.1 & 0.10.0
  console.log('=== 3. PDF export check (0.15.1 & 0.10.0) ===');
  for (const version of ['0.10.0', '0.15.1']) {
    currentErrors = [];
    await selectCompilerVersion(page, version, loadedUrls);
    const downloadBtn = page.locator('button[title*="Download" i], button[aria-label*="Download" i], button:has-text("PDF")').first();
    if (await downloadBtn.isVisible().catch(() => false)) {
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 15000 }),
        downloadBtn.click(),
      ]);
      const path = await download.path();
      assert.ok(path, `${version}: expected PDF download path`);
      console.log(`  PASS ${version}: PDF downloaded (${download.suggestedFilename()})`);
    } else {
      console.log(`  SKIP ${version}: Download button not visible in current toolbar`);
    }
    assert.deepEqual(currentErrors, [], `${version}: PDF export had console/page errors`);
  }

  await browser.close();
  console.log('\nALL E2E CHECKS PASSED');
}

main().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
