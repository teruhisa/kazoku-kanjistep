import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createAppServer } from '../../src/server/createAppServer.js';

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchChromeCdp() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-r7-chrome-'));
  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let wsEndpoint = null;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome DevTools')), 12000);
    const onData = (chunk) => {
      const m = chunk.toString('utf8').match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        wsEndpoint = m[1];
        resolve();
      }
    };
    chrome.stderr.on('data', onData);
    chrome.stdout.on('data', onData);
    chrome.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code})`));
    });
  });

  const baseHttp = wsEndpoint.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const targets = await (await fetch(`${baseHttp}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let seq = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push((msg.params.args || []).map((a) => a.value || a.description || '').join(' '));
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send('Page.enable');
  await send('Runtime.enable');

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'Eval exception');
    return res.result?.value;
  };

  const waitForSelector = async (sel, timeoutMs = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await evaluate(`Boolean(document.querySelector(${JSON.stringify(sel)}))`)) return;
      await sleep(50);
    }
    throw new Error(`Timed out waiting for selector: ${sel}`);
  };

  const close = async () => {
    try { ws.close(); } catch {}
    try { chrome.kill('SIGTERM'); } catch {}
    await sleep(200);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  };

  return { send, evaluate, waitForSelector, close, consoleErrors, pageErrors };
}

