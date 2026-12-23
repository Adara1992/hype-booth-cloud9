// Automated booth-flow check + screenshots (Playwright + cached Chromium).
import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';

const exe = execSync(
  "ls ~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | head -1",
).toString().trim();
const base = process.env.BASE ?? 'http://127.0.0.1:4173';
const browser = await chromium.launch({ executablePath: exe || undefined, args: ['--disable-frame-rate-limit','--disable-gpu-vsync','--run-all-compositor-stages-before-draw'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(base, { waitUntil: 'networkidle' });
await page.waitForTimeout(1600);
await page.screenshot({ path: 'screenshots/1-attract.jpg', type: 'jpeg', quality: 88 });

// Start a seeded show and play it correctly like a good director.
await page.goto(`${base}/?auto=play&seed=20261216`, { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
const fxKey = { wave: 'q', confetti: 'w', spotlight: 'e', replay: 'r' };
let answered = 0;
let incidentShot = false;
for (let i = 0; i < 120 && answered < 7; i++) {
  const s = await page.evaluate(() => window.__hypeBooth.debugState());
  if (s.active) {
    if (!incidentShot) {
      await page.waitForTimeout(180);
      await page.screenshot({ path: 'screenshots/4-incident.jpg', type: 'jpeg', quality: 88 });
      incidentShot = true;
    }
    await page.keyboard.press(String(s.active.camera + 1));
    await page.waitForTimeout(180);
    if (s.active.phase > 1) await page.keyboard.press(fxKey[s.active.effect]);
    answered++;
    if (answered === 3) {
      // Combo milestone banner + burst at peak feedback.
      await page.waitForTimeout(120);
      await page.screenshot({ path: 'screenshots/5-combo.jpg', type: 'jpeg', quality: 88 });
    }
    await page.waitForTimeout(500);
    if (answered === 4) {
      await page.waitForTimeout(700);
      await page.screenshot({ path: 'screenshots/2-playing.jpg', type: 'jpeg', quality: 88 });
    }
  } else {
    await page.waitForTimeout(400);
  }
}
const mid = await page.evaluate(() => window.__hypeBooth.debugState());
if (mid.combo < 7 || mid.hits < 7) errors.push(`combo flow failed: ${JSON.stringify(mid)}`);
await page.evaluate(() => window.__hypeBooth.debugFinish());
await page.waitForTimeout(1100);
await page.screenshot({ path: 'screenshots/3-results.jpg', type: 'jpeg', quality: 88 });
const end = await page.evaluate(() => window.__hypeBooth.debugState());

// Wrong-call glitch feedback on a fresh seeded show.
await page.goto(`${base}/?auto=play&seed=20261216`, { waitUntil: 'networkidle' });
let glitch = null;
for (let i = 0; i < 40 && !glitch; i++) {
  const s = await page.evaluate(() => window.__hypeBooth.debugState());
  if (s.active) {
    const wrong = ((s.active.camera + 1) % 4) + 1;
    await page.keyboard.press(String(wrong));
    await page.waitForTimeout(160);
    await page.screenshot({ path: 'screenshots/6-glitch.jpg', type: 'jpeg', quality: 88 });
    glitch = await page.evaluate(() => window.__hypeBooth.debugState());
  } else {
    await page.waitForTimeout(300);
  }
}
if (!glitch || glitch.misses < 1 || glitch.combo !== 0) {
  errors.push(`glitch flow failed: ${JSON.stringify(glitch)}`);
}

// Reduced-motion (CALM) incident: static cue/brackets, no shake or particles.
await page.evaluate(() => localStorage.setItem(
  'hype-booth-settings', JSON.stringify({ muted: true, reducedMotion: true })));
await page.goto(`${base}/?auto=play&seed=20261216`, { waitUntil: 'networkidle' });
let calm = null;
for (let i = 0; i < 40 && !calm; i++) {
  const s = await page.evaluate(() => window.__hypeBooth.debugState());
  if (s.active) {
    await page.waitForTimeout(260);
    await page.screenshot({ path: 'screenshots/7-calm.jpg', type: 'jpeg', quality: 88 });
    calm = s;
  } else {
    await page.waitForTimeout(300);
  }
}
if (!calm || !calm.reducedMotion || !calm.active) {
  errors.push(`calm flow failed: ${JSON.stringify(calm)}`);
}
await page.evaluate(() => localStorage.removeItem('hype-booth-settings'));

console.log(JSON.stringify({ answered, mid, end, glitch, calm, errors }, null, 2));
await browser.close();
if (errors.length) process.exit(1);
