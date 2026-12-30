// Focused audit of the actual booth flow, phone touch behavior, and idle reset.
// Run against Vite: BASE=http://127.0.0.1:5173 node scripts/audit-check.mjs
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const cache = join(homedir(), '.cache', 'ms-playwright');
const shells = existsSync(cache)
  ? readdirSync(cache).filter((name) => name.startsWith('chromium_headless_shell-')).sort()
  : [];
const shell = shells.length
  ? join(cache, shells.at(-1), 'chrome-headless-shell-linux64', 'chrome-headless-shell')
  : undefined;
const base = process.env.BASE ?? 'http://127.0.0.1:5173';
const shotDir = process.env.AUDIT_SHOT_DIR;
const checks = [];
const errors = [];
const external = [];
const check = (name, ok, detail = '') => {
  checks.push({name, ok: !!ok, detail});
  if (!ok) console.error(`FAIL ${name} ${detail}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await chromium.launch({
  executablePath: shell,
  args: ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--run-all-compositor-stages-before-draw'],
});

async function state(page) {
  return page.evaluate(() => window.__hypeBooth.debugState());
}

async function waitForState(page, predicate, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const current = await state(page);
    if (predicate(current)) return current;
    await sleep(120);
  }
  return null;
}

async function waitForCanvasFit(page, timeoutMs = 3000) {
  const started = Date.now();
  let dimensions;
  do {
    dimensions = await page.evaluate(() => {
      const rect = document.querySelector('canvas').getBoundingClientRect();
      const expectedWidth = Math.min(innerWidth, innerHeight * 16 / 9);
      return {
        width: rect.width, height: rect.height, expectedWidth,
        expectedHeight: expectedWidth * 9 / 16, innerWidth, innerHeight,
      };
    });
    if (Math.abs(dimensions.width - dimensions.expectedWidth) < 2
      && Math.abs(dimensions.height - dimensions.expectedHeight) < 2) return dimensions;
    await sleep(100);
  } while (Date.now() - started < timeoutMs);
  return dimensions;
}

async function tapLogical(page, x, y) {
  const point = await page.evaluate(({x: px, y: py}) => {
    const rect = document.querySelector('canvas').getBoundingClientRect();
    return {x: rect.left + px * rect.width / 1280, y: rect.top + py * rect.height / 720};
  }, {x, y});
  await page.touchscreen.tap(point.x, point.y);
}

async function touchCorrectCamera(page, active) {
  const col = active.camera % 2;
  const row = Math.floor(active.camera / 2);
  await tapLogical(page, 24 + col * 424 + 204, 92 + row * 266 + 127);
}

try {
  const desktopContext = await browser.newContext({viewport: {width: 1280, height: 720}});
  const desktop = await desktopContext.newPage();
  desktop.on('pageerror', (error) => errors.push(String(error)));
  desktop.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  desktop.on('request', (request) => {
    if (!request.url().startsWith(base) && !request.url().startsWith('data:')) external.push(request.url());
  });

  await desktop.goto(base, {waitUntil: 'networkidle'});
  await desktop.waitForTimeout(700);
  let current = await state(desktop);
  check('desktop loads in attract mode', current.mode === 'attract', current.mode);
  const attractText = await desktop.evaluate(() => window.__hypeBooth.root.list
    .filter((object) => typeof object.text === 'string').map((object) => object.text).join('\n'));
  check('attract explains the role and finale', /live show director/i.test(attractText)
    && /FINAL 15 SECONDS.*2×/i.test(attractText), attractText);
  if (shotDir) {
    mkdirSync(shotDir, {recursive: true});
    await desktop.screenshot({path: join(shotDir, 'audit-attract.png')});
  }

  await desktop.keyboard.press('Space');
  current = await waitForState(desktop, (value) => value.mode === 'playing');
  check('keyboard starts the show', current?.mode === 'playing', JSON.stringify(current));
  const firstIncident = await waitForState(desktop, (value) => value.active?.phase === 1, 6000);
  if (firstIncident?.active) {
    await desktop.keyboard.press(String(firstIncident.active.camera + 1));
    current = await waitForState(desktop, (value) => value.hits > 0);
  }
  check('keyboard camera call scores', (current?.hits ?? 0) > 0, JSON.stringify(current));
  await desktop.evaluate(() => window.__hypeBooth.debugFinish());
  await waitForState(desktop, (value) => value.mode === 'results');
  if (shotDir) await desktop.screenshot({path: join(shotDir, 'audit-results.png')});

  const scoreAudit = await desktop.evaluate(async () => {
    const engine = await import('/src/engine.ts');
    const before = engine.newShowState();
    for (let i = 0; i < 5; i++) engine.applyAnswer(before, 'correct', 1, 10 + i * 5);
    const doubled = structuredClone(before);
    const ordinary = structuredClone(before);
    for (let i = 0; i < 3; i++) {
      engine.applyAnswer(doubled, 'correct', 1, 60 + i * 4);
      engine.applyAnswer(ordinary, 'correct', 1, 59.9);
    }
    return {
      doubled: doubled.score, doubledRating: engine.ratingFor(doubled), accuracy: doubled.hits / (doubled.hits + doubled.misses),
      ordinary: ordinary.score, ordinaryRating: engine.ratingFor(ordinary),
    };
  });
  check('finale doubles score without removing rating accuracy gate',
    scoreAudit.doubled === 7800 && scoreAudit.doubledRating === 'S' && scoreAudit.accuracy === 1
      && scoreAudit.ordinary === 5100 && scoreAudit.ordinaryRating === 'A', JSON.stringify(scoreAudit));

  await desktop.goto(`${base}/?auto=play&seed=424242`, {waitUntil: 'networkidle'});
  await waitForState(desktop, (value) => value.mode === 'playing');
  await desktop.evaluate(() => {
    const scene = window.__hypeBooth;
    scene.elapsed = 60;
    scene.active = null;
    scene.nextIdx = scene.schedule.length;
  });
  await desktop.waitForTimeout(120);
  const finale = await desktop.evaluate(() => ({
    pillVisible: window.__hypeBooth.finalCallHud.visible,
    text: window.__hypeBooth.finalCallHud.list.map((object) => object.text ?? '').join(' '),
  }));
  check('live finale pill appears at 60 seconds', finale.pillVisible && /DOUBLE POINTS/.test(finale.text), JSON.stringify(finale));
  check('no external requests', external.length === 0, external.join(', '));

  const phoneContext = await browser.newContext({
    viewport: {width: 390, height: 844}, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
  });
  const phone = await phoneContext.newPage();
  phone.on('pageerror', (error) => errors.push(String(error)));
  phone.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await phone.goto(base, {waitUntil: 'networkidle'});
  await phone.waitForTimeout(700);

  let viewport = await phone.evaluate(() => {
    const canvas = document.querySelector('canvas').getBoundingClientRect();
    const hint = document.querySelector('#orientation-hint');
    const hintRect = hint.getBoundingClientRect();
    return {
      width: canvas.width, height: canvas.height, innerWidth, innerHeight,
      hint: getComputedStyle(hint).display,
      hintBottom: hintRect.bottom, canvasTop: canvas.top,
      pointerEvents: getComputedStyle(hint).pointerEvents,
    };
  });
  check('portrait phone canvas fits and hint sits outside canvas',
    viewport.width <= viewport.innerWidth + 1 && viewport.height <= viewport.innerHeight + 1
      && viewport.hint !== 'none' && viewport.hintBottom < viewport.canvasTop
      && viewport.pointerEvents === 'none', JSON.stringify(viewport));
  if (shotDir) await phone.screenshot({path: join(shotDir, 'audit-portrait.png')});

  await phone.setViewportSize({width: 844, height: 390});
  viewport = await waitForCanvasFit(phone);
  viewport.hint = await phone.evaluate(() => getComputedStyle(document.querySelector('#orientation-hint')).display);
  check('landscape phone canvas fits and hint is hidden',
    Math.abs(viewport.width - 693.33) < 2 && Math.abs(viewport.height - 390) < 2
      && viewport.hint === 'none', JSON.stringify(viewport));
  if (shotDir) await phone.screenshot({path: join(shotDir, 'audit-landscape.png')});

  await phone.setViewportSize({width: 390, height: 844});
  const portraitAgain = await waitForCanvasFit(phone);
  portraitAgain.hint = await phone.evaluate(() => getComputedStyle(document.querySelector('#orientation-hint')).display);
  check('portrait rotation restores fitted canvas and guidance',
    Math.abs(portraitAgain.width - 390) < 2 && Math.abs(portraitAgain.height - 219.375) < 2
      && portraitAgain.hint !== 'none', JSON.stringify(portraitAgain));
  await phone.setViewportSize({width: 844, height: 390});
  viewport = await waitForCanvasFit(phone);

  await tapLogical(phone, 482, 402);
  current = await waitForState(phone, (value) => value.mode === 'playing');
  check('touch starts the show', current?.mode === 'playing', JSON.stringify(current));
  await phone.waitForTimeout(250);
  const audioState = await phone.evaluate(() => window.__hypeBooth.audio?.state ?? 'unavailable');
  check('synth audio resumes after a touch gesture', audioState === 'running', audioState);

  const firstTouch = await waitForState(phone, (value) => value.active?.phase === 1, 6000);
  if (firstTouch?.active) {
    await touchCorrectCamera(phone, firstTouch.active);
    current = await waitForState(phone, (value) => value.hits >= 1);
  }
  check('touch camera call scores', (current?.hits ?? 0) >= 1, JSON.stringify(current));

  const phaseTwo = await waitForState(phone, (value) => value.active?.phase === 2, 26000);
  if (phaseTwo?.active) {
    await touchCorrectCamera(phone, phaseTwo.active);
    const locked = await waitForState(phone, (value) => value.active?.picked === phaseTwo.active.camera, 2500);
    const effectIndex = ['wave', 'confetti', 'spotlight', 'replay'].indexOf(phaseTwo.active.effect);
    if (locked && effectIndex >= 0) {
      await tapLogical(phone, 968 + (effectIndex % 2) * 192, 424 + Math.floor(effectIndex / 2) * 104);
      current = await waitForState(phone, (value) => value.hits >= 2);
    }
  }
  check('touch camera-then-effect call scores', (current?.hits ?? 0) >= 2, JSON.stringify(current));

  await phone.evaluate(() => window.__hypeBooth.debugFinish());
  current = await waitForState(phone, (value) => value.mode === 'results');
  check('touch play reaches results', current?.mode === 'results', JSON.stringify(current));
  await tapLogical(phone, 472, 486);
  let initials = await phone.evaluate(() => window.__hypeBooth.initials);
  check('touch picker edits initials', initials === 'BCE', initials);
  if (shotDir) await phone.screenshot({path: join(shotDir, 'audit-touch-results.png')});
  await tapLogical(phone, 808, 578);
  current = await waitForState(phone, (value) => value.mode === 'attract');
  let board = await phone.evaluate(() => JSON.parse(localStorage.getItem('hype-booth-board') ?? '[]'));
  check('touch save returns to attract and stores edited initials', current?.mode === 'attract'
    && board.some((entry) => entry.name === 'BCE'), JSON.stringify(board));

  await tapLogical(phone, 482, 402);
  await waitForState(phone, (value) => value.mode === 'playing');
  const unnamedIncident = await waitForState(phone, (value) => value.active?.phase === 1, 6000);
  if (unnamedIncident?.active) await touchCorrectCamera(phone, unnamedIncident.active);
  current = await waitForState(phone, (value) => value.hits > 0);
  await phone.evaluate(() => window.__hypeBooth.debugFinish());
  await waitForState(phone, (value) => value.mode === 'results');
  await tapLogical(phone, 808, 578);
  await waitForState(phone, (value) => value.mode === 'attract');
  board = await phone.evaluate(() => JSON.parse(localStorage.getItem('hype-booth-board') ?? '[]'));
  check('untouched ACE placeholder is not saved', (current?.hits ?? 0) > 0
    && !board.some((entry) => entry.name === 'ACE'), JSON.stringify(board));

  await tapLogical(phone, 482, 402);
  await waitForState(phone, (value) => value.mode === 'playing');
  await phone.evaluate(() => window.__hypeBooth.debugFinish());
  await waitForState(phone, (value) => value.mode === 'results');
  await tapLogical(phone, 472, 578);
  current = await waitForState(phone, (value) => value.mode === 'playing');
  const touchTimerCleared = await phone.evaluate(() => window.__hypeBooth.resultsIdleTimer === null);
  check('touch rematch starts a show and cancels result timer', current?.mode === 'playing'
    && touchTimerCleared, JSON.stringify({mode: current?.mode, touchTimerCleared}));
  await phone.evaluate(() => window.__hypeBooth.debugFinish());
  await waitForState(phone, (value) => value.mode === 'results');
  for (const key of ['f', 'm', 'x']) await phone.keyboard.press(key);
  initials = await phone.evaluate(() => window.__hypeBooth.initials);
  check('keyboard F and M initials remain supported', initials === 'FMX', initials);
  await phone.keyboard.press('Space');
  current = await waitForState(phone, (value) => value.mode === 'playing');
  const timerCleared = await phone.evaluate(() => window.__hypeBooth.resultsIdleTimer === null);
  check('keyboard rematch starts a new show and cancels result timer', current?.mode === 'playing'
    && timerCleared, JSON.stringify({mode: current?.mode, timerCleared}));

  const idleIncident = await waitForState(phone, (value) => value.active?.phase === 1, 6000);
  if (idleIncident?.active) await touchCorrectCamera(phone, idleIncident.active);
  current = await waitForState(phone, (value) => value.hits > 0);
  await phone.evaluate(() => window.__hypeBooth.debugFinish());
  await waitForState(phone, (value) => value.mode === 'results');
  await phone.keyboard.press('z');
  await phone.waitForTimeout(12_000);
  await phone.keyboard.press('x');
  await phone.waitForTimeout(12_000);
  current = await state(phone);
  check('keyboard activity resets results idle timer', current.mode === 'results', JSON.stringify(current));
  await tapLogical(phone, 1200, 600);
  await phone.waitForTimeout(12_000);
  current = await state(phone);
  check('pointer activity resets results idle timer', current.mode === 'results', JSON.stringify(current));
  await phone.waitForTimeout(9_000);
  current = await state(phone);
  board = await phone.evaluate(() => JSON.parse(localStorage.getItem('hype-booth-board') ?? '[]'));
  const autoSavedNames = board.filter((entry) => entry.name === 'XZX');
  check('idle results auto-save once and return to attract', current.mode === 'attract'
    && autoSavedNames.length === 1, JSON.stringify({mode: current.mode, autoSavedNames}));

  await phone.keyboard.press('m');
  current = await state(phone);
  check('mute shortcut works on attract', current.muted === true, JSON.stringify(current));
  await phone.emulateMedia({reducedMotion: 'reduce'});
  await phone.evaluate(() => localStorage.setItem(
    'hype-booth-settings', JSON.stringify({muted: true, reducedMotion: true})));
  await phone.reload({waitUntil: 'networkidle'});
  current = await state(phone);
  check('manual MOTION: CALM setting persists', current.reducedMotion === true && current.muted === true,
    JSON.stringify(current));
  await phone.evaluate(() => localStorage.setItem(
    'hype-booth-settings', JSON.stringify({muted: false, reducedMotion: false})));
  await phone.reload({waitUntil: 'networkidle'});
  current = await state(phone);
  check('OS reduced-motion preference is not auto-adopted (confirmed candidate gap)',
    current.reducedMotion === false, JSON.stringify(current));

  check('no page or console errors', errors.length === 0, errors.join(' | '));
  console.log(JSON.stringify({passed: checks.filter((entry) => entry.ok).length,
    total: checks.length, checks, scoreAudit, errors, external}, null, 2));
} finally {
  await browser.close();
}

if (checks.some((entry) => !entry.ok)) process.exit(1);