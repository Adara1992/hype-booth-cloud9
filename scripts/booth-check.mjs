// Comprehensive booth check: function, performance, booth conditions.
// Run against a served build:  BASE=http://127.0.0.1:4173 node scripts/booth-check.mjs
import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';

const exe = execSync(
  "ls ~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell 2>/dev/null | head -1",
).toString().trim();
const base = process.env.BASE ?? 'http://127.0.0.1:4173';
const fxKey = { wave: 'q', confetti: 'w', spotlight: 'e', replay: 'r' };
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  if (!ok) console.error(`FAIL ${name} ${detail}`);
};

const browser = await chromium.launch({
  executablePath: exe || undefined,
  args: ['--enable-precise-memory-info', '--disable-frame-rate-limit',
    '--disable-gpu-vsync', '--run-all-compositor-stages-before-draw'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
const external = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('request', (r) => {
  if (!r.url().startsWith(base) && !r.url().startsWith('data:')) external.push(r.url());
});
const state = () => page.evaluate(() => window.__hypeBooth.debugState());
async function waitActive(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await state();
    if (s.active) return s;
    await page.waitForTimeout(200);
  }
  return null;
}
async function answerCorrectly() {
  const s = await waitActive();
  if (!s) return false;
  await page.keyboard.press(String(s.active.camera + 1));
  await page.waitForTimeout(150);
  if (s.active.phase > 1) await page.keyboard.press(fxKey[s.active.effect]);
  await page.waitForTimeout(350);
  return true;
}

// --- load + attract ---
const tLoad = Date.now();
await page.goto(base, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
const loadMs = Date.now() - tLoad;
let s = await state();
check('attract mode on load', s.mode === 'attract', s.mode);
check('zero external requests (offline booth)', external.length === 0, external.join(','));

// --- fps + memory soak on attract (booth idle) ---
const perf = await page.evaluate(() => new Promise((resolve) => {
  const mem0 = performance.memory?.usedJSHeapSize ?? 0;
  let frames = 0;
  const t0 = performance.now();
  const loop = () => {
    frames++;
    if (performance.now() - t0 < 5000) requestAnimationFrame(loop);
    else resolve({
      fps: frames / ((performance.now() - t0) / 1000),
      heapDeltaMB: ((performance.memory?.usedJSHeapSize ?? 0) - mem0) / 1048576,
    });
  };
  requestAnimationFrame(loop);
}));
// Headless software-canvas floor; a real booth display composites faster.
check('attract fps >= 40 (headless canvas)', perf.fps >= 40, perf.fps.toFixed(1));
check('attract heap growth < 20MB/5s', perf.heapDeltaMB < 20, perf.heapDeltaMB.toFixed(2));

// --- keyboard start, correct calls, combo ---
await page.keyboard.press(' ');
await page.waitForTimeout(600);
s = await state();
check('space starts show', s.mode === 'playing', s.mode);
for (let i = 0; i < 3; i++) await answerCorrectly();
s = await state();
check('3 correct calls scored', s.hits >= 3 && s.score > 0, JSON.stringify(s));
check('combo built', s.combo >= 3, `combo=${s.combo}`);

// --- wrong camera glitch resets combo ---
const before = await waitActive();
if (before) {
  await page.keyboard.press(String(((before.active.camera + 1) % 4) + 1));
  await page.waitForTimeout(400);
}
s = await state();
check('wrong camera = miss + combo reset', s.misses >= 1 && s.combo === 0, JSON.stringify(s));

// --- timeout: let an incident expire unanswered ---
const missesBefore = s.misses;
const tActive = await waitActive();
if (tActive) {
  const t0 = Date.now();
  while (Date.now() - t0 < 9000) {
    s = await state();
    if (s.misses > missesBefore) break;
    await page.waitForTimeout(300);
  }
}
check('unanswered incident times out as miss', s.misses > missesBefore, `misses=${s.misses}`);

// --- results, initials incl. F and M, save, rematch ---
await page.evaluate(() => window.__hypeBooth.debugFinish());
await page.waitForTimeout(800);
s = await state();
check('results screen', s.mode === 'results', s.mode);
for (const k of ['f', 'm', 'x']) { await page.keyboard.press(k); await page.waitForTimeout(120); }
const initials = await page.evaluate(() => window.__hypeBooth.initials ?? null);
check('initials accept F and M keys', initials === 'FMX', `initials=${initials}`);
await page.keyboard.press(' ');
await page.waitForTimeout(700);
s = await state();
check('space rematch starts new show', s.mode === 'playing' && s.score === 0, JSON.stringify(s));
const board = await page.evaluate(() => JSON.parse(localStorage.getItem('hype-booth-board') ?? '[]'));
check('result saved to booth board as FMX', board.some((e) => e.name === 'FMX'), JSON.stringify(board));

// --- same-seed determinism: first incident identical across reloads ---
async function firstIncident(seed) {
  await page.goto(`${base}/?auto=play&seed=${seed}`, { waitUntil: 'networkidle' });
  const a = await waitActive();
  return a ? `${a.active.camera}/${a.active.effect}` : null;
}
const i1 = await firstIncident(424242);
const i2 = await firstIncident(424242);
check('same seed = same first incident', i1 !== null && i1 === i2, `${i1} vs ${i2}`);

// --- small + large booth screens, canvas fits ---
for (const vp of [{ width: 800, height: 450 }, { width: 1920, height: 1080 }, { width: 390, height: 844 }]) {
  await page.setViewportSize(vp);
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  const box = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const r = c.getBoundingClientRect();
    return { w: r.width, h: r.height, iw: innerWidth, ih: innerHeight };
  });
  check(`canvas fits ${vp.width}x${vp.height}`,
    box.w <= box.iw + 1 && box.h <= box.ih + 1 && box.w > 200, JSON.stringify(box));
}

// --- mute + calm toggles persist ---
await page.setViewportSize({ width: 1280, height: 720 });
await page.goto(base, { waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await page.keyboard.press('m');
await page.waitForTimeout(300);
s = await state();
check('M toggles mute on attract', s.muted === true, `muted=${s.muted}`);
await page.evaluate(() => localStorage.setItem(
  'hype-booth-settings', JSON.stringify({ muted: true, reducedMotion: true })));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(900);
s = await state();
check('calm setting persists across reload', s.reducedMotion === true && s.muted === true);
await page.evaluate(() => localStorage.clear());

check('zero page/console errors', errors.length === 0, errors.join(' | '));
console.log(JSON.stringify({
  loadMs, fps: +perf.fps.toFixed(1), heapDeltaMB: +perf.heapDeltaMB.toFixed(2),
  passed: checks.filter((c) => c.ok).length, total: checks.length,
  failed: checks.filter((c) => !c.ok),
}, null, 2));
await browser.close();
if (checks.some((c) => !c.ok)) process.exit(1);
