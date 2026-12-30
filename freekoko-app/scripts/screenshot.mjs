// README pictures: Generate (reading aloud) and Studio, each in light and dark.
// Output: <repo-root>/screens/{generate,studio}-{light,dark}.png
//
// The real window is captured with `screencapture`, because a Playwright page
// screenshot does not show the sidebar's vibrancy. That takes the focus for a
// few seconds. A temporary --user-data-dir keeps the developer's settings and
// history out of the pictures.
//
// Needs both models and a sidecar binary: FREEKOKO_SIDECAR_BIN, else the newer
// of the `make sidecar` and `swift build` ones. The capture leaves out what is
// behind the window, so it is no check of the sidebar's contrast.
// Run via: npm run screenshot  (or make screenshot from the repo root)

import { _electron as electron } from 'playwright';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '..');
const screensDir = path.join(repoRoot, 'screens');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TEXT = `Call me Ishmael. Some years ago, never mind how long precisely, having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world. It is a way I have of driving off the spleen and regulating the circulation.

Whenever I find myself growing grim about the mouth; whenever it is a damp, drizzly November in my soul; then, I account it high time to get to sea as soon as I can. This is my substitute for pistol and ball.

There is nothing surprising in this. If they but knew it, almost all men in their degree, some time or other, cherish very nearly the same feelings towards the ocean with me.`;

const SCRIPT = `Anna: Did you hear that? Something is moving in the attic.
Ben: It is only the wind. Old houses talk at night.
Anna: The wind does not walk down the stairs.
Ben: Then hand me the lamp, and stay close behind me.`;

const env = { ...process.env, FREEKOKO_SCREENSHOT_MODE: '1' };
env.FREEKOKO_SIDECAR_BIN ??= ['arm64-apple-macosx/release', 'debug']
  .map((dir) => path.join(repoRoot, 'freekoko-sidecar', '.build', dir, 'freekoko-sidecar'))
  .filter((bin) => fs.existsSync(bin))
  .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
if (!env.FREEKOKO_SIDECAR_BIN) {
  console.error('No sidecar binary. Run "make sidecar" or "swift build" in freekoko-sidecar.');
  process.exit(1);
}

fs.mkdirSync(screensDir, { recursive: true });
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freekoko-screenshot-'));
// Its own port and no global shortcuts, so a copy the developer is using is left alone.
fs.writeFileSync(
  path.join(userDataDir, 'config.json'),
  JSON.stringify({
    port: 5099,
    launchOnLogin: false,
    closeExplained: true,
    shortcuts: { speakClipboard: '', speakSelection: '', togglePlayback: '', stop: '' },
  })
);
const app = await electron.launch({
  args: [path.join(appDir, 'out', 'main', 'index.js'), `--user-data-dir=${userDataDir}`, '--mute-audio'],
  cwd: appDir,
  env,
  colorScheme: null, // Playwright would force light
});

try {
  const page = await app.firstWindow();
  await page.waitForSelector('.server-dot-ok', { timeout: 90_000 });

  const windowId = await app.evaluate(({ BrowserWindow, screen }) => {
    const main = BrowserWindow.getAllWindows()[0];
    const a = screen.getPrimaryDisplay().workArea;
    main.setBounds({ x: a.x + 200, y: a.y + 120, width: 960, height: 680 });
    main.setAlwaysOnTop(true);
    return main.getMediaSourceId().split(':')[1];
  });

  const shoot = async (name, prepare) => {
    for (const scheme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme, app, BrowserWindow }, scheme) => {
        nativeTheme.themeSource = scheme;
        app.focus({ steal: true }); // an inactive window has grey traffic lights
        BrowserWindow.getAllWindows()[0].focus();
      }, scheme);
      await prepare?.();
      await page.mouse.move(700, 8); // off every control
      await sleep(1400);
      const file = path.join(screensDir, `${name}-${scheme}.png`);
      execFileSync('screencapture', ['-x', '-o', `-l${windowId}`, file]);
      console.log(`Saved ${file}`);
    }
  };

  // Generate: wait for the whole text, then seek so a sentence is highlighted.
  await page.fill('#tts-text', TEXT);
  await page.click('.composer-action');
  await page.waitForFunction(
    () =>
      document.querySelector('.composer-action')?.textContent.includes('Generate') &&
      document.querySelectorAll('.reader [data-i]').length > 4,
    null,
    { timeout: 180_000 }
  );
  await shoot('generate', () =>
    page.locator('.reader [data-i]', { hasText: 'watery part' }).first().click()
  );

  // Studio: a two-speaker script, a voice each, everything rendered.
  await page.locator('.player-bar button[aria-label^="Close"]').click();
  await page.locator('.sidebar-item', { hasText: 'Studio' }).click();
  await page.fill('#studio-paste', SCRIPT);
  await page.getByRole('button', { name: 'Create Script' }).click();
  for (const [who, voice] of [['Anna', 'Emma'], ['Ben', 'George']]) {
    await page.locator(`li[aria-label="${who}"] .voice-trigger`).click();
    await sleep(400);
    await page.keyboard.type(voice);
    await sleep(400);
    await page.keyboard.press('Enter');
    await sleep(400);
  }
  await page.getByRole('button', { name: /Generate All/ }).click();
  await page.waitForFunction(
    () => (document.body.innerText.match(/\bReady\b/g) ?? []).length >= 4,
    null,
    { timeout: 180_000 }
  );
  await page.evaluate(() => document.activeElement?.blur());
  await shoot('studio');
} finally {
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await sleep(1500);
  await app.close().catch(() => {});
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