test('Round 7 E2E: Cute Corgi, clean kid study layout (zero 2nd/3rd bars & zero parent settings), strolling mascot, smooth circular timer, /parent portal, and /design-review live apply', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-r7-e2e-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  try {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });

    // 1. Kid Home Screen: custom app logo, horizontal layout, NO grade card, NO companion switcher, NO parent buttons
    // Default companion is now Moko ('cat'), so Moko renders on Home and aligns right stack height with left hero card.
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="home-screen"]');
    await browser.waitForSelector('[data-testid="companion-buddy"]');
    const homeCheck = await browser.evaluate(`(() => {
      const hero = document.querySelector('.home-hero-card')?.getBoundingClientRect();
      const buddy = document.querySelector('.home-right-stack .companion-buddy')?.getBoundingClientRect();
      return {
        hasBrandLogoSvg: Boolean(document.querySelector('[data-testid="app-brand-logo"] svg')),
        hasHomeLogoSvg: Boolean(document.querySelector('[data-testid="home-app-logo"] svg')),
        hasGradeCard: Boolean(document.querySelector('[data-testid="home-grade-card"]')),
        hasParentChangeGradeBtn: Boolean(document.querySelector('[data-testid="home-change-grade-btn"]')),
        hasCompanionSwitcher: Boolean(document.querySelector('[data-testid="companion-switcher"]')),
        homeLayout: document.querySelector('[data-testid="home-screen"]')?.dataset?.homeLayout || '',
        defaultMascotName: document.querySelector('.companion-name-pill')?.textContent?.trim() || '',
        defaultMascotBottomDiff: hero && buddy ? Math.round(Math.abs(hero.bottom - buddy.bottom)) : 999,
      };
    })()`);
    assert.equal(homeCheck.hasBrandLogoSvg, true);
    assert.equal(homeCheck.hasHomeLogoSvg, true);
    assert.equal(homeCheck.hasGradeCard, false, 'Kid Home Screen must hide current-grade card');
    assert.equal(homeCheck.hasParentChangeGradeBtn, false, 'Kid Home Screen must have zero parent settings buttons');
    assert.equal(homeCheck.hasCompanionSwitcher, false, 'Mascot switcher must be moved out of kid app to /parent');
    assert.equal(homeCheck.homeLayout, 'bento-split');
    assert.equal(homeCheck.defaultMascotName, 'もこ', 'Default companion on Kid Home must be Moko (cat)');
    assert.ok(homeCheck.defaultMascotBottomDiff <= 2, `Right stack with default Moko must match left Home card height (diff=${homeCheck.defaultMascotBottomDiff}px)`);
    const kidBadgeIcons = await browser.evaluate(`document.querySelectorAll('.app-icon-badge').length`);
    assert.ok(kidBadgeIcons >= 5, `Kid Home must render unified Option C soft-badge SVG icons (found ${kidBadgeIcons})`);

    // Open /parent -> must default to Settings tab in 1st position, heading free of （ねこ・コーギー）, Moko active by default
    await browser.send('Page.navigate', { url: `${baseUrl}/parent` });
    await browser.waitForSelector('[data-testid="pp-settings-panel"]');
    const parentInitialCheck = await browser.evaluate(`(() => ({
      hasDesignLink: Boolean(document.querySelector('a[href*="/design-review"]')),
      firstTab: document.querySelector('.pp-nav-tabs .pp-tab-btn')?.dataset?.tab || '',
      settingsTabSelected: document.querySelector('[data-testid="pp-tab-settings"]')?.getAttribute('aria-selected'),
      catPressed: document.querySelector('[data-testid="pp-companion-cat"]')?.getAttribute('aria-pressed'),
      settingsText: document.querySelector('[data-testid="pp-settings-panel"]')?.textContent || '',
      settingRowsCount: document.querySelectorAll('.pp-setting-row').length,
    }))()`);
    assert.equal(parentInitialCheck.hasDesignLink, false, '/parent must have zero design-selection links');
    assert.equal(parentInitialCheck.firstTab, 'settings', 'Settings tab must be placed 1st to match initial open view');
    assert.equal(parentInitialCheck.settingsTabSelected, 'true', '/parent must open directly on Settings tab');
    assert.equal(parentInitialCheck.catPressed, 'true', 'Moko (cat) must be selected by default in Parent Settings');
    assert.ok(!parentInitialCheck.settingsText.includes('ねこ・コーギー'), 'Mascot heading must not include （ねこ・コーギー）');
    assert.equal(parentInitialCheck.settingRowsCount, 3, 'Study/writing settings must render 3 structured rows');

    // Temporarily switch to 'none' to confirm equal-height stats card when mascot is off
    await browser.evaluate(`document.querySelector('[data-testid="pp-companion-none"]').click()`);
    await sleep(200);
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="home-screen"]');
    const noMascotCheck = await browser.evaluate(`(() => {
      const hero = document.querySelector('.home-hero-card')?.getBoundingClientRect();
      const stats = document.querySelector('[data-testid="home-stats-card"]')?.getBoundingClientRect();
      return {
        hasBuddy: Boolean(document.querySelector('[data-testid="companion-buddy"]')),
        noMascotBottomDiff: hero && stats ? Math.round(Math.abs(hero.bottom - stats.bottom)) : 999,
      };
    })()`);
    assert.equal(noMascotCheck.hasBuddy, false);
    assert.ok(noMascotCheck.noMascotBottomDiff <= 2, `Right stats card must match left Home card height when mascot is off (diff=${noMascotCheck.noMascotBottomDiff}px)`);

    // Configure Corgi mascot from /parent (opens straight to Settings tab!) -> verify live sync to Kid App!
    await browser.send('Page.navigate', { url: `${baseUrl}/parent` });
    await browser.waitForSelector('[data-testid="pp-companion-corgi"]');
    await browser.evaluate(`document.querySelector('[data-testid="pp-companion-corgi"]').click()`);
    await sleep(200);

    // Return to Kid Home -> Corgi (こむぎ) appears & right stack matches left card height -> Start Session
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="companion-buddy"]');
    const homeHeightCheck = await browser.evaluate(`(() => {
      const hero = document.querySelector('.home-hero-card')?.getBoundingClientRect();
      const buddy = document.querySelector('.home-right-stack .companion-buddy')?.getBoundingClientRect();
      return {
        heroH: Math.round(hero?.height || 0),
        bottomDiff: hero && buddy ? Math.round(Math.abs(hero.bottom - buddy.bottom)) : 999,
      };
    })()`);
    assert.ok(homeHeightCheck.bottomDiff <= 2, `Right stack bottom must align with left Home card (diff=${homeHeightCheck.bottomDiff}px)`);
    await browser.evaluate(`document.querySelector('[data-testid="home-start-session-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 2. Active Study Screen: ZERO 2nd bar, ZERO 3rd bar, topbar Home btn, strolling Corgi positioned BELOW question!
    const studyCheck = await browser.evaluate(`(() => {
      const sentenceRect = document.querySelector('[data-testid="sentence-display"]')?.getBoundingClientRect();
      const buddyRect = document.querySelector('[data-testid="companion-buddy"]')?.getBoundingClientRect();
      return {
        hasCurriculumBar: Boolean(document.querySelector('.curriculum-bar')),
        hasOrderBar: Boolean(document.querySelector('.session-order-bar')),
        hasCompanionSwitcher: Boolean(document.querySelector('[data-testid="companion-switcher"]')),
        hasTopbarHomeBtn: Boolean(document.querySelector('[data-testid="app-topbar"] [data-testid="home-nav-btn"]')),
        isStrolling: document.querySelector('[data-testid="companion-buddy"]')?.classList.contains('is-strolling'),
        hasMover: Boolean(document.querySelector('[data-testid="companion-mover"]')),
        buddyBelowSentence: Boolean(sentenceRect && buddyRect && buddyRect.top > sentenceRect.bottom),
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })()`);
    assert.equal(studyCheck.hasCurriculumBar, false, 'Study screen must hide 2nd row curriculum bar');
    assert.equal(studyCheck.hasOrderBar, false, 'Study screen must hide set-swap / overlap / prev-review row');
    assert.equal(studyCheck.hasCompanionSwitcher, false, 'Companion switcher must be absent in study');
    assert.equal(studyCheck.hasTopbarHomeBtn, true, 'Compact Home button must live in topbar');
    assert.equal(studyCheck.isStrolling, true, 'Mascot must animate strolling while waiting in study session');
    assert.equal(studyCheck.hasMover, true);
    assert.equal(studyCheck.buddyBelowSentence, true, 'Mascot must sit below the question so prompt is at top');
    assert.equal(studyCheck.overflowX, false);

    // 3. Smooth Circular 2s Auto-Advance Timer (ring + moving marker animating continuously via rAF)
    await browser.evaluate(`(() => {
      const exp = window.__KANJI_APP__.getState().card.readingExercise.expectedReading;
      window.__KANJI_APP__.dispatchCommand('submit_reading', { answer: exp });
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-marker"]');
    const angleT0 = await browser.evaluate(`document.querySelector('[data-testid="auto-advance-marker"]')?.style?.transform || ''`);
    await sleep(320);
    const angleT1 = await browser.evaluate(`document.querySelector('[data-testid="auto-advance-marker"]')?.style?.transform || ''`);
    assert.notEqual(angleT0, angleT1, `Circular timer marker must animate continuously smoothly (${angleT0} -> ${angleT1})`);

    // Advance to card 2 (alternating writing card): verify full-width non-overflowing sentence box, then Give Up for stroke demo + weak kanji!
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      if (app.getState().card?.attempt?.canAdvance) app.dispatchCommand('next_item', {});
    })()`);
    await browser.waitForSelector('[data-testid="writing-prompt-pane"]');
    const writingSentenceCheck = await browser.evaluate(`(() => {
      const box = document.querySelector('.sentence-box');
      const p = document.querySelector('.sentence-jp');
      const btn = document.querySelector('.listen-btn');
      const br = box.getBoundingClientRect();
      const pr = p.getBoundingClientRect();
      const lr = btn ? btn.getBoundingClientRect() : null;
      const cs = getComputedStyle(box);
      const innerRight = br.right - parseFloat(cs.paddingRight || '0') - parseFloat(cs.borderRightWidth || '0');
      const innerBottom = br.bottom - parseFloat(cs.paddingBottom || '0') - parseFloat(cs.borderBottomWidth || '0');
      return {
        pOverflowX: p.scrollWidth - p.clientWidth,
        boxOverflowX: box.scrollWidth - box.clientWidth,
        rightOver: Math.round(pr.right - innerRight),
        bottomOver: Math.round(pr.bottom - innerBottom),
        fullWidth: pr.width >= br.width - 50,
        listenBelow: Boolean(lr && lr.top >= pr.bottom - 4),
      };
    })()`);
    assert.ok(writingSentenceCheck.pOverflowX <= 1 && writingSentenceCheck.boxOverflowX <= 1 && writingSentenceCheck.rightOver <= 1 && writingSentenceCheck.bottomOver <= 1, `Writing sentence must never overflow box (${JSON.stringify(writingSentenceCheck)})`);
    assert.equal(writingSentenceCheck.fullWidth, true, 'Writing sentence should span full width of sentence box');
    assert.equal(writingSentenceCheck.listenBelow, true, 'Writing listen button should sit cleanly below sentence');

    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('give_up', {})`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    await sleep(150);
    const strokePlacementCheck = await browser.evaluate(`(() => {
      const promptPane = document.querySelector('[data-testid="writing-prompt-pane"]');
      const canvasPane = document.querySelector('[data-testid="writing-canvas-pane"]');
      const demo = document.querySelector('[data-testid="stroke-order-demo"]');
      const pr = promptPane?.getBoundingClientRect();
      const cr = canvasPane?.getBoundingClientRect();
      const dr = demo?.getBoundingClientRect();
      const card = demo?.querySelector('.stroke-demo-slot.is-active-char .stroke-demo-card');
      const cardR = card?.getBoundingClientRect();
      return {
        insidePromptPane: Boolean(promptPane && demo && promptPane.contains(demo)),
        notInCanvasPane: Boolean(canvasPane && demo && !canvasPane.contains(demo)),
        sideBySideWithCanvas: Boolean(dr && cr && dr.right <= cr.left + 4 && dr.top < cr.bottom && dr.bottom > cr.top),
        noClipInPrompt: Boolean(pr && cardR && cardR.right <= pr.right + 1),
      };
    })()`);
    assert.equal(strokePlacementCheck.insidePromptPane, true, 'Stroke-order model help must be rendered inside writing-prompt-pane');
    assert.equal(strokePlacementCheck.notInCanvasPane, true, 'Stroke-order model help must not sit below writing boxes in canvas-pane');
    assert.equal(strokePlacementCheck.sideBySideWithCanvas, true, 'Stroke-order model help must appear side-by-side (left/right) with writing canvas on iPad landscape');
    assert.equal(strokePlacementCheck.noClipInPrompt, true, 'Stroke-order demo card must fit cleanly inside prompt-pane without clipping');

    // 4. Design Review Studio (/design-review): pick coin, logo, corgi name, horizontal home layout -> live apply!
    await browser.send('Page.navigate', { url: `${baseUrl}/design-review` });
    await browser.waitForSelector('[data-testid="apply-coin-crown-gold"]');
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="apply-coin-crown-gold"]').click();
      document.querySelector('[data-testid="apply-logo-grid-pencil-emblem"]').click();
      document.querySelector('[data-testid="apply-corgi-name-こむぎ"]').click();
      document.querySelector('[data-testid="apply-home-layout-cockpit-strip"]').click();
    })()`);
    await sleep(250);

    // Verify applied live on Kid App (/)
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="app-brand-logo"]');
    await sleep(150);
    const appliedCheck = await browser.evaluate(`(() => ({
      hasCrownCoinSvg: Boolean(document.querySelector('.coin-svg-crown-gold')),
      hasPencilLogoSvg: Boolean(document.querySelector('.app-logo-grid-pencil-emblem')),
      corgiNameText: document.querySelector('.companion-name-pill')?.textContent?.trim() || '',
    }))()`);
    assert.equal(appliedCheck.hasCrownCoinSvg, true, 'Chosen Crown Gold coin SVG must apply live in kid app');
    assert.equal(appliedCheck.hasPencilLogoSvg, true, 'Chosen Grid Pencil logo SVG must apply live in kid app');
    assert.equal(appliedCheck.corgiNameText, 'こむぎ', 'Chosen Corgi name must apply live in kid app');

    // 5. Dedicated Parent Portal (/parent): opens on Settings tab, Progress Overview tab works, Layout A + % Progress Ring Card + On/Kun Breakdown + Calendar + Reward Delete
    await browser.send('Page.navigate', { url: `${baseUrl}/parent` });
    await browser.waitForSelector('[data-testid="pp-settings-panel"]');
    await browser.evaluate(`document.querySelector('[data-testid="pp-tab-progress"]').click()`);
    await browser.waitForSelector('[data-testid="pp-progress-overview"]');
    await browser.evaluate(`document.querySelector('[data-testid="pp-tab-kanji"]').click()`);
    await browser.waitForSelector('[data-testid="parent-kanji-coverage"]');
    const parentKanjiCheck = await browser.evaluate(`(() => ({
      hasLayoutA: Boolean(document.querySelector('[data-testid="pk-layout-weak-first-triage"]')),
      hasProgressRingCard: Boolean(document.querySelector('[data-testid="pk-progress-ring-card"]')),
      hasOnKunSummary: Boolean(document.querySelector('[data-testid="pk-onkun-summary"]')),
      hasLayoutSwitcher: Boolean(document.querySelector('.pk-layout-bar')),
      tileCountG1: document.querySelectorAll('[data-testid="pk-kanji-grid"] button').length,
      hasWeakFilterCount: document.querySelector('[data-testid="pk-filter-weak"]')?.textContent || '',
    }))()`);
    assert.equal(parentKanjiCheck.hasLayoutA, true, 'Parent Portal must use Layout A');
    assert.equal(parentKanjiCheck.hasProgressRingCard, true, 'Layout A must include Layout B % progress ring card');
    assert.equal(parentKanjiCheck.hasOnKunSummary, true, 'Parent Portal must display On-yomi / Kun-yomi summary');
    assert.equal(parentKanjiCheck.hasLayoutSwitcher, false, 'Parent Portal must hide layout design switcher');
    assert.equal(parentKanjiCheck.tileCountG1, 80, 'Grade 1 must list all 80 MEXT kanji');
    assert.match(parentKanjiCheck.hasWeakFilterCount, /にがて \([1-9]/, 'Missed kanji from kid session must show up as weak in /parent');

    // Verify default Option 3 (center-modal) Kanji detail modal opens, locks scroll, and closes on Escape/✕
    const parentBadgeIcons = await browser.evaluate(`document.querySelectorAll('.app-icon-badge').length`);
    assert.ok(parentBadgeIcons >= 8, `Parent Portal must render unified Option C soft-badge SVG icons (found ${parentBadgeIcons})`);

    await browser.evaluate(`document.querySelector('[data-testid="pk-kanji-grid"] button')?.click()`);
    await browser.waitForSelector('[data-testid="pk-detail-center-modal"]');
    const modalOpenCheck = await browser.evaluate(`(() => ({
      bodyLocked: document.body.classList.contains('pk-modal-open'),
      hasModal: Boolean(document.querySelector('[data-testid="pk-detail-center-modal"]')),
      hasInspector: Boolean(document.querySelector('[data-testid="pk-detail-center-modal"] [data-testid="parent-kanji-inspector"]')),
    }))()`);
    assert.equal(modalOpenCheck.bodyLocked, true, 'Default center-modal must lock body scroll');
    assert.equal(modalOpenCheck.hasModal, true, 'Default Kanji detail view must use center-modal');
    assert.equal(modalOpenCheck.hasInspector, true);

    await browser.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(100);
    const modalClosedCheck = await browser.evaluate(`(() => ({
      bodyLocked: document.body.classList.contains('pk-modal-open'),
      hasModal: Boolean(document.querySelector('[data-testid="pk-detail-center-modal"]')),
    }))()`);
    assert.equal(modalClosedCheck.bodyLocked, false, 'Escape must clear pk-modal-open scroll lock');
    assert.equal(modalClosedCheck.hasModal, false, 'Escape must close center-modal inspector');

    // Also verify live focus-sync switching to inline-section opens right inside clicked section & closes cleanly
    await fetch(`${baseUrl}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kanjiDetailStyle: 'inline-section' }),
    });
    await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
    await sleep(200);
    await browser.evaluate(`document.querySelector('[data-testid="pk-kanji-grid"] button')?.click()`);
    await browser.waitForSelector('[data-testid="pk-section-all"] [data-testid="pk-inline-inspector"]');
    const inspectorInSection = await browser.evaluate(`(() => {
      const insp = document.querySelector('[data-testid="pk-section-all"] [data-testid="parent-kanji-inspector"]');
      const closeBtn = document.querySelector('[data-testid="pk-close-inspector"]');
      const ok = Boolean(insp && closeBtn);
      closeBtn?.click();
      return { ok, closed: !document.querySelector('[data-testid="parent-kanji-inspector"]') };
    })()`);
    assert.equal(inspectorInSection.ok, true, 'Inline-section mode must render inspector inside clicked section');
    assert.equal(inspectorInSection.closed, true, 'Close button must dismiss inline inspector');

    // Verify Kanji quick search (filters by char/reading, shows empty state, clears cleanly)
    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="pk-search-input"]');
      inp.value = '山';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const searchMatchInfo = await browser.evaluate(`(() => {
      const tiles = Array.from(document.querySelectorAll('[data-testid="pk-kanji-grid"] button')).map((b) => b.dataset.char);
      return { count: tiles.length, hasYama: tiles.includes('山') };
    })()`);
    assert.ok(searchMatchInfo.count >= 1 && searchMatchInfo.count <= 4 && searchMatchInfo.hasYama, `Kanji search for 山 must narrow Grade 1 grid to matching tiles including 山 (${JSON.stringify(searchMatchInfo)})`);
    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="pk-search-input"]');
      inp.value = '存在しない漢字XYZ';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const hasEmptyFilterMsg = await browser.evaluate(`Boolean(document.querySelector('[data-testid="pk-empty-filter"]'))`);
    assert.equal(hasEmptyFilterMsg, true, 'Empty search result must show friendly empty-state message');
    await browser.evaluate(`document.querySelector('[data-testid="pk-search-clear"]').click()`);
    const restoredCount = await browser.evaluate(`document.querySelectorAll('[data-testid="pk-kanji-grid"] button').length`);
    assert.equal(restoredCount, 80, 'Clearing kanji search must restore all 80 Grade 1 tiles');

    // Verify Calendar tab renders with zero crash, month navigation works, and 今月へ戻る returns to current month
    await browser.evaluate(`document.querySelector('[data-testid="pp-tab-calendar"]').click()`);
    await browser.waitForSelector('[data-testid="pp-calendar-grid"]');
    const calCells = await browser.evaluate(`document.querySelectorAll('[data-testid="pp-calendar-grid"] .cal-cell').length`);
    assert.ok(calCells >= 28, 'Parent Portal calendar tab must render calendar grid cells');
    await browser.evaluate(`document.querySelector('[data-testid="pp-cal-prev-btn"]').click()`);
    await browser.waitForSelector('[data-testid="pp-cal-today-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="pp-cal-today-btn"]').click()`);
    const todayBtnGone = await browser.evaluate(`!document.querySelector('[data-testid="pp-cal-today-btn"]')`);
    assert.equal(todayBtnGone, true, 'Clicking 今月へ戻る must return to current month and hide the button');

    // Verify Rewards tab delete button uses remove_parent_reward cleanly AND offers Undo toast to restore accidental deletion
    await browser.evaluate(`document.querySelector('[data-testid="pp-tab-rewards"]').click()`);
    await browser.waitForSelector('[data-testid="pp-rewards-panel"]');
    const rewardsBefore = await browser.evaluate(`document.querySelectorAll('[data-action="pp-delete-reward"]').length`);
    assert.ok(rewardsBefore > 0);
    await browser.evaluate(`document.querySelector('[data-action="pp-delete-reward"]').click()`);
    await sleep(100);
    const rewardsAfter = await browser.evaluate(`document.querySelectorAll('[data-action="pp-delete-reward"]').length`);
    assert.equal(rewardsAfter, rewardsBefore - 1, 'Parent Portal reward deletion must remove reward cleanly');
    const hasRewardErr = await browser.evaluate(`Boolean(document.querySelector('.pp-error'))`);
    assert.equal(hasRewardErr, false, 'Parent Portal reward deletion must produce zero errors');
    const hasUndoBtn = await browser.evaluate(`Boolean(document.querySelector('[data-testid="pp-undo-delete-reward"]'))`);
    assert.equal(hasUndoBtn, true, 'Deleting a reward must offer an Undo button in the floating toast');
    await browser.evaluate(`document.querySelector('[data-testid="pp-undo-delete-reward"]').click()`);
    await sleep(100);
    const rewardsAfterUndo = await browser.evaluate(`document.querySelectorAll('[data-action="pp-delete-reward"]').length`);
    assert.equal(rewardsAfterUndo, rewardsBefore, 'Clicking Undo in toast must restore deleted reward');

    // Verify Seasonal Event Mode: Settings card, 12-event annual catalog, pinning New Year syncs live to Kid Home & clears during study
    await browser.evaluate(`document.querySelector('[data-testid="pp-tab-settings"]').click()`);
    await browser.waitForSelector('[data-testid="pp-seasonal-events"]');
    await browser.evaluate(`document.querySelector('[data-testid="pp-toggle-event-catalog"]').click()`);
    await browser.waitForSelector('[data-testid="pp-event-annual-catalog"]');
    const annualTileCount = await browser.evaluate(`document.querySelectorAll('[data-testid^="pp-event-tile-"]').length`);
    assert.equal(annualTileCount, 12, 'Parent Portal annual event catalog must list all 12 seasonal events');

    await browser.evaluate(`document.querySelector('[data-testid="pp-event-apply-new-year"]').click()`);
    await sleep(250);
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="seasonal-event-banner"], [data-action="go-home"]');
    await browser.evaluate(`(() => {
      if (!document.querySelector('[data-testid="seasonal-event-banner"]')) {
        document.querySelector('[data-action="go-home"]')?.click();
      }
    })()`);
    await browser.waitForSelector('[data-testid="seasonal-event-banner"]');
    const kidHomeEvent = await browser.evaluate(`(() => {
      const banner = document.querySelector('[data-testid="seasonal-event-banner"]');
      const speech = document.querySelector('[data-testid="companion-speech-ja"]')?.textContent || '';
      return {
        eventId: banner?.dataset.seasonalEvent || null,
        bodyAttr: document.body.dataset.homeSeasonalEvent || null,
        hasNewYearGreeting: speech.includes('あけまして'),
      };
    })()`);
    assert.equal(kidHomeEvent.eventId, 'new-year', 'Kid Home must render pinned New Year seasonal banner');
    assert.equal(kidHomeEvent.bodyAttr, 'new-year', 'Kid Home body must apply seasonal theme attribute');
    assert.equal(kidHomeEvent.hasNewYearGreeting, true, 'Kid Home mascot must display New Year greeting');

    // Entering active study session must clear seasonal home decoration for distraction-free focus
    await browser.evaluate(`document.querySelector('[data-testid="home-start-session-btn"], [data-testid="home-resume-session-btn"]').click()`);
    await sleep(200);
    const studyClean = await browser.evaluate(`({
      hasBanner: Boolean(document.querySelector('[data-testid="seasonal-event-banner"]')),
      bodyAttr: document.body.dataset.homeSeasonalEvent || null,
    })`);
    assert.equal(studyClean.hasBanner, false, 'Active study session must not show seasonal banner');
    assert.equal(studyClean.bodyAttr, null, 'Active study session must clear body seasonal attribute');

    // Verify writing question automatically opens stroke-order demo inside writing-prompt-pane when answered incorrectly
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'writing' });
      if (document.querySelector('[data-testid="stroke-order-demo"]')) {
        window.__KANJI_APP__.dispatchCommand('next_item');
      }
    })()`);
    await browser.waitForSelector('[data-testid="writing-prompt-pane"]');
    const beforeWrongHasDemo = await browser.evaluate(`Boolean(document.querySelector('[data-testid="stroke-order-demo"]'))`);
    const hasInlineErrBefore = await browser.evaluate(`Boolean(document.querySelector('[data-testid="inline-error-banner"]'))`);
    assert.equal(hasInlineErrBefore, false, 'Switching to writing mode must produce zero inline error banners');
    assert.equal(beforeWrongHasDemo, false, 'Pending writing card must not show stroke-order demo before attempt');

    await browser.evaluate(`(() => {
      const boxCount = document.querySelectorAll('[data-testid^="writing-box-"]').length || 1;
      const slash = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
      const boxStrokes = Array.from({ length: boxCount }, () => slash);
      window.__KANJI_APP__.dispatchCommand('submit_writing', { boxStrokes, selfApproved: false });
    })()`);
    await browser.waitForSelector('[data-testid="writing-prompt-pane"] [data-testid="stroke-order-demo"]');
    const afterWrongCheck = await browser.evaluate(`({
      demoInPrompt: Boolean(document.querySelector('[data-testid="writing-prompt-pane"] [data-testid="stroke-order-demo"]')),
      hasAnimatorSvg: Boolean(document.querySelector('#stroke-demo-list svg')),
      hasRetryCheckBtn: Boolean(document.querySelector('[data-testid="check-writing-btn"]')),
      hasTraceBtn: Boolean(document.querySelector('[data-testid="check-trace-btn"]')),
      hasInlineErr: Boolean(document.querySelector('[data-testid="inline-error-banner"]')),
    })`);
    assert.equal(afterWrongCheck.demoInPrompt, true, 'Wrong writing attempt must automatically display stroke-order demo inside writing-prompt-pane');
    assert.equal(afterWrongCheck.hasAnimatorSvg, true, 'Auto-opened stroke-order demo must mount animated SVG');
    assert.equal(afterWrongCheck.hasRetryCheckBtn, true, 'Wrong writing attempt must keep Check button available for retry');
    assert.equal(afterWrongCheck.hasTraceBtn, false, 'Wrong writing attempt must not show give-up-only trace check button');
    assert.equal(afterWrongCheck.hasInlineErr, false, 'Submitting wrong writing attempt must produce zero inline error banners');

    // Verify Parent Portal Today's Problem Roster tab (live active round, All-4 view, mode filters, 390px mobile layout, and Kanji List jump)
    await browser.send('Page.navigate', { url: `${baseUrl}/parent?tab=roster` });
    await browser.waitForSelector('[data-testid="pp-roster-summary"]');
    const rosterCheck = await browser.evaluate(`(() => {
      const roundsText = document.querySelector('[data-testid="pr-kpi-rounds"]')?.textContent || '';
      const freshnessText = document.querySelector('[data-testid="pr-kpi-freshness"]')?.textContent || '';
      const visibleRoundCount = document.querySelectorAll('section.pr-round-card').length;
      const activeStepCount = document.querySelectorAll('.pr-step-row').length;
      const stepListHeight = document.querySelector('.pr-step-list')?.getBoundingClientRect()?.height || 0;
      return {
        roundsText,
        freshnessText,
        visibleRoundCount,
        activeStepCount,
        stepListHeight,
        overflowDesktop: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()`);
    assert.equal(rosterCheck.overflowDesktop, false, 'Parent Roster view must have zero horizontal overflow on desktop');
    assert.equal(rosterCheck.visibleRoundCount, 1, 'Roster defaults to focusing on the active/next round');
    assert.ok(rosterCheck.activeStepCount >= 6, 'Active roster round must render its problem steps');
    assert.ok(rosterCheck.stepListHeight > 0 && rosterCheck.stepListHeight < 340, `Expected compact multi-column grid height < 340px, got ${rosterCheck.stepListHeight}px`);
    assert.match(rosterCheck.freshnessText, /^(9\d|100)%$/);

    // Switch to All 4 Rounds and filter to Reading only
    await browser.evaluate(`document.querySelector('[data-testid="pr-round-pill-all"]').click()`);
    await browser.waitForSelector('[data-testid="pp-roster-round-4"]');
    const allRoundsCount = await browser.evaluate(`document.querySelectorAll('section.pr-round-card').length`);
    assert.equal(allRoundsCount, 4, 'All 4 pill must display all 4 daily rounds');

    await browser.evaluate(`document.querySelector('[data-testid="pr-filter-reading"]').click()`);
    await sleep(60);
    const onlyReadingCount = await browser.evaluate(`({
      total: document.querySelectorAll('.pr-step-row').length,
      writingPills: document.querySelectorAll('.pr-mode-pill.is-writing').length,
    })`);
    assert.ok(onlyReadingCount.total >= 12);
    assert.equal(onlyReadingCount.writingPills, 0, 'Reading filter must hide writing steps');

    // Mobile 390px layout check with 7 parent nav tabs + roster view
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(80);
    const rosterMobileOverflow = await browser.evaluate(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(rosterMobileOverflow, false, 'Parent Portal Roster tab must not overflow horizontally at 390px');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(50);

    // Clicking a kanji word in the roster jumps straight into the Kanji List inspector
    await browser.evaluate(`document.querySelector('.pr-word-btn')?.click()`);
    await browser.waitForSelector('[data-testid="parent-kanji-inspector"]');

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
