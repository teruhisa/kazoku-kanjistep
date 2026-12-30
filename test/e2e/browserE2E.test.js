import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createAppServer } from '../../src/server/createAppServer.js';
import { FeedbackStore } from '../../src/server/feedbackStore.js';
import { FeedbackDispatcher } from '../../src/server/feedbackDispatcher.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENSHOT_DIR = process.env.CAPTURE_SCREENSHOTS_DIR || null;

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function openParentGradeTabUnlocked(browser) {
  const isOpen = await browser.evaluate(
    `Boolean(document.querySelector('[data-testid="rewards-hub-drawer"]'))`
  );
  if (!isOpen) {
    await browser.evaluate(`(() => {
      const desktopBtn = document.querySelector('[data-testid="parent-hub-grade-toggle"]');
      const mobileBtn = document.querySelector('[data-testid="mobile-grade-trigger"]');
      const target =
        desktopBtn && getComputedStyle(desktopBtn).display !== 'none'
          ? desktopBtn
          : mobileBtn && getComputedStyle(mobileBtn).display !== 'none'
            ? mobileBtn
            : desktopBtn || mobileBtn || document.querySelector('[data-testid="rewards-hub-toggle"]');
      if (!target) throw new Error('Could not find Parent Hub entry button');
      target.click();
    })()`);
    await browser.waitForSelector('[data-testid="rewards-hub-drawer"]');
  }

  await browser.evaluate(`(() => {
    const gradeTabBtn = document.querySelector('[data-testid="hub-tab-grade"]');
    if (gradeTabBtn && gradeTabBtn.getAttribute('aria-pressed') !== 'true') {
      gradeTabBtn.click();
    }
  })()`);
  await browser.waitForSelector('[data-testid="parent-current-grade-summary"]');

  const gatePrompt = await browser.evaluate(
    `document.querySelector('[data-testid="parent-gate-question"]')?.textContent?.trim() || null`
  );
  if (gatePrompt) {
    const m = gatePrompt.match(/(\d+)\s*×\s*(\d+)/);
    assert.ok(m, `Expected Parent Gate multiplication prompt, got ${gatePrompt}`);
    const ans = Number(m[1]) * Number(m[2]);
    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="parent-gate-input"]');
      inp.value = '${ans}';
      document.querySelector('[data-testid="parent-gate-unlock-btn"]').click();
    })()`);
  }
  await browser.waitForSelector('[data-testid="grade-tab-1"]');
}

async function closeParentHubIfOpen(browser) {
  const closed = await browser.evaluate(`(() => {
    const btn = document.querySelector('[data-testid="close-rewards-hub-btn"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (closed) {
    await sleep(40);
  }
}

async function selectGradeViaParentHub(browser, grade, { close = true } = {}) {
  await openParentGradeTabUnlocked(browser);
  await browser.evaluate(`document.querySelector('[data-testid="grade-tab-${grade}"]').click()`);
  await sleep(60);
  if (close) {
    await closeParentHubIfOpen(browser);
  }
}

async function enterStudyFromHome(browser) {
  await browser.waitForSelector(
    '[data-testid="home-screen"], [data-testid="reading-card"], [data-testid="writing-canvas-pane"], [data-testid="session-complete-card"]'
  );
  await browser.evaluate(`(() => {
    const resumeBtn = document.querySelector('[data-testid="home-resume-session-btn"]');
    const startBtn = document.querySelector('[data-testid="home-start-session-btn"]');
    const target = resumeBtn && !resumeBtn.disabled ? resumeBtn : startBtn && !startBtn.disabled ? startBtn : null;
    if (target) target.click();
  })()`);
}

async function launchChromeCdp() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-chrome-'));
  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,920',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let wsUrl = null;
  let stderrBuf = '';
  chrome.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString();
    const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) wsUrl = m[1];
  });

  for (let i = 0; i < 80 && !wsUrl; i += 1) {
    await sleep(100);
  }
  if (!wsUrl) {
    chrome.kill('SIGKILL');
    throw new Error(`Chrome CDP failed to start:\n${stderrBuf}`);
  }

  const portMatch = wsUrl.match(/:(\d+)\//);
  const debugPort = portMatch[1];
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const consoleErrors = [];
  const pageErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params?.exceptionDetails?.text || 'Uncaught exception');
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(msg.params.args?.map((a) => a.value || a.description).join(' ') || 'console.error');
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }

  async function waitForSelector(selector, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
      if (found) return;
      await sleep(80);
    }
    throw new Error(`Timed out waiting for selector: ${selector}`);
  }

  async function saveShot(filename) {
    if (!SCREENSHOT_DIR) return;
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(SCREENSHOT_DIR, filename), Buffer.from(data, 'base64'));
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 920,
    deviceScaleFactor: 2,
    mobile: false,
  });

  return {
    send,
    evaluate,
    waitForSelector,
    saveShot,
    consoleErrors,
    pageErrors,
    close: async () => {
      try { ws.close(); } catch {}
      chrome.kill('SIGTERM');
      await new Promise((r) => chrome.once('exit', r));
      fs.rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

test('Real Headless Chrome E2E: Reading Furigana, English Hint, 4x4 Pencil Writing, Stroke Order Give-Up, Learning Bank & 10->3 Studio', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-'));
  const e2eFeedbackStore = new FeedbackStore(tmpDir);
  const e2eDispatchedRequests = [];
  const e2eFeedbackDispatcher = new FeedbackDispatcher({
    store: e2eFeedbackStore,
    workspaceDir: tmpDir,
    getAppBaseUrl: () => baseUrl,
    env: {
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:59997',
      ANTIGRAVITY_CSRF_TOKEN: 'e2e-mock-csrf',
      ANTIGRAVITY_PROJECT_ID: 'e2e-mock-proj',
    },
    fetchImpl: async (url, init) => {
      e2eDispatchedRequests.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ conversation: { conversationId: `e2e-conv-${e2eDispatchedRequests.length}` } }),
      };
    },
  });
  const { server } = createAppServer({
    dataDir: tmpDir,
    feedbackStore: e2eFeedbackStore,
    feedbackDispatcher: e2eFeedbackDispatcher,
    buildId: 'e2e-build-v1',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  try {
    // 1. Open Main App (FB-015: fresh `/` lands on Home Screen -> click Start Session to enter Study;
    //    QA-008: default theme is chosen finalist Design B — Pencil Workbench, Grade 1 Reading)
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="home-screen"]');
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    // Select standalone Reading tab for consecutive Reading-card assertions (steps 1-2c)
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // Verify out-of-grade kanji have <ruby><rt> furigana (毎日, 元気, 行 are G2 in G1!) while target 学校 has NO furigana
    // QA-001: Also verify Reading Mode is typing-first with NO upfront multiple-choice options!
    const readingAudit = await browser.evaluate(`(() => {
      const rubies = [...document.querySelectorAll('[data-testid="sentence-display"] ruby[data-out-of-grade="true"]')];
      const target = document.querySelector('[data-testid="reading-target"]');
      return {
        design: document.body.dataset.design,
        rubyCount: rubies.length,
        rubyTexts: rubies.map(r => r.textContent),
        targetText: target?.textContent?.trim(),
        targetHasRuby: Boolean(target?.querySelector('rt')),
        hasUpfrontChoices: Boolean(document.querySelector('[data-testid="reading-choices"]')),
        hasTypingInput: Boolean(document.querySelector('[data-testid="reading-text-input"]')),
        hasEnglishHintBtn: Boolean(document.querySelector('[data-testid="hint-btn"]')),
        hasChoiceHintBtn: Boolean(document.querySelector('[data-testid="choice-hint-btn"]')),
      };
    })()`);
    assert.equal(readingAudit.design, 'pencil-workbench');
    assert.ok(readingAudit.rubyCount >= 3, `Expected >= 3 out-of-grade rubies in G1 sentence, got ${readingAudit.rubyCount}`);
    assert.equal(readingAudit.targetText, '学校');
    assert.equal(readingAudit.targetHasRuby, false);
    assert.equal(readingAudit.hasUpfrontChoices, false, 'QA-001: Initial Reading card must NOT show multiple-choice options up front');
    assert.equal(readingAudit.hasTypingInput, true);
    assert.equal(readingAudit.hasEnglishHintBtn, true);
    assert.equal(readingAudit.hasChoiceHintBtn, true);

    // 2. Type partial reading draft, then activate English Hint -> draft preserved, Learning Bank = 1, choices STILL hidden
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'がっ';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="hint-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    const hintText = await browser.evaluate(`document.querySelector('[data-testid="english-hint-sentence"]').textContent`);
    assert.match(hintText, /go to school/i);
    const bankCount1 = await browser.evaluate(`document.querySelector('[data-testid="learning-bank-count"]').textContent.trim()`);
    assert.equal(bankCount1, '1');
    const draftAfterEnglishHint = await browser.evaluate(`document.querySelector('[data-testid="reading-text-input"]').value`);
    assert.equal(draftAfterEnglishHint, 'がっ', 'QA-001: English Hint click must preserve in-progress reading draft');
    const choicesAfterEnglishHint = await browser.evaluate(`Boolean(document.querySelector('[data-testid="reading-choices"]'))`);
    assert.equal(choicesAfterEnglishHint, false, 'QA-001: English Hint must stay independent from 4-Choice Hint');

    // 2b. QA-001: Activate 4-Choice Hint -> draft still preserved, reveals 4 options, no duplicate bank note, single hintCount
    await browser.evaluate(`document.querySelector('[data-testid="choice-hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-choices"]');
    const choiceHintAudit = await browser.evaluate(`(() => {
      const choiceBtns = [...document.querySelectorAll('[data-testid="reading-choices"] button')];
      const choicePanel = document.querySelector('[data-testid="choice-hint-panel"]');
      const state = window.__KANJI_APP__.getState();
      return {
        choiceCount: choiceBtns.length,
        choiceMetrics: choiceBtns.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            label: el.textContent.trim(),
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
            touchAction: getComputedStyle(el).touchAction,
          };
        }),
        choiceHintBtnDisabled: document.querySelector('[data-testid="choice-hint-btn"]').disabled,
        draftValue: document.querySelector('[data-testid="reading-text-input"]').value,
        hasDuplicateBankNoteInChoicePanel: Boolean(choicePanel?.querySelector('.choice-hint-bank-note')),
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
        entryHintCount: state.learningBank.entries[0]?.hintCount,
      };
    })()`);
    assert.equal(choiceHintAudit.choiceCount, 4);
    for (const c of choiceHintAudit.choiceMetrics) {
      assert.ok(
        c.width >= 44 && c.height >= 44,
        `QA-017: Reading .choice-btn ("${c.label}") must be >= 44x44px (got ${c.width}x${c.height})`
      );
      assert.equal(c.touchAction, 'manipulation', `QA-017: Reading .choice-btn ("${c.label}") must set touch-action: manipulation`);
    }
    assert.equal(choiceHintAudit.choiceHintBtnDisabled, true);
    assert.equal(choiceHintAudit.draftValue, 'がっ', 'QA-001: 4-Choice Hint click must preserve in-progress reading draft');
    assert.equal(choiceHintAudit.hasDuplicateBankNoteInChoicePanel, false, 'Should not repeat Saved to Learning Bank note when English Hint panel is already shown');
    assert.equal(choiceHintAudit.bankCount, '1');
    assert.equal(choiceHintAudit.entryHintCount, 1, 'Using both hints on one card must not double-count hintCount');
    await browser.saveShot('01-reading-notebook-hint.png');

    await browser.evaluate(`document.querySelector('[data-testid="reading-choice-がっこう"]').click()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');
    const afterChoiceAnswer = await browser.evaluate(`(() => ({
      feedbackText: document.querySelector('[data-testid="attempt-feedback"]')?.textContent || '',
      bankCount: document.querySelector('[data-testid="learning-bank-count"]')?.textContent?.trim() || '',
    }))()`);
    assert.match(afterChoiceAnswer.feedbackText, /れんしゅうリスト/);
    assert.equal(afterChoiceAnswer.bankCount, '1');

    // 2c. QA-001 & QA-011: Advance to next Reading card (先生) -> choices hidden & draft cleared;
    //     typing cleanly masters without adding to Learning Bank, disables Skip, and post-correct English Hint omits bank note
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await sleep(150);
    const cleanTypingAudit = await browser.evaluate(`(() => {
      const hasChoicesBefore = Boolean(document.querySelector('[data-testid="reading-choices"]'));
      const skipDisabledBefore = document.querySelector('[data-testid="skip-btn"]').disabled;
      const input = document.querySelector('[data-testid="reading-text-input"]');
      const initialDraftOnNextCard = input.value;
      input.value = 'せんせい';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      const skipDisabledAfterCorrect = document.querySelector('[data-testid="skip-btn"]').disabled;
      document.querySelector('[data-testid="hint-btn"]').click();
      const hintPanel = document.querySelector('[data-testid="english-hint-panel"]');
      return {
        hasChoicesBefore,
        skipDisabledBefore,
        initialDraftOnNextCard,
        hasChoicesAfter: Boolean(document.querySelector('[data-testid="reading-choices"]')),
        status: window.__KANJI_APP__.getState().card.attempt.status,
        recordedInBank: window.__KANJI_APP__.getState().card.attempt.recordedInBank,
        skipDisabledAfterCorrect,
        hintPanelVisibleAfterCleanCorrect: Boolean(hintPanel),
        hasBankNoteAfterCleanCorrect: Boolean(hintPanel?.querySelector('.hint-bank-note')),
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
      };
    })()`);
    assert.equal(cleanTypingAudit.hasChoicesBefore, false);
    assert.equal(cleanTypingAudit.skipDisabledBefore, false, 'QA-011: Reading Skip button must be enabled before resolving');
    assert.equal(cleanTypingAudit.initialDraftOnNextCard, '');
    assert.equal(cleanTypingAudit.hasChoicesAfter, false);
    assert.equal(cleanTypingAudit.status, 'correct');
    assert.equal(cleanTypingAudit.recordedInBank, false, 'QA-011: Post-correct English Hint must keep recordedInBank=false');
    assert.equal(cleanTypingAudit.skipDisabledAfterCorrect, true, 'QA-011: Reading Skip button must be disabled after correct');
    assert.equal(cleanTypingAudit.hintPanelVisibleAfterCleanCorrect, true, 'QA-011: Post-correct English Hint must still reveal translation');
    assert.equal(cleanTypingAudit.hasBankNoteAfterCleanCorrect, false, 'QA-011: Post-correct English Hint must NOT show Saved to Learning Bank note');
    assert.equal(cleanTypingAudit.bankCount, '1', 'Clean typed reading answer and post-correct English Hint must not add item to Learning Bank');

    // 3. Switch to Design B (Pencil Workbench) & Writing Mode -> test QA-005 responsive grid + 4x4 dotted canvases + Apple Pencil strokes
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-B"]').click()`);
    await sleep(200);
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    await sleep(200);

    // 3a. QA-005: Verify iPad Landscape (1024x768) in pencil-workbench keeps 2-char (学校) and 3-char (図書館)
    //     boxes strictly on ONE horizontal row with square canvases, zero overflow, and Check My Kanji above the fold!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(150);

    const qa005G1Ipad = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const grid = document.querySelector('[data-testid="writing-boxes-grid"]');
      const b0 = document.querySelector('[data-testid="writing-box-0"]').getBoundingClientRect();
      const b1 = document.querySelector('[data-testid="writing-box-1"]').getBoundingClientRect();
      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]').getBoundingClientRect();
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();
      const pane = document.querySelector('[data-testid="writing-canvas-pane"]');
      return {
        boxCountAttr: grid?.dataset?.boxCount,
        b0: { top: b0.top, right: b0.right, left: b0.left, width: b0.width },
        b1: { top: b1.top, right: b1.right, left: b1.left, width: b1.width },
        c0: { width: c0.width, height: c0.height },
        checkBtnBottom: checkBtn.bottom,
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        paneOverflow: pane.scrollWidth > pane.clientWidth,
      };
    })()`);
    assert.equal(qa005G1Ipad.boxCountAttr, '2');
    assert.ok(
      Math.abs(qa005G1Ipad.b0.top - qa005G1Ipad.b1.top) <= 1,
      `QA-005: G1 学校 boxes must sit strictly side-by-side on one row at 1024x768 (top0=${qa005G1Ipad.b0.top}, top1=${qa005G1Ipad.b1.top})`
    );
    assert.ok(
      qa005G1Ipad.b0.right < qa005G1Ipad.b1.left,
      `QA-005: G1 box0.right (${qa005G1Ipad.b0.right}) must be strictly left of box1.left (${qa005G1Ipad.b1.left})`
    );
    assert.ok(
      Math.abs(qa005G1Ipad.c0.width - qa005G1Ipad.c0.height) <= 1,
      `QA-005: G1 canvas0 must be strictly square (${qa005G1Ipad.c0.width}x${qa005G1Ipad.c0.height})`
    );
    assert.ok(
      qa005G1Ipad.checkBtnBottom <= 768,
      `QA-005: G1 Check My Kanji must fit above 768px fold on iPad Landscape (bottom=${qa005G1Ipad.checkBtnBottom})`
    );
    assert.equal(qa005G1Ipad.docOverflow, false, 'QA-005: G1 must have no horizontal document overflow at 1024x768');
    assert.equal(qa005G1Ipad.paneOverflow, false, 'QA-005: G1 must have no horizontal canvas-pane overflow at 1024x768');

    // 3a-ii. QA-009: Left-Hand Layout swaps grid-template-columns tracks on iPad Landscape (1024x768)
    //        AND resets single-column order (prompt ABOVE canvas) on iPad Portrait (768x1024)!
    await browser.evaluate(`document.querySelector('[data-testid="swap-hand-btn"]').click()`);
    await sleep(150);

    const qa009LeftLandscape = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const promptPane = document.querySelector('[data-testid="writing-prompt-pane"]').getBoundingClientRect();
      const canvasPane = document.querySelector('[data-testid="writing-canvas-pane"]').getBoundingClientRect();
      const b0 = document.querySelector('[data-testid="writing-box-0"]').getBoundingClientRect();
      const b1 = document.querySelector('[data-testid="writing-box-1"]').getBoundingClientRect();
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();
      const paneEl = document.querySelector('[data-testid="writing-canvas-pane"]');
      return {
        hand: document.body.dataset.hand,
        promptPane: { left: promptPane.left, width: promptPane.width, top: promptPane.top },
        canvasPane: { left: canvasPane.left, width: canvasPane.width, top: canvasPane.top },
        b0: { top: b0.top, right: b0.right, left: b0.left, width: b0.width },
        b1: { top: b1.top, right: b1.right, left: b1.left, width: b1.width },
        checkBtnBottom: checkBtn.bottom,
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        paneOverflow: paneEl.scrollWidth > paneEl.clientWidth,
      };
    })()`);
    assert.equal(qa009LeftLandscape.hand, 'left', 'QA-009: swap-hand-btn must activate Left-Hand Layout');
    assert.ok(
      qa009LeftLandscape.canvasPane.left < qa009LeftLandscape.promptPane.left,
      `QA-009: Left-Hand Layout must place canvas-pane left of prompt-pane (canvas.left=${qa009LeftLandscape.canvasPane.left}, prompt.left=${qa009LeftLandscape.promptPane.left})`
    );
    assert.ok(
      qa009LeftLandscape.canvasPane.width > qa009LeftLandscape.promptPane.width,
      `QA-009: Left-Hand Layout must give wider 1.25fr track to canvas-pane, not squeeze it (canvas.width=${qa009LeftLandscape.canvasPane.width}, prompt.width=${qa009LeftLandscape.promptPane.width})`
    );
    assert.ok(
      Math.abs(qa009LeftLandscape.b0.top - qa009LeftLandscape.b1.top) <= 1 &&
        qa009LeftLandscape.b0.right < qa009LeftLandscape.b1.left,
      `QA-009: 2-char writing boxes must stay strictly side-by-side in Left-Hand Layout at 1024x768 (top0=${qa009LeftLandscape.b0.top}, top1=${qa009LeftLandscape.b1.top})`
    );
    assert.ok(
      qa009LeftLandscape.checkBtnBottom <= 768,
      `QA-009: Check My Kanji must stay above 768px fold in Left-Hand Layout on iPad Landscape (bottom=${qa009LeftLandscape.checkBtnBottom})`
    );
    assert.equal(qa009LeftLandscape.docOverflow, false, 'QA-009: Left-Hand Layout must have no document overflow at 1024x768');
    assert.equal(qa009LeftLandscape.paneOverflow, false, 'QA-009: Left-Hand Layout must have no canvas-pane overflow at 1024x768');

    // Resize to iPad Portrait (768x1024, @media (max-width: 820px)) while still in Left-Hand Layout
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 768,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(150);

    const qa009LeftPortrait = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const promptPane = document.querySelector('[data-testid="writing-prompt-pane"]').getBoundingClientRect();
      const canvasPane = document.querySelector('[data-testid="writing-canvas-pane"]').getBoundingClientRect();
      return {
        hand: document.body.dataset.hand,
        promptPane: { top: promptPane.top, bottom: promptPane.bottom, left: promptPane.left, width: promptPane.width },
        canvasPane: { top: canvasPane.top, bottom: canvasPane.bottom, left: canvasPane.left, width: canvasPane.width },
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })()`);
    assert.equal(qa009LeftPortrait.hand, 'left', 'QA-009: Must remain in Left-Hand Layout while checking iPad Portrait');
    assert.ok(
      qa009LeftPortrait.promptPane.top < qa009LeftPortrait.canvasPane.top &&
        qa009LeftPortrait.promptPane.bottom <= qa009LeftPortrait.canvasPane.top + 1,
      `QA-009: On iPad Portrait (768x1024), prompt-pane must render ABOVE canvas-pane even in Left-Hand Layout (prompt.top=${qa009LeftPortrait.promptPane.top}, prompt.bottom=${qa009LeftPortrait.promptPane.bottom}, canvas.top=${qa009LeftPortrait.canvasPane.top})`
    );
    assert.ok(
      Math.abs(qa009LeftPortrait.promptPane.left - qa009LeftPortrait.canvasPane.left) <= 1 &&
        Math.abs(qa009LeftPortrait.promptPane.width - qa009LeftPortrait.canvasPane.width) <= 2,
      `QA-009: On iPad Portrait (768x1024), panes must stack in a single full-width column (prompt.width=${qa009LeftPortrait.promptPane.width}, canvas.width=${qa009LeftPortrait.canvasPane.width})`
    );
    assert.equal(qa009LeftPortrait.docOverflow, false, 'QA-009: iPad Portrait Left-Hand Layout must have no horizontal overflow');

    // Restore iPad Landscape (1024x768) & Right-Hand Layout cleanly
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(100);
    await browser.evaluate(`document.querySelector('[data-testid="swap-hand-btn"]').click()`);
    await sleep(150);

    const qa009RestoredRight = await browser.evaluate(`(() => {
      const promptPane = document.querySelector('[data-testid="writing-prompt-pane"]').getBoundingClientRect();
      const canvasPane = document.querySelector('[data-testid="writing-canvas-pane"]').getBoundingClientRect();
      return {
        hand: document.body.dataset.hand,
        promptLeft: promptPane.left,
        canvasLeft: canvasPane.left,
        promptWidth: promptPane.width,
        canvasWidth: canvasPane.width,
      };
    })()`);
    assert.equal(qa009RestoredRight.hand, 'right', 'QA-009: Right-Hand Layout must be cleanly restored');
    assert.ok(qa009RestoredRight.promptLeft < qa009RestoredRight.canvasLeft, 'QA-009: Restored Right-Hand Layout places prompt left of canvas');
    assert.ok(qa009RestoredRight.canvasWidth > qa009RestoredRight.promptWidth, 'QA-009: Restored Right-Hand Layout keeps wider track on canvas');

    // Switch to Grade 3 (図書館 — 3 boxes) via Parent Hub at 1024x768
    await selectGradeViaParentHub(browser, 3);
    await browser.waitForSelector('[data-testid="kanji-canvas-2"]');
    await sleep(150);

    const qa005G3Ipad = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const grid = document.querySelector('[data-testid="writing-boxes-grid"]');
      const boxes = [0, 1, 2].map((i) => document.querySelector('[data-testid="writing-box-' + i + '"]').getBoundingClientRect());
      const canvases = [0, 1, 2].map((i) => {
        const el = document.querySelector('[data-testid="kanji-canvas-' + i + '"]');
        const r = el.getBoundingClientRect();
        return { cssW: r.width, cssH: r.height, backingW: el.width, backingH: el.height };
      });
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();
      const pane = document.querySelector('[data-testid="writing-canvas-pane"]');
      const boxMiniBtns = [...document.querySelectorAll('[data-action="undo-box"], [data-action="clear-box"]')].map((el) => {
        const r = el.getBoundingClientRect();
        return { action: el.dataset.action, box: el.dataset.boxIndex, top: r.top, width: r.width, height: r.height };
      });
      return {
        vocab: window.__KANJI_APP__.getState().card.vocab,
        boxCountAttr: grid?.dataset?.boxCount,
        boxes: boxes.map((b) => ({ top: b.top, left: b.left, right: b.right, width: b.width })),
        canvases,
        checkBtnBottom: checkBtn.bottom,
        boxMiniBtns,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        paneScrollWidth: pane.scrollWidth,
        paneClientWidth: pane.clientWidth,
      };
    })()`);
    assert.equal(qa005G3Ipad.vocab, '図書館');
    assert.equal(qa005G3Ipad.boxCountAttr, '3');
    assert.ok(
      Math.abs(qa005G3Ipad.boxes[0].top - qa005G3Ipad.boxes[1].top) <= 1 &&
        Math.abs(qa005G3Ipad.boxes[1].top - qa005G3Ipad.boxes[2].top) <= 1,
      `QA-005: G3 図書館 all 3 boxes must sit strictly on ONE horizontal row at 1024x768 (tops=${qa005G3Ipad.boxes.map((b) => b.top).join(',')})`
    );
    assert.ok(
      qa005G3Ipad.boxes[0].right < qa005G3Ipad.boxes[1].left &&
        qa005G3Ipad.boxes[1].right < qa005G3Ipad.boxes[2].left,
      'QA-005: G3 図書館 3 boxes must be strictly left-to-right without overlap'
    );
    for (const [idx, c] of qa005G3Ipad.canvases.entries()) {
      assert.ok(
        Math.abs(c.cssW - c.cssH) <= 1,
        `QA-005: G3 canvas ${idx} must be strictly square (${c.cssW}x${c.cssH})`
      );
      assert.equal(c.backingW, c.backingH, `QA-005: G3 canvas ${idx} backing buffer must be square`);
    }
    assert.equal(qa005G3Ipad.boxMiniBtns.length, 6, 'QA-017: G3 図書館 must render 3 Undo + 3 Clear buttons');
    for (const btn of qa005G3Ipad.boxMiniBtns) {
      assert.ok(
        btn.height >= 44 && btn.width >= 44,
        `QA-017: G3 図書館 ${btn.action}[box=${btn.box}] must be >= 44x44px at 1024x768 (got ${btn.width}x${btn.height})`
      );
    }
    for (const boxIdx of ['0', '1', '2']) {
      const undoBtn = qa005G3Ipad.boxMiniBtns.find((b) => b.box === boxIdx && b.action === 'undo-box');
      const clearBtn = qa005G3Ipad.boxMiniBtns.find((b) => b.box === boxIdx && b.action === 'clear-box');
      assert.ok(
        Math.abs(undoBtn.top - clearBtn.top) <= 1,
        `QA-017: G3 図書館 box ${boxIdx} Undo & Clear must stay side-by-side on one row at 1024x768 (undoTop=${undoBtn.top}, clearTop=${clearBtn.top})`
      );
    }
    assert.ok(
      qa005G3Ipad.docScrollWidth <= qa005G3Ipad.docClientWidth,
      `QA-005: G3 must have no document horizontal overflow at 1024x768 (${qa005G3Ipad.docScrollWidth} > ${qa005G3Ipad.docClientWidth})`
    );
    assert.ok(
      qa005G3Ipad.paneScrollWidth <= qa005G3Ipad.paneClientWidth,
      `QA-005: G3 must have no canvas-pane horizontal overflow at 1024x768 (${qa005G3Ipad.paneScrollWidth} > ${qa005G3Ipad.paneClientWidth})`
    );
    assert.ok(
      qa005G3Ipad.checkBtnBottom <= 768,
      `QA-005: G3 Check My Kanji must fit above 768px fold on iPad Landscape (bottom=${qa005G3Ipad.checkBtnBottom})`
    );

    // Restore Desktop 1280x920 WITHOUT re-rendering -> verify G3 図書館 stays on 1 row above 920px fold
    // AND ResizeObserver updates canvas backing buffer live!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(180);

    const qa005G3Desktop = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const boxes = [0, 1, 2].map((i) => document.querySelector('[data-testid="writing-box-' + i + '"]').getBoundingClientRect());
      const c0El = document.querySelector('[data-testid="kanji-canvas-0"]');
      const c0Rect = c0El.getBoundingClientRect();
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();
      return {
        dpr,
        tops: boxes.map((b) => b.top),
        c0CssW: c0Rect.width,
        c0CssH: c0Rect.height,
        c0BackingW: c0El.width,
        c0BackingH: c0El.height,
        checkBtnBottom: checkBtn.bottom,
      };
    })()`);
    assert.ok(
      Math.abs(qa005G3Desktop.tops[0] - qa005G3Desktop.tops[1]) <= 1 &&
        Math.abs(qa005G3Desktop.tops[1] - qa005G3Desktop.tops[2]) <= 1,
      `QA-005: G3 図書館 all 3 boxes must sit on ONE horizontal row on Desktop 1280x920 (tops=${qa005G3Desktop.tops.join(',')})`
    );
    assert.ok(
      qa005G3Desktop.checkBtnBottom <= 920,
      `QA-005: G3 Check My Kanji must fit above 920px fold on Desktop (bottom=${qa005G3Desktop.checkBtnBottom})`
    );
    assert.ok(
      qa005G3Desktop.c0BackingW > qa005G3Ipad.canvases[0].backingW,
      `QA-005: ResizeObserver must grow canvas backing buffer live on 1024x768 -> 1280x920 (${qa005G3Ipad.canvases[0].backingW} -> ${qa005G3Desktop.c0BackingW})`
    );
    assert.ok(
      Math.abs(qa005G3Desktop.c0BackingW - Math.round(qa005G3Desktop.c0CssW * qa005G3Desktop.dpr)) <= qa005G3Desktop.dpr,
      `QA-005: Desktop backing buffer must match rendered rect*dpr (${qa005G3Desktop.c0BackingW} vs ${Math.round(qa005G3Desktop.c0CssW * qa005G3Desktop.dpr)})`
    );

    // 3b. QA-005 Mobile (390x844, <=519px): verify single-column stacking, strictly square canvases,
    //     zero horizontal overflow, AND live ResizeObserver backing-buffer sync!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(180);

    const qa005Mobile = await browser.evaluate(`(() => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const boxes = [0, 1, 2].map((i) => document.querySelector('[data-testid="writing-box-' + i + '"]').getBoundingClientRect());
      const canvases = [0, 1, 2].map((i) => {
        const el = document.querySelector('[data-testid="kanji-canvas-' + i + '"]');
        const r = el.getBoundingClientRect();
        return { cssW: r.width, cssH: r.height, backingW: el.width, backingH: el.height };
      });
      const pane = document.querySelector('[data-testid="writing-canvas-pane"]');
      return {
        dpr,
        boxes: boxes.map((b) => ({ top: b.top, bottom: b.bottom, left: b.left, width: b.width })),
        canvases,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        paneScrollWidth: pane.scrollWidth,
        paneClientWidth: pane.clientWidth,
      };
    })()`);
    assert.ok(
      qa005Mobile.boxes[0].bottom < qa005Mobile.boxes[1].top &&
        qa005Mobile.boxes[1].bottom < qa005Mobile.boxes[2].top,
      `QA-005: Mobile <=519px must stack boxes cleanly in 1 column (${JSON.stringify(qa005Mobile.boxes)})`
    );
    assert.ok(
      Math.abs(qa005Mobile.boxes[0].left - qa005Mobile.boxes[1].left) <= 1 &&
        Math.abs(qa005Mobile.boxes[1].left - qa005Mobile.boxes[2].left) <= 1,
      'QA-005: Stacked mobile boxes must align in a single centered column'
    );
    for (const [idx, c] of qa005Mobile.canvases.entries()) {
      assert.ok(
        Math.abs(c.cssW - c.cssH) <= 1,
        `QA-005: Mobile canvas ${idx} must remain strictly square (${c.cssW}x${c.cssH})`
      );
      assert.equal(c.backingW, c.backingH, `QA-005: Mobile canvas ${idx} backing buffer must remain square`);
      assert.equal(
        c.backingW,
        Math.round(c.cssW * qa005Mobile.dpr),
        `QA-005: ResizeObserver must update mobile canvas ${idx} backing buffer live to Math.round(rect.width * dpr)`
      );
    }
    assert.ok(
      qa005Mobile.docScrollWidth <= qa005Mobile.docClientWidth,
      `QA-005: Mobile 390x844 must have zero document horizontal overflow (${qa005Mobile.docScrollWidth} > ${qa005Mobile.docClientWidth})`
    );
    assert.ok(
      qa005Mobile.paneScrollWidth <= qa005Mobile.paneClientWidth,
      `QA-005: Mobile 390x844 must have zero canvas-pane horizontal overflow (${qa005Mobile.paneScrollWidth} > ${qa005Mobile.paneClientWidth})`
    );

    // Restore Desktop 1280x920 and return cleanly to Grade 1 学校
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(150);

    await selectGradeViaParentHub(browser, 1);
    await browser.waitForSelector('[data-testid="kanji-canvas-1"]');
    await sleep(150);

    // QA-019: Verify Check My Kanji button starts disabled on 2-box word (学校), stays disabled with only Box 0 drawn,
    // enables immediately once Box 1 also has strokes, re-disables on Clear/Undo back to 0 strokes, then re-enables on redraw!
    const drawRes = await browser.evaluate(`(() => {
      const drawStroke = (canvas, pts) => {
        const rect = canvas.getBoundingClientRect();
        const mk = (type, pt) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
        canvas.dispatchEvent(mk('pointerdown', pts[0]));
        for (let i = 1; i < pts.length; i++) canvas.dispatchEvent(mk('pointermove', pts[i]));
        canvas.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
      };
      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]');
      const c1 = document.querySelector('[data-testid="kanji-canvas-1"]');
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]');
      const boxesHint = document.querySelector('[data-testid="check-boxes-hint"]');

      const disabledInitially = checkBtn.disabled;
      const ariaDisabledInitially = checkBtn.getAttribute('aria-disabled');
      const titleInitially = checkBtn.getAttribute('title');
      const hintHiddenInitially = Boolean(boxesHint?.hidden);
      const hintTextInitially = boxesHint?.textContent?.trim() || '';

      drawStroke(c0, [{x:25,y:20},{x:32,y:34}]);
      drawStroke(c0, [{x:50,y:16},{x:52,y:32}]);
      drawStroke(c0, [{x:20,y:44},{x:82,y:44},{x:78,y:54}]);
      const disabledAfterBox0Only = checkBtn.disabled;
      const hintHiddenAfterBox0Only = Boolean(boxesHint?.hidden);
      const hintTextAfterBox0Only = boxesHint?.textContent?.trim() || '';

      drawStroke(c1, [{x:18,y:40},{x:42,y:40}]);
      const disabledAfterBothBoxes = checkBtn.disabled;
      const ariaDisabledAfterBothBoxes = checkBtn.getAttribute('aria-disabled');
      const titleAfterBothBoxes = checkBtn.getAttribute('title');
      const hintHiddenAfterBothBoxes = Boolean(boxesHint?.hidden);
      const hintDisplayAfterBothBoxes = boxesHint ? getComputedStyle(boxesHint).display : 'none';

      // Clicking Clear on Box 1 immediately re-disables Check My Kanji & restores inline hint
      document.querySelector('[data-action="clear-box"][data-box-index="1"]').click();
      const disabledAfterClearBox1 = checkBtn.disabled;
      const hintHiddenAfterClearBox1 = Boolean(boxesHint?.hidden);
      const hintTextAfterClearBox1 = boxesHint?.textContent?.trim() || '';

      // Drawing 1 stroke in Box 1 enables, then clicking Undo back to 0 strokes immediately re-disables
      drawStroke(c1, [{x:18,y:40},{x:42,y:40}]);
      const disabledAfterRedraw1 = checkBtn.disabled;
      document.querySelector('[data-action="undo-box"][data-box-index="1"]').click();
      const disabledAfterUndoBox1ToZero = checkBtn.disabled;
      const hintHiddenAfterUndoBox1ToZero = Boolean(boxesHint?.hidden);
      const hintTextAfterUndoBox1ToZero = boxesHint?.textContent?.trim() || '';

      // Draw final 2 strokes in Box 1 so both boxes have strokes before grading
      drawStroke(c1, [{x:18,y:40},{x:42,y:40}]);
      drawStroke(c1, [{x:30,y:18},{x:30,y:86}]);
      const disabledBeforeCheck = checkBtn.disabled;
      const hintHiddenBeforeCheck = Boolean(boxesHint?.hidden);

      const pads = window.__KANJI_APP__.getPads();
      return {
        vocab: window.__KANJI_APP__.getState().card.vocab,
        design: document.body.dataset.design,
        canvas0Size: [c0.width, c0.height],
        disabledInitially,
        ariaDisabledInitially,
        titleInitially,
        hintHiddenInitially,
        hintTextInitially,
        disabledAfterBox0Only,
        hintHiddenAfterBox0Only,
        hintTextAfterBox0Only,
        disabledAfterBothBoxes,
        ariaDisabledAfterBothBoxes,
        titleAfterBothBoxes,
        hintHiddenAfterBothBoxes,
        hintDisplayAfterBothBoxes,
        disabledAfterClearBox1,
        hintHiddenAfterClearBox1,
        hintTextAfterClearBox1,
        disabledAfterRedraw1,
        disabledAfterUndoBox1ToZero,
        hintHiddenAfterUndoBox1ToZero,
        hintTextAfterUndoBox1ToZero,
        disabledBeforeCheck,
        hintHiddenBeforeCheck,
        pad0Strokes: pads[0].getStrokeCount(),
        pad1Strokes: pads[1].getStrokeCount(),
        hasGhostBeforeCheck: pads.some((p) => p.hasGhostStrokes()),
        hasToggleBeforeCheck: Boolean(document.querySelector('[data-testid="trace-ghost-toggle"]')),
        hasLegendBeforeCheck: Boolean(document.querySelector('[data-testid="box-teacher-legend-0"]')),
      };
    })()`);
    assert.equal(drawRes.vocab, '学校');
    assert.equal(drawRes.design, 'pencil-workbench');
    assert.equal(drawRes.canvas0Size[0], drawRes.canvas0Size[1], '4x4 kanji canvas must be strictly square');
    assert.equal(drawRes.disabledInitially, true, 'QA-019: check-writing-btn must be disabled initially when boxes are empty');
    assert.equal(drawRes.ariaDisabledInitially, 'true');
    assert.equal(drawRes.titleInitially, 'すべてのマスに かいてから チェックしてね');
    assert.equal(drawRes.hintHiddenInitially, false, 'QA-019: inline check-boxes-hint must be visible when boxes are empty');
    assert.equal(drawRes.hintTextInitially, '0/2マス・すべてのマスに かいてね');
    assert.equal(drawRes.disabledAfterBox0Only, true, 'QA-019: check-writing-btn must remain disabled when only Box 1 of 2 has strokes');
    assert.equal(drawRes.hintHiddenAfterBox0Only, false);
    assert.equal(drawRes.hintTextAfterBox0Only, '1/2マス・すべてのマスに かいてね');
    assert.equal(drawRes.disabledAfterBothBoxes, false, 'QA-019: check-writing-btn must enable immediately once all boxes have >= 1 stroke');
    assert.equal(drawRes.ariaDisabledAfterBothBoxes, 'false');
    assert.equal(drawRes.titleAfterBothBoxes, null);
    assert.equal(drawRes.hintHiddenAfterBothBoxes, true, 'QA-019: inline check-boxes-hint must hide once all boxes have strokes');
    assert.equal(drawRes.hintDisplayAfterBothBoxes, 'none');
    assert.equal(drawRes.disabledAfterClearBox1, true, 'QA-019: check-writing-btn must re-disable immediately after clicking Clear on Box 2');
    assert.equal(drawRes.hintHiddenAfterClearBox1, false);
    assert.equal(drawRes.hintTextAfterClearBox1, '1/2マス・すべてのマスに かいてね');
    assert.equal(drawRes.disabledAfterRedraw1, false);
    assert.equal(drawRes.disabledAfterUndoBox1ToZero, true, 'QA-019: check-writing-btn must re-disable immediately after Undo back to 0 strokes');
    assert.equal(drawRes.hintHiddenAfterUndoBox1ToZero, false);
    assert.equal(drawRes.hintTextAfterUndoBox1ToZero, '1/2マス・すべてのマスに かいてね');
    assert.equal(drawRes.disabledBeforeCheck, false);
    assert.equal(drawRes.hintHiddenBeforeCheck, true);
    assert.equal(drawRes.pad0Strokes, 3);
    assert.equal(drawRes.pad1Strokes, 2);
    assert.equal(drawRes.hasGhostBeforeCheck, false, 'QA-003: Teacher overlay must be hidden before Check My Kanji');
    assert.equal(drawRes.hasToggleBeforeCheck, false, 'QA-003: Teacher Guide toggle must be hidden before grading');
    assert.equal(drawRes.hasLegendBeforeCheck, false, 'QA-003: Teacher legend must be hidden before grading');
    await browser.saveShot('02-writing-pencil-workbench.png');

    // 3b. KID-03 & QA-003: Try 1 fail keeps teacher guide hidden; Try 2 fail unlocks faded teacher kanji behind learner strokes + toggle & legend!
    await browser.evaluate(`document.querySelector('[data-testid="check-writing-btn"]').click()`);
    const afterTry1Audit = await browser.evaluate(`(() => ({
      hasToggleAfterTry1: Boolean(document.querySelector('[data-testid="trace-ghost-toggle"]')),
      allPadsNoGhostAfterTry1: window.__KANJI_APP__.getPads().every((p) => !p.hasGhostStrokes()),
    }))()`);
    assert.equal(afterTry1Audit.hasToggleAfterTry1, false, 'KID-03: Teacher Guide toggle must stay hidden after Try 1 fail');
    assert.equal(afterTry1Audit.allPadsNoGhostAfterTry1, true, 'KID-03: Ghost overlay must stay hidden after Try 1 fail');
    await browser.evaluate(`document.querySelector('[data-testid="check-writing-btn"]').click()`);
    await browser.waitForSelector('[data-testid="trace-ghost-toggle"]');
    const afterGradeAudit = await browser.evaluate(`(() => {
      const pads = window.__KANJI_APP__.getPads();
      const toggleBtn = document.querySelector('[data-testid="trace-ghost-toggle"]');
      const legend0 = document.querySelector('[data-testid="box-teacher-legend-0"]');
      const legend1 = document.querySelector('[data-testid="box-teacher-legend-1"]');
      return {
        allPadsHaveGhost: pads.length === 2 && pads.every((p) => p.hasGhostStrokes()),
        pad0StrokesPreserved: pads[0].getStrokeCount(),
        pad1StrokesPreserved: pads[1].getStrokeCount(),
        toggleVisible: Boolean(toggleBtn),
        toggleText: toggleBtn?.textContent?.trim() || '',
        togglePressed: toggleBtn?.getAttribute('aria-pressed'),
        legend0Text: legend0?.textContent?.trim() || '',
        legend1Visible: Boolean(legend1),
        skipDisabledAfterIncorrect: document.querySelector('[data-testid="skip-btn"]').disabled,
      };
    })()`);
    assert.equal(afterGradeAudit.allPadsHaveGhost, true, 'QA-003: All writing pads must display faded teacher kanji after Check My Kanji');
    assert.equal(afterGradeAudit.pad0StrokesPreserved, 3, 'QA-003: Learner strokes must remain painted on top after grading');
    assert.equal(afterGradeAudit.pad1StrokesPreserved, 2);
    assert.equal(afterGradeAudit.toggleVisible, true, 'QA-003: trace-ghost-toggle button must appear after grading');
    assert.match(afterGradeAudit.toggleText, /おてほんを かくす/);
    assert.equal(afterGradeAudit.togglePressed, 'true');
    assert.match(afterGradeAudit.legend0Text, /うすいあかの おてほんが うしろに でているよ/);
    assert.equal(afterGradeAudit.legend1Visible, true);
    assert.equal(afterGradeAudit.skipDisabledAfterIncorrect, false, 'QA-011: Writing Skip button stays enabled while attempt is still incorrect (unresolved)');

    // Toggle Teacher Guide OFF -> ghost strokes & legend hide cleanly in-place while learner strokes stay
    await browser.evaluate(`document.querySelector('[data-testid="trace-ghost-toggle"]').click()`);
    const afterToggleOff = await browser.evaluate(`(() => {
      const pads = window.__KANJI_APP__.getPads();
      const toggleBtn = document.querySelector('[data-testid="trace-ghost-toggle"]');
      const legend0 = document.querySelector('[data-testid="box-teacher-legend-0"]');
      return {
        allPadsClearedGhost: pads.length === 2 && pads.every((p) => !p.hasGhostStrokes()),
        pad0Strokes: pads[0].getStrokeCount(),
        pad1Strokes: pads[1].getStrokeCount(),
        toggleText: toggleBtn?.textContent?.trim() || '',
        togglePressed: toggleBtn?.getAttribute('aria-pressed'),
        legendHidden: Boolean(legend0 && legend0.hidden && getComputedStyle(legend0).display === 'none'),
      };
    })()`);
    assert.equal(afterToggleOff.allPadsClearedGhost, true, 'QA-003: Clicking Hide Teacher Guide must remove ghost overlay');
    assert.equal(afterToggleOff.pad0Strokes, 3);
    assert.equal(afterToggleOff.pad1Strokes, 2);
    assert.match(afterToggleOff.toggleText, /おてほんを みる/);
    assert.equal(afterToggleOff.togglePressed, 'false');
    assert.equal(afterToggleOff.legendHidden, true, 'QA-003: Legend must hide visually when Teacher Guide is hidden');

    // Toggle Teacher Guide back ON -> ghost strokes & legend reappear cleanly in-place
    await browser.evaluate(`document.querySelector('[data-testid="trace-ghost-toggle"]').click()`);
    const afterToggleOn = await browser.evaluate(`(() => {
      const pads = window.__KANJI_APP__.getPads();
      const toggleBtn = document.querySelector('[data-testid="trace-ghost-toggle"]');
      const legend0 = document.querySelector('[data-testid="box-teacher-legend-0"]');
      return {
        allPadsHaveGhost: pads.length === 2 && pads.every((p) => p.hasGhostStrokes()),
        toggleText: toggleBtn?.textContent?.trim() || '',
        togglePressed: toggleBtn?.getAttribute('aria-pressed'),
        legendVisible: Boolean(legend0 && !legend0.hidden && getComputedStyle(legend0).display !== 'none'),
      };
    })()`);
    assert.equal(afterToggleOn.allPadsHaveGhost, true, 'QA-003: Clicking Show Teacher Guide must restore ghost overlay');
    assert.match(afterToggleOn.toggleText, /おてほんを かくす/);
    assert.equal(afterToggleOn.togglePressed, 'true');
    assert.equal(afterToggleOn.legendVisible, true);

    // Clear Box 0 for retry -> user strokes clear cleanly, check-writing-btn re-disables, while Box 1 & teacher guide stay clean
    await browser.evaluate(`document.querySelector('[data-action="clear-box"][data-box-index="0"]').click()`);
    const afterClearBox0 = await browser.evaluate(`(() => {
      const pads = window.__KANJI_APP__.getPads();
      return {
        pad0Strokes: pads[0].getStrokeCount(),
        pad1Strokes: pads[1].getStrokeCount(),
        pad0HasGhost: pads[0].hasGhostStrokes(),
        checkBtnDisabledAfterClear: document.querySelector('[data-testid="check-writing-btn"]').disabled,
      };
    })()`);
    assert.equal(afterClearBox0.pad0Strokes, 0, 'QA-003: Clearing box 0 must clear user strokes');
    assert.equal(afterClearBox0.pad1Strokes, 2);
    assert.equal(afterClearBox0.pad0HasGhost, true, 'QA-003: Clearing box 0 keeps teacher guide available until toggled off');
    assert.equal(afterClearBox0.checkBtnDisabledAfterClear, true, 'QA-019: Clearing box 0 back to 0 strokes must re-disable Check My Kanji');

    // 4. Click Give Up in Writing Mode -> verify QA-002 sequential Stroke-by-Stroke KanjiVG animator + English Hint + Bank = 2
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    await sleep(350); // allow first stroke of box 0 (学) to draw while box 1 (校) waits at 0
    const strokeDemoAudit = await browser.evaluate(`(() => {
      const svgs = [...document.querySelectorAll('[data-testid="stroke-order-demo"] svg.stroke-demo-svg')];
      const paths = document.querySelectorAll('[data-testid="stroke-order-demo"] path.stroke-demo-path');
      const cards = [...document.querySelectorAll('[data-testid="stroke-order-demo"] .stroke-demo-card')];
      const animators = window.__KANJI_APP__.getAnimators();
      return {
        svgCount: svgs.length,
        animatedStrokePaths: paths.length,
        hintVisible: Boolean(document.querySelector('[data-testid="english-hint-panel"]')),
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
        animatorCount: animators.length,
        box0Step: animators[0]?.currentStep,
        box1Step: animators[1]?.currentStep,
        box0PlayingClass: Boolean(cards[0]?.classList.contains('is-playing')),
        box1PlayingClass: Boolean(cards[1]?.classList.contains('is-playing')),
        hasReplayAllBtn: Boolean(document.querySelector('[data-testid="replay-all-strokes-btn"]')),
        skipDisabledAfterGiveUp: document.querySelector('[data-testid="skip-btn"]').disabled,
        boxesHintHiddenAfterGiveUp: Boolean(document.querySelector('[data-testid="check-boxes-hint"]')?.hidden),
      };
    })()`);
    assert.equal(strokeDemoAudit.svgCount, 2); // 学校 = 2 animated kanji boxes
    assert.equal(strokeDemoAudit.animatedStrokePaths, 18); // 学(8) + 校(10) = 18 real KanjiVG strokes!
    assert.equal(strokeDemoAudit.hintVisible, true);
    assert.equal(strokeDemoAudit.bankCount, '2');
    assert.equal(strokeDemoAudit.animatorCount, 2);
    assert.ok(
      strokeDemoAudit.box0Step > 0 && strokeDemoAudit.box0Step < 8,
      `QA-002: Expected box 0 (学) to be mid-animation (1..7), got ${strokeDemoAudit.box0Step}`
    );
    assert.equal(
      strokeDemoAudit.box1Step,
      0,
      `QA-002: Box 1 (校) must stay strictly at step 0 while box 0 (学) animates, got ${strokeDemoAudit.box1Step}`
    );
    assert.equal(strokeDemoAudit.box0PlayingClass, true, 'QA-002: Box 0 card must show .is-playing highlight');
    assert.equal(strokeDemoAudit.box1PlayingClass, false, 'QA-002: Box 1 card must not show .is-playing while waiting');
    assert.equal(strokeDemoAudit.hasReplayAllBtn, true, 'QA-002: Replay All in Order button must exist');
    assert.equal(strokeDemoAudit.skipDisabledAfterGiveUp, true, 'QA-011: Writing Skip button must be disabled after Give Up');
    assert.equal(strokeDemoAudit.boxesHintHiddenAfterGiveUp, true, 'QA-019: Inline check-boxes-hint must hide once card is locked after Give Up');
    await browser.saveShot('03-writing-giveup-stroke-order.png');

    // 4b. QA-002: Wait for box 0 (学, 8 strokes) to finish -> box 1 (校) starts advancing sequentially!
    const handoffDeadline = Date.now() + 9000;
    let handoffState = null;
    while (Date.now() < handoffDeadline) {
      handoffState = await browser.evaluate(`(() => {
        const cards = [...document.querySelectorAll('[data-testid="stroke-order-demo"] .stroke-demo-card')];
        const animators = window.__KANJI_APP__.getAnimators();
        return {
          box0Step: animators[0]?.currentStep,
          box1Step: animators[1]?.currentStep,
          box0PlayingClass: Boolean(cards[0]?.classList.contains('is-playing')),
          box1PlayingClass: Boolean(cards[1]?.classList.contains('is-playing')),
        };
      })()`);
      if (handoffState.box0Step === 8 && handoffState.box1Step > 0) break;
      await sleep(150);
    }
    assert.equal(handoffState.box0Step, 8, 'QA-002: Box 0 (学) should finish all 8 strokes before box 1 starts');
    assert.ok(handoffState.box1Step > 0, `QA-002: Box 1 (校) should begin advancing after box 0 completes, got ${handoffState.box1Step}`);
    assert.equal(handoffState.box0PlayingClass, false, 'QA-002: Box 0 should clear .is-playing once finished');
    assert.equal(handoffState.box1PlayingClass, true, 'QA-002: Box 1 should gain .is-playing when its turn starts');

    // 4c. QA-002: Click Replay All in Order -> restarts from box 0 with box 1 strictly reset to 0!
    await browser.evaluate(`document.querySelector('[data-testid="replay-all-strokes-btn"]').click()`);
    await sleep(350);
    const replayAllAudit = await browser.evaluate(`(() => {
      const cards = [...document.querySelectorAll('[data-testid="stroke-order-demo"] .stroke-demo-card')];
      const animators = window.__KANJI_APP__.getAnimators();
      return {
        box0Step: animators[0]?.currentStep,
        box1Step: animators[1]?.currentStep,
        box0PlayingClass: Boolean(cards[0]?.classList.contains('is-playing')),
        box1PlayingClass: Boolean(cards[1]?.classList.contains('is-playing')),
      };
    })()`);
    assert.ok(
      replayAllAudit.box0Step > 0 && replayAllAudit.box0Step < 8,
      `QA-002: Replay All must restart box 0 animation, got ${replayAllAudit.box0Step}`
    );
    assert.equal(replayAllAudit.box1Step, 0, 'QA-002: Replay All must reset box 1 back to step 0');
    assert.equal(replayAllAudit.box0PlayingClass, true);
    assert.equal(replayAllAudit.box1PlayingClass, false);

    // 4d. QA-002: Manual single-card step cancels outer sequence cleanly so inspection never fights sequence
    await browser.evaluate(`(() => {
      const card1Next = document.querySelector('[data-testid="stroke-animator-校"] [data-action="next"]');
      card1Next.click();
    })()`);
    const manualCancelAudit = await browser.evaluate(`(() => {
      const cards = [...document.querySelectorAll('[data-testid="stroke-order-demo"] .stroke-demo-card')];
      const animators = window.__KANJI_APP__.getAnimators();
      return {
        box0Playing: Boolean(animators[0]?.playing),
        box1Step: animators[1]?.currentStep,
        box0PlayingClass: Boolean(cards[0]?.classList.contains('is-playing')),
        box1PlayingClass: Boolean(cards[1]?.classList.contains('is-playing')),
      };
    })()`);
    assert.equal(manualCancelAudit.box0Playing, false);
    assert.equal(manualCancelAudit.box1Step, 1);
    assert.equal(manualCancelAudit.box0PlayingClass, false);
    assert.equal(manualCancelAudit.box1PlayingClass, false);

    // 4d-ii. QA-003: Toggling Teacher Guide after Give Up updates canvas in-place WITHOUT tearing down/restarting KanjiStrokeAnimator!
    const giveUpToggleAudit = await browser.evaluate(`(() => {
      const animsBefore = window.__KANJI_APP__.getAnimators();
      const anim0Ref = animsBefore[0];
      const anim1Ref = animsBefore[1];
      const slowBtn = document.querySelector('[data-testid="stroke-animator-校"] [data-action="speed"]');
      slowBtn.click(); // switch box 1 to 0.5x Slow
      const slowModeBefore = anim1Ref.slowMode;

      // Toggle Teacher Guide OFF then ON
      const toggleBtn = document.querySelector('[data-testid="trace-ghost-toggle"]');
      toggleBtn.click();
      const ghostsWhileHidden = window.__KANJI_APP__.getPads().map((p) => p.hasGhostStrokes());
      toggleBtn.click();
      const ghostsAfterRestore = window.__KANJI_APP__.getPads().map((p) => p.hasGhostStrokes());

      const animsAfter = window.__KANJI_APP__.getAnimators();
      return {
        sameAnim0Ref: animsAfter[0] === anim0Ref,
        sameAnim1Ref: animsAfter[1] === anim1Ref,
        box0PlayingAfter: Boolean(animsAfter[0]?.playing),
        box1StepAfter: animsAfter[1]?.currentStep,
        box1SlowModePreserved: slowModeBefore === true && animsAfter[1]?.slowMode === true,
        ghostsWhileHidden,
        ghostsAfterRestore,
      };
    })()`);
    assert.equal(giveUpToggleAudit.sameAnim0Ref, true, 'QA-003: Toggling Teacher Guide must not destroy KanjiStrokeAnimator 0');
    assert.equal(giveUpToggleAudit.sameAnim1Ref, true, 'QA-003: Toggling Teacher Guide must not destroy KanjiStrokeAnimator 1');
    assert.equal(giveUpToggleAudit.box0PlayingAfter, false, 'QA-003: Toggling Teacher Guide must not restart Give Up animation');
    assert.equal(giveUpToggleAudit.box1StepAfter, 1, 'QA-003: Manual step position must be preserved across Teacher Guide toggle');
    assert.equal(giveUpToggleAudit.box1SlowModePreserved, true, 'QA-003: 0.5x Slow speed selection must be preserved across toggle');
    assert.deepEqual(giveUpToggleAudit.ghostsWhileHidden, [false, false]);
    assert.deepEqual(giveUpToggleAudit.ghostsAfterRestore, [true, true]);

    // 4e. QA-002: Verify iPad Landscape (1024x768) sticky prompt-pane + side-by-side non-clipping stroke cards
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(150);
    const ipadLayoutAudit = await browser.evaluate(`(() => {
      const section = document.querySelector('[data-testid="stroke-order-demo"]');
      section.scrollIntoView({ behavior: 'instant', block: 'end' });
      const promptPane = document.querySelector('[data-testid="writing-prompt-pane"]');
      const promptStyle = getComputedStyle(promptPane);
      const promptRect = promptPane.getBoundingClientRect();
      const sectionRect = section.getBoundingClientRect();
      const activeCard = section.querySelector('.stroke-demo-slot.is-active-char .stroke-demo-card');
      const activeRect = activeCard?.getBoundingClientRect();
      const tabs = [...section.querySelectorAll('[data-action="select-stroke-char"]')];
      return {
        promptPosition: promptStyle.position,
        promptTop: promptRect.top,
        promptBottom: promptRect.bottom,
        promptWidth: promptRect.width,
        sectionRight: sectionRect.right,
        activeCardRight: activeRect?.right || 0,
        activeCardWidth: activeRect?.width || 0,
        tabCount: tabs.length,
      };
    })()`);
    assert.equal(ipadLayoutAudit.promptPosition, 'sticky', 'QA-002: Pencil Workbench prompt-pane must be sticky on iPad Landscape');
    assert.ok(
      ipadLayoutAudit.promptTop >= 0 && ipadLayoutAudit.promptTop < 768 && ipadLayoutAudit.promptBottom > 100,
      `QA-002: prompt-pane must remain visible in 1024x768 viewport when scrolled to stroke demo (top=${ipadLayoutAudit.promptTop}, bottom=${ipadLayoutAudit.promptBottom})`
    );
    assert.ok(
      ipadLayoutAudit.tabCount >= 2 && ipadLayoutAudit.activeCardWidth > 120,
      `KID-14: Compact 1-at-a-time stroke guide must render selector tabs and active card`
    );
    assert.ok(
      ipadLayoutAudit.activeCardRight <= ipadLayoutAudit.sectionRight + 1,
      `QA-002: Active stroke demo card must not clip outside section on iPad Landscape (right=${ipadLayoutAudit.activeCardRight}, sectionRight=${ipadLayoutAudit.sectionRight})`
    );

    // 4f. QA-017: Explicit iPad Landscape (1024x768) >= 44x44px touch-target audit across ALL interactive
    //     controls in Writing Mode (including mounted Stroke Animator controls after Give Up)
    //     AND a zero-blind-spot sweep of EVERY visible button/link inside #app
    const qa017TouchAudit = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const measure = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          className: typeof el.className === 'string' ? el.className.trim() : '',
          testId: el.dataset?.testid || '',
          label: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' '),
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          touchAction: cs.touchAction,
          display: cs.display,
          visibility: cs.visibility,
        };
      };
      const selectors = [
        '.design-pill',
        '.studio-link',
        '.parent-settings-btn',
        '.mode-btn',
        '.bank-trigger-btn',
        '.btn',
        '[data-action="undo-box"]',
        '[data-action="clear-box"]',
        '[data-testid="swap-hand-btn"]',
        '[data-testid="pencil-only-toggle"]',
        '[data-testid="trace-ghost-toggle"]',
        '[data-testid="replay-all-strokes-btn"]',
        '.stroke-char-tab',
        '.stroke-demo-slot.is-active-char .stroke-demo-controls .mini-btn',
      ];
      const groups = selectors.map((selector) => {
        const els = [...document.querySelectorAll(selector)];
        return {
          selector,
          count: els.length,
          items: els.map(measure),
        };
      });
      const allVisibleInteractive = [...document.querySelectorAll('#app button, #app a')]
        .map(measure)
        .filter((item) => item.display !== 'none' && item.visibility !== 'hidden' && (item.width > 0 || item.height > 0));
      const pane = document.querySelector('[data-testid="writing-canvas-pane"]');
      return {
        groups,
        allVisibleInteractive,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        paneScrollWidth: pane.scrollWidth,
        paneClientWidth: pane.clientWidth,
      };
    })()`);
    const expectedMinCounts = {
      '.design-pill': 3,
      '.studio-link': 1,
      '.parent-settings-btn': 1,
      '.mode-btn': 2,
      '.bank-trigger-btn': 1,
      '.btn': 4,
      '[data-action="undo-box"]': 2,
      '[data-action="clear-box"]': 2,
      '[data-testid="swap-hand-btn"]': 1,
      '[data-testid="pencil-only-toggle"]': 1,
      '[data-testid="trace-ghost-toggle"]': 1,
      '[data-testid="replay-all-strokes-btn"]': 1,
      '.stroke-char-tab': 2,
      '.stroke-demo-slot.is-active-char .stroke-demo-controls .mini-btn': 4,
    };
    for (const group of qa017TouchAudit.groups) {
      assert.ok(
        group.count >= expectedMinCounts[group.selector],
        `QA-017: Expected at least ${expectedMinCounts[group.selector]} elements for ${group.selector}, got ${group.count}`
      );
      for (const item of group.items) {
        assert.ok(
          item.height >= 44 && item.width >= 44,
          `QA-017: Touch target ${group.selector} ("${item.label}") must be >= 44x44px at 1024x768 (got ${item.width}x${item.height})`
        );
        assert.equal(
          item.touchAction,
          'manipulation',
          `QA-017: Touch target ${group.selector} ("${item.label}") must set touch-action: manipulation`
        );
      }
    }
    assert.ok(
      qa017TouchAudit.allVisibleInteractive.length >= 34,
      `QA-017: Expected >= 34 visible interactive button/a controls inside #app at 1024x768, got ${qa017TouchAudit.allVisibleInteractive.length}`
    );
    for (const item of qa017TouchAudit.allVisibleInteractive) {
      assert.ok(
        item.width >= 44 && item.height >= 44,
        `QA-017: Visible #app ${item.tag}.${item.className} ("${item.label}") must be >= 44x44px at 1024x768 (got ${item.width}x${item.height})`
      );
      assert.equal(
        item.touchAction,
        'manipulation',
        `QA-017: Visible #app ${item.tag}.${item.className} ("${item.label}") must set touch-action: manipulation`
      );
    }
    assert.ok(
      qa017TouchAudit.docScrollWidth <= qa017TouchAudit.docClientWidth,
      `QA-017: Writing Mode after Give Up must have zero document horizontal overflow at 1024x768 (${qa017TouchAudit.docScrollWidth} > ${qa017TouchAudit.docClientWidth})`
    );
    assert.ok(
      qa017TouchAudit.paneScrollWidth <= qa017TouchAudit.paneClientWidth,
      `QA-017: Writing Mode after Give Up must have zero canvas-pane horizontal overflow at 1024x768 (${qa017TouchAudit.paneScrollWidth} > ${qa017TouchAudit.paneClientWidth})`
    );

    // 4f-ii. QA-031 & KID-14: Verify paired 2x2 grid geometry on each tabbed 1-at-a-time stroke animator card for 学校 at 1024x768
    const qa031TwoCardAudit = await browser.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('[data-action="select-stroke-char"]')];
      return tabs.map((tab, idx) => {
        tab.click();
        const card = document.querySelectorAll('[data-testid="stroke-order-demo"] .stroke-demo-card')[idx];
        const cardRect = card.getBoundingClientRect();
        const controls = card.querySelector('.stroke-demo-controls');
        const btnInfo = (action) => {
          const el = card.querySelector('[data-action="' + action + '"]');
          const r = el.getBoundingClientRect();
          return {
            action,
            text: el.textContent.trim(),
            top: Math.round(r.top * 100) / 100,
            bottom: Math.round(r.bottom * 100) / 100,
            left: Math.round(r.left * 100) / 100,
            right: Math.round(r.right * 100) / 100,
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
          };
        };
        return {
          testId: card.dataset.testid,
          controlsDisplay: getComputedStyle(controls).display,
          cardScrollWidth: card.scrollWidth,
          cardClientWidth: card.clientWidth,
          cardRectRight: Math.round(cardRect.right * 100) / 100,
          prev: btnInfo('prev'),
          next: btnInfo('next'),
          replay: btnInfo('replay'),
          speed: btnInfo('speed'),
        };
      });
    })()`);
    assert.equal(qa031TwoCardAudit.length, 2, 'QA-031: Expected 2 stroke-demo-cards for 学校');
    for (const c of qa031TwoCardAudit) {
      assert.equal(c.controlsDisplay, 'grid', `QA-031: ${c.testId} .stroke-demo-controls must use CSS grid`);
      assert.ok(
        Math.abs(c.prev.top - c.next.top) <= 0.5,
        `QA-031: ${c.testId} prevBtn.top (${c.prev.top}) must equal nextBtn.top (${c.next.top})`
      );
      assert.ok(
        c.prev.right < c.next.left,
        `QA-031: ${c.testId} prevBtn.right (${c.prev.right}) must be strictly left of nextBtn.left (${c.next.left})`
      );
      assert.ok(
        Math.abs(c.replay.top - c.speed.top) <= 0.5,
        `QA-031: ${c.testId} replayBtn.top (${c.replay.top}) must equal speedBtn.top (${c.speed.top})`
      );
      assert.ok(
        c.replay.right < c.speed.left,
        `QA-031: ${c.testId} replayBtn.right (${c.replay.right}) must be strictly left of speedBtn.left (${c.speed.left})`
      );
      assert.ok(
        c.prev.bottom < c.replay.top,
        `QA-031: ${c.testId} Row 1 [◀][▶] (bottom=${c.prev.bottom}) must sit cleanly above Row 2 [↻ Replay][Speed] (top=${c.replay.top})`
      );
      for (const b of [c.prev, c.next, c.replay, c.speed]) {
        assert.ok(
          b.width >= 44 && b.height >= 44,
          `QA-031/QA-017: ${c.testId} ${b.action} ("${b.text}") must be >= 44x44px (got ${b.width}x${b.height})`
        );
        assert.ok(
          b.scrollWidth <= b.clientWidth,
          `QA-031: ${c.testId} ${b.action} ("${b.text}") must fit without internal text overflow (${b.scrollWidth} > ${b.clientWidth})`
        );
        assert.ok(
          b.right <= c.cardRectRight + 0.5,
          `QA-031: ${c.testId} ${b.action} must stay within .stroke-demo-card right edge (${b.right} > ${c.cardRectRight})`
        );
      }
      assert.ok(
        c.cardScrollWidth <= c.cardClientWidth,
        `QA-031: ${c.testId} must have zero horizontal overflow (${c.cardScrollWidth} > ${c.cardClientWidth})`
      );
    }

    // Restore desktop viewport for remaining steps
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(100);

    // 5. Switch to Design C (Bento Garden) + Grade 6 + Open Learning Bank drawer + Start Reinforcement Session
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-C"]').click()`);
    await sleep(180);
    await selectGradeViaParentHub(browser, 6);
    await sleep(140);
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    await sleep(150);
    await browser.saveShot('04-bento-garden-learning-bank.png');

    // Launch Reinforcement Bank Writing Review
    await browser.evaluate(`document.querySelector('[data-testid="practice-writing-bank-btn"]').click()`);
    await sleep(250);
    const reinfBadge = await browser.evaluate(`document.querySelector('[data-testid="session-source-badge"]').textContent`);
    assert.match(reinfBadge, /れんしゅうリスト/);

    // 5b. Verify real localStorage persistence across Page.reload (and ZERO learner-state.json on disk)
    const preReloadStorage = await browser.evaluate(`window.localStorage.getItem('jyouyou_kanji_learner.state.v1')`);
    assert.ok(preReloadStorage && preReloadStorage.length > 20, 'Expected learner state persisted in localStorage');
    assert.equal(fs.existsSync(path.join(tmpDir, 'learner-state.json')), false, 'Server must never create learner-state.json');

    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="session-source-badge"]');
    await sleep(250);
    const postReloadAudit = await browser.evaluate(`(() => ({
      design: document.body.dataset.design,
      badge: document.querySelector('[data-testid="session-source-badge"]')?.textContent || '',
      bankCount: document.querySelector('[data-testid="learning-bank-count"]')?.textContent?.trim() || '',
      mode: window.__KANJI_APP__.getState().preferences.mode,
      grade: window.__KANJI_APP__.getState().preferences.grade,
    }))()`);
    assert.equal(postReloadAudit.design, 'bento-garden');
    assert.match(postReloadAudit.badge, /れんしゅうリスト/);
    assert.equal(postReloadAudit.bankCount, '2');
    assert.equal(postReloadAudit.mode, 'writing');
    assert.equal(postReloadAudit.grade, 6);

    const localStorageBeforePrototypes = await browser.evaluate(`window.localStorage.getItem('jyouyou_kanji_learner.state.v1')`);

    // 6. Open /prototypes (10->3 Product Design Studio) -> verify 10 rows, 3 finalists, live iframe, QA-007 isolation, inline select & submit!
    await browser.send('Page.navigate', { url: `${baseUrl}/prototypes` });
    await browser.waitForSelector('[data-testid="ten-candidate-matrix"]');
    await sleep(500);

    const studioAudit = await browser.evaluate(`(() => {
      const fullscreenHref = document.querySelector('[data-testid="open-fullscreen-preview-link"]')?.getAttribute('href') || '';
      return {
        matrixRows: document.querySelectorAll('[data-testid="ten-candidate-matrix"] tbody tr').length,
        finalistCards: document.querySelectorAll('[data-testid^="finalist-card-"]').length,
        hasLiveIframe: Boolean(document.querySelector('[data-testid="prototype-live-iframe"]')),
        fullscreenHasPreviewParam: fullscreenHref.includes('preview=1'),
      };
    })()`);
    assert.equal(studioAudit.matrixRows, 10);
    assert.equal(studioAudit.finalistCards, 3);
    assert.equal(studioAudit.hasLiveIframe, true);
    assert.equal(studioAudit.fullscreenHasPreviewParam, true);

    // 6b. QA-007 Regression Check: interact (draw -> Check My Kanji -> Give Up) inside embedded Writing iframe!
    // Must stay in Writing Mode (NEVER snap back to Reading Mode) AND leave main localStorage 100% untouched!
    const iframeReadyStart = Date.now();
    while (Date.now() - iframeReadyStart < 8000) {
      const ready = await browser.evaluate(`(() => {
        const iframe = document.querySelector('[data-testid="prototype-live-iframe"]');
        return Boolean(iframe?.contentDocument?.querySelector('[data-testid="kanji-canvas-0"]'));
      })()`);
      if (ready) break;
      await sleep(100);
    }

    const qa007Check = await browser.evaluate(`(() => {
      const iframe = document.querySelector('[data-testid="prototype-live-iframe"]');
      const doc = iframe.contentDocument;
      const win = iframe.contentWindow;
      const drawStroke = (canvas, pts) => {
        const rect = canvas.getBoundingClientRect();
        const mk = (type, pt) => new win.PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
        canvas.dispatchEvent(mk('pointerdown', pts[0]));
        for (let i = 1; i < pts.length; i++) canvas.dispatchEvent(mk('pointermove', pts[i]));
        canvas.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
      };

      const c0 = doc.querySelector('[data-testid="kanji-canvas-0"]');
      const c1 = doc.querySelector('[data-testid="kanji-canvas-1"]');
      const iframeCheckBtn = doc.querySelector('[data-testid="check-writing-btn"]');
      const iframeCheckDisabledInitially = iframeCheckBtn.disabled;
      drawStroke(c0, [{x:20,y:20},{x:80,y:80}]);
      const iframeCheckDisabledWithOneBox = iframeCheckBtn.disabled;

      // QA-019 & KID-03: Draw in Box 1 so Check My Kanji enables cleanly, then click Check twice to unlock Teacher Guide
      drawStroke(c1, [{x:20,y:20},{x:80,y:80}]);
      const iframeCheckDisabledWithBothBoxes = iframeCheckBtn.disabled;
      iframeCheckBtn.click();
      doc.querySelector('[data-testid="check-writing-btn"]').click();
      const afterCheckMode = win.__KANJI_APP__.getState().preferences.mode;
      const hasWritingPaneAfterCheck = Boolean(doc.querySelector('[data-testid="writing-canvas-pane"]'));
      const hasFeedbackAfterCheck = Boolean(doc.querySelector('[data-testid="attempt-feedback"]'));
      const iframePadsAfterCheck = win.__KANJI_APP__.getPads().map((p) => p.hasGhostStrokes());

      // Click Give Up twice (2-tap confirm) inside Writing iframe -> reveals teacher overlay & stroke order demo
      doc.querySelector('[data-testid="giveup-btn"]').click();
      doc.querySelector('[data-testid="giveup-btn"]').click();
      const afterGiveUpMode = win.__KANJI_APP__.getState().preferences.mode;
      const hasStrokeDemoAfterGiveUp = Boolean(doc.querySelector('[data-testid="stroke-order-demo"]'));
      const iframePadsAfterGiveUp = win.__KANJI_APP__.getPads().map((p) => p.hasGhostStrokes());

      return {
        isIsolated: win.__KANJI_APP__.isIsolated(),
        iframeCheckDisabledInitially,
        iframeCheckDisabledWithOneBox,
        iframeCheckDisabledWithBothBoxes,
        afterCheckMode,
        hasWritingPaneAfterCheck,
        hasFeedbackAfterCheck,
        iframePadsAfterCheck,
        afterGiveUpMode,
        hasStrokeDemoAfterGiveUp,
        iframePadsAfterGiveUp,
        localStorageAfterIframe: window.localStorage.getItem('jyouyou_kanji_learner.state.v1'),
      };
    })()`);

    assert.equal(qa007Check.isIsolated, true);
    assert.equal(qa007Check.iframeCheckDisabledInitially, true, 'QA-019: Writing iframe Check button starts disabled');
    assert.equal(qa007Check.iframeCheckDisabledWithOneBox, true, 'QA-019: Writing iframe Check button stays disabled until both boxes are drawn');
    assert.equal(qa007Check.iframeCheckDisabledWithBothBoxes, false, 'QA-019: Writing iframe Check button enables once both boxes have strokes');
    assert.equal(qa007Check.afterCheckMode, 'writing', 'QA-007: Writing iframe must NOT snap back to Reading Mode on Check');
    assert.equal(qa007Check.hasWritingPaneAfterCheck, true);
    assert.equal(qa007Check.hasFeedbackAfterCheck, true);
    assert.deepEqual(
      qa007Check.iframePadsAfterCheck,
      [true, true],
      'QA-003: Both drawn boxes must show teacher overlay after Check'
    );
    assert.equal(qa007Check.afterGiveUpMode, 'writing', 'QA-007: Writing iframe must NOT snap back to Reading Mode on Give Up');
    assert.equal(qa007Check.hasStrokeDemoAfterGiveUp, true);
    assert.deepEqual(
      qa007Check.iframePadsAfterGiveUp,
      [true, true],
      'QA-003: Give Up must show teacher overlay on all boxes'
    );
    assert.equal(
      qa007Check.localStorageAfterIframe,
      localStorageBeforePrototypes,
      'QA-007: Embedded /prototypes iframe must NOT mutate main app localStorage!'
    );

    // Inline select Candidate A + add notes + Submit directly on webpage
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="radio-input-A"]').click();
      const ta = document.querySelector('[data-testid="design-notes-input"]');
      ta.value = 'Love the Kokugo Notebook 4x4 grid clarity!';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="submit-design-selection-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="selection-confirmation"]');
    await sleep(300);
    const confirmText = await browser.evaluate(`document.querySelector('[data-testid="selection-confirmation"]').textContent`);
    assert.match(confirmText, /Kokugo Notebook Studio/);
    await browser.saveShot('05-prototypes-10-to-3-studio.png');

    // Verify submitting design choice updated localStorage designCandidate WITHOUT wiping learner progress
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="learning-bank-count"]');
    const afterStudioReturn = await browser.evaluate(`(() => ({
      design: document.body.dataset.design,
      bankCount: document.querySelector('[data-testid="learning-bank-count"]')?.textContent?.trim() || '',
      grade: window.__KANJI_APP__.getState().preferences.grade,
    }))()`);
    assert.equal(afterStudioReturn.design, 'kokugo-notebook');
    assert.equal(afterStudioReturn.bankCount, '2', 'Design selection must preserve existing Learning Bank progress');
    assert.equal(afterStudioReturn.grade, 6);
    assert.equal(fs.existsSync(path.join(tmpDir, 'learner-state.json')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'design-selection.json')), true);

    // 7. QA-008: Fresh browser visit (empty localStorage) seeds design from server design-selection.json (currently kokugo-notebook)
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const seededFreshVisitDesign = await browser.evaluate(`document.body.dataset.design`);
    assert.equal(
      seededFreshVisitDesign,
      'kokugo-notebook',
      'QA-008: Fresh browser visit must seed active design from server design-selection.json'
    );
    // Enter standalone Reading mode for consecutive Reading-card assertions (g1-01 -> g1-02)
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 8. QA-010: Romaji-to-Hiragana typing, live preview, focus preservation on retry & hints, and Enter-to-advance
    const pressEnter = async () => {
      await browser.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
        text: '\r',
      });
      await browser.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        nativeVirtualKeyCode: 13,
      });
      await sleep(120);
    };

    // 8a. Verify label/placeholder mention romaji without spoiling Card 1 (学校 / がっこう)
    const qa010PromptMeta = await browser.evaluate(`(() => {
      const label = document.querySelector('label[for="reading-text-input"]')?.textContent || '';
      const input = document.querySelector('[data-testid="reading-text-input"]');
      const preview = document.querySelector('[data-testid="romaji-preview"]');
      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        label,
        placeholder: input?.getAttribute('placeholder') || '',
        previewHiddenInitially: Boolean(preview?.hidden),
      };
    })()`);
    assert.equal(qa010PromptMeta.itemId, 'g1-01');
    assert.match(qa010PromptMeta.label, /ローマじ/, 'QA-010: Reading label must mention romaji');
    assert.equal(qa010PromptMeta.label.includes('gakkou') || qa010PromptMeta.label.includes('がっこう'), false, 'QA-010: Label must NOT spoil Card 1 answer');
    assert.match(qa010PromptMeta.placeholder, /ローマじ/, 'QA-010: Placeholder must mention romaji');
    assert.equal(qa010PromptMeta.previewHiddenInitially, true, 'QA-010: Romaji preview must be hidden when input is empty');

    // 8b. Type 'gakkou' -> live preview shows 'がっこう' -> Enter submits & passes -> Enter advances to g1-02 (先生)
    await browser.evaluate(`document.querySelector('[data-testid="reading-text-input"]').focus()`);
    await browser.send('Input.insertText', { text: 'gakkou' });
    await sleep(60);

    const gakkouPreview = await browser.evaluate(`(() => {
      const preview = document.querySelector('[data-testid="romaji-preview"]');
      const kana = document.querySelector('[data-testid="romaji-preview-kana"]');
      return {
        hidden: Boolean(preview?.hidden),
        display: preview ? getComputedStyle(preview).display : 'none',
        previewText: preview?.textContent?.trim() || '',
        kanaText: kana?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(gakkouPreview.hidden, false, 'QA-010: Typing romaji must reveal live hiragana preview');
    assert.notEqual(gakkouPreview.display, 'none');
    assert.equal(gakkouPreview.kanaText, 'がっこう', 'QA-010: Typing gakkou must live-preview がっこう');

    // Press Enter to submit 'gakkou'
    await pressEnter();
    const afterGakkouSubmit = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      return {
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        canAdvance: state.card.attempt.canAdvance,
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
      };
    })()`);
    assert.equal(afterGakkouSubmit.itemId, 'g1-01');
    assert.equal(afterGakkouSubmit.status, 'correct', 'QA-010: Submitting romaji gakkou must grade as correct');
    assert.equal(afterGakkouSubmit.canAdvance, true);
    assert.equal(afterGakkouSubmit.bankCount, '0', 'QA-010: Clean romaji recall must not add item to Learning Bank');

    // Press Enter again to advance to Card 2 (先生)
    await pressEnter();
    const afterEnterAdvance = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      return {
        itemId: state.card.itemId,
        inputFocused: document.activeElement === input,
        inputValue: input?.value || '',
      };
    })()`);
    assert.equal(afterEnterAdvance.itemId, 'g1-02', 'QA-010: Pressing Enter after correct must advance to next card');
    assert.equal(afterEnterAdvance.inputFocused, true, 'QA-010: Advancing via Enter must focus reading input for next card');
    assert.equal(afterEnterAdvance.inputValue, '');

    // 8c. Wrong romaji submission preserves focus on reading input for immediate retry
    await browser.send('Input.insertText', { text: 'saki' });
    await sleep(60);
    await pressEnter();
    const afterWrongRomaji = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      const preview = document.querySelector('[data-testid="romaji-preview-kana"]');
      return {
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        inputFocused: document.activeElement === input,
        inputValue: input?.value || '',
        previewKana: preview?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(afterWrongRomaji.itemId, 'g1-02');
    assert.equal(afterWrongRomaji.status, 'incorrect');
    assert.equal(afterWrongRomaji.inputFocused, true, 'QA-010: Wrong romaji submission must preserve focus on reading input');
    assert.equal(afterWrongRomaji.inputValue, 'saki');
    assert.equal(afterWrongRomaji.previewKana, 'さき');

    // 8d. Clicking English Hint and 4-Choice Hint preserves focus on reading input too
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await sleep(80);
    const focusedAfterHint = await browser.evaluate(
      `document.activeElement === document.querySelector('[data-testid="reading-text-input"]')`
    );
    assert.equal(focusedAfterHint, true, 'QA-010: Clicking English Hint must keep reading input focused');

    await browser.evaluate(`document.querySelector('[data-testid="choice-hint-btn"]').click()`);
    await sleep(80);
    const focusedAfterChoiceHint = await browser.evaluate(
      `document.activeElement === document.querySelector('[data-testid="reading-text-input"]')`
    );
    assert.equal(focusedAfterChoiceHint, true, 'QA-010: Clicking 4-Choice Hint must keep reading input focused');

    // 8e. Retype 'sensei' directly without clicking back into input -> Enter submits -> Enter advances to g1-03
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.select();
    })()`);
    await browser.send('Input.insertText', { text: 'sensei' });
    await sleep(60);
    await pressEnter();
    const afterRetryCorrect = await browser.evaluate(`window.__KANJI_APP__.getState().card.attempt.status`);
    assert.equal(afterRetryCorrect, 'correct');

    await pressEnter();
    const card3Id = await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`);
    assert.equal(card3Id, 'g1-03', 'QA-010: Second Enter must advance cleanly to g1-03 (花火)');

    // 8f. Enter must NOT advance while Learning Bank drawer is open, even when canAdvance is true (gave_up),
    //     and QA-011: Reading Skip button is disabled after Give Up!
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await sleep(80);
    const readingGiveUpSkipDisabled = await browser.evaluate(
      `document.querySelector('[data-testid="skip-btn"]').disabled`
    );
    assert.equal(readingGiveUpSkipDisabled, true, 'QA-011: Reading Skip button must be disabled after Give Up');
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    // Focus drawer container (non-button) so Enter tests global Enter-to-advance suppression rather than activating Close
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-drawer"]').focus()`);
    await pressEnter();
    const stillCard3WithDrawer = await browser.evaluate(`(() => ({
      itemId: window.__KANJI_APP__.getState().card.itemId,
      drawerStillOpen: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
    }))()`);
    assert.equal(stillCard3WithDrawer.itemId, 'g1-03', 'QA-010: Enter must be ignored while Learning Bank drawer is open');
    assert.equal(stillCard3WithDrawer.drawerStillOpen, true, 'QA-010: Drawer remains open when Enter is pressed on drawer surface');

    // Close drawer (restoring focus to learning-bank-toggle per QA-040), blur trigger button, then Enter advances to g1-04 after Give Up
    await browser.evaluate(`document.querySelector('[data-testid="close-learning-bank-btn"]').click()`);
    await sleep(80);
    await browser.evaluate(`document.activeElement?.blur()`);
    await pressEnter();
    const card4Id = await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`);
    assert.equal(card4Id, 'g1-04', 'QA-010: Enter must advance after Give Up once drawer is closed');

    // 8g. QA-011: Writing Mode Skip button is enabled initially and disabled after answering correctly
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-1"]');
    await sleep(100);
    const qa011WritingCorrectAudit = await browser.evaluate(`(() => {
      const skipDisabledBefore = document.querySelector('[data-testid="skip-btn"]').disabled;
      const drawStroke = (canvas, pts) => {
        const rect = canvas.getBoundingClientRect();
        const mk = (type, pt) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
        canvas.dispatchEvent(mk('pointerdown', pts[0]));
        for (let i = 1; i < pts.length; i++) canvas.dispatchEvent(mk('pointermove', pts[i]));
        canvas.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
      };
      drawStroke(document.querySelector('[data-testid="kanji-canvas-0"]'), [{x:20,y:20},{x:80,y:80}]);
      drawStroke(document.querySelector('[data-testid="kanji-canvas-1"]'), [{x:20,y:20},{x:80,y:80}]);
      document.querySelector('[data-testid="check-writing-btn"]').click();
      const skipDisabledAfterIncorrect = document.querySelector('[data-testid="skip-btn"]').disabled;
      const hasSelfApproveBtn = Boolean(document.querySelector('[data-testid="self-approve-btn"]'));
      // Draw real KanjiVG strokes on retry instead of removed self-approve button
      const curState = window.__KANJI_APP__.getState();
      const boxes = curState.card.writingExercise.boxes;
      const svgNs = 'http://www.w3.org/2000/svg';
      const svgTmp = document.createElementNS(svgNs, 'svg');
      svgTmp.style.position = 'fixed';
      svgTmp.style.left = '-9999px';
      document.body.appendChild(svgTmp);
      boxes.forEach((box, idx) => {
        document.querySelector('[data-action="clear-box"][data-box-index="' + idx + '"]').click();
        const canvas = document.querySelector('[data-testid="kanji-canvas-' + idx + '"]');
        box.strokeData.strokes.forEach((st) => {
          const p = document.createElementNS(svgNs, 'path');
          p.setAttribute('d', st.d);
          svgTmp.appendChild(p);
          const len = p.getTotalLength();
          const pts = [];
          for (let k = 0; k <= 8; k++) {
            const pt = p.getPointAtLength((len * k) / 8);
            pts.push({ x: (pt.x / 109) * 100, y: (pt.y / 109) * 100 });
          }
          drawStroke(canvas, pts);
          p.remove();
        });
      });
      svgTmp.remove();
      document.querySelector('[data-testid="check-writing-btn"]').click();
      const state = window.__KANJI_APP__.getState();
      const writingEntry = state.learningBank.entries.find((e) => e.key === 'writing:' + state.card.itemId);
      return {
        skipDisabledBefore,
        skipDisabledAfterIncorrect,
        hasSelfApproveBtn,
        statusAfterCorrect: state.card.attempt.status,
        feedbackJaAfterRetry: state.card.attempt.feedbackJa,
        feedbackEnAfterRetry: state.card.attempt.feedbackEn,
        retryLastReason: writingEntry?.lastReason || null,
        retryHintCount: writingEntry?.hintCount ?? null,
        skipDisabledAfterCorrect: document.querySelector('[data-testid="skip-btn"]').disabled,
      };
    })()`);
    assert.equal(qa011WritingCorrectAudit.skipDisabledBefore, false, 'QA-011: Writing Skip button must be enabled initially');
    assert.equal(qa011WritingCorrectAudit.skipDisabledAfterIncorrect, false, 'QA-011: Writing Skip button stays enabled after incorrect check');
    assert.equal(qa011WritingCorrectAudit.hasSelfApproveBtn, false, 'KID-03: self-approve-btn must be removed');
    assert.equal(qa011WritingCorrectAudit.statusAfterCorrect, 'correct');
    assert.equal(qa011WritingCorrectAudit.retryLastReason, 'correct_after_retry', 'QA-019: Retry-then-self-approve must record correct_after_retry');
    assert.equal(qa011WritingCorrectAudit.retryHintCount, 0);
    assert.equal(qa011WritingCorrectAudit.feedbackJaAfterRetry.includes('はなまる'), false);
    assert.match(qa011WritingCorrectAudit.feedbackEnAfterRetry, /Learning Bank/i);
    assert.equal(qa011WritingCorrectAudit.skipDisabledAfterCorrect, true, 'QA-011: Writing Skip button must be disabled after correct');

    // 9. QA-012: Cross-grade Learning Bank reinforcement queue, Grade-accurate furigana,
    //    mode toggling during Reinforcement, graduation explainer, and mode-specific Session Complete buttons
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // Seed cross-grade Learning Bank via real user clicks:
    //  - G1 Reading g1-01 (Give Up)
    //  - G5 Reading g5-01 (Give Up)
    //  - G5 Writing g5-01 (Give Up)
    // Then return to Grade 1 Reading Curriculum (switching grades via gated Parent Hub)
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click(); // reading:g1-01
    })()`);
    await selectGradeViaParentHub(browser, 5);
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click(); // reading:g5-01
      document.querySelector('[data-testid="mode-btn-writing"]').click();
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click(); // writing:g5-01
    })()`);
    await selectGradeViaParentHub(browser, 1);
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 9a. Open Learning Bank drawer -> verify 1-line graduation explainer & Practice Reading Bank (2) queues ALL 2 items (G1 prioritized first)
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    const qa012DrawerAudit = await browser.evaluate(`(() => ({
      explainer: document.querySelector('[data-testid="bank-graduation-explainer"]')?.textContent?.trim() || '',
      readingBtnText: document.querySelector('[data-testid="practice-reading-bank-btn"]')?.textContent?.trim() || '',
      writingBtnText: document.querySelector('[data-testid="practice-writing-bank-btn"]')?.textContent?.trim() || '',
    }))()`);
    assert.equal(
      qa012DrawerAudit.explainer,
      '2かい れんぞくで ヒントなしせいかいすると ★★ マスター！ことばを おすと すぐ れんしゅう できるよ！'
    );
    assert.match(qa012DrawerAudit.readingBtnText, /読(?:よ)?みを れんしゅう \(2\)/);
    assert.match(qa012DrawerAudit.writingBtnText, /書(?:か)?きを れんしゅう \(1\)/);

    await browser.evaluate(`document.querySelector('[data-testid="practice-reading-bank-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const qa012ReinfCard1 = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      return {
        source: state.sessionProgress.source,
        totalItems: state.sessionProgress.totalItems,
        itemId: state.card.itemId,
        itemGrade: state.card.itemGrade,
        prefGrade: state.preferences.grade,
        ruleBadge: document.querySelector('[data-testid="furigana-rule-badge"]')?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(qa012ReinfCard1.source, 'reinforcement');
    assert.equal(qa012ReinfCard1.totalItems, 2, 'QA-012: Practice Reading Bank (2) must queue ALL 2 cross-grade items');
    assert.equal(qa012ReinfCard1.itemId, 'g1-01', 'QA-012: Active Grade 1 item must be prioritized first');
    assert.equal(qa012ReinfCard1.prefGrade, 1);
    assert.match(qa012ReinfCard1.ruleBadge, /1年生/);

    // 9b. Complete Card 1 (g1-01) -> advance to Card 2 (g5-01) while preferences.grade === 1:
    //     Verify Grade 5 MEXT furigana applies (rule badge mentions Grade 5, 0 out-of-grade rubies on 授業!)
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'gakkou';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      document.querySelector('[data-testid="next-item-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const qa012ReinfCard2 = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      const outOfGradeRubies = document.querySelectorAll('[data-testid="sentence-display"] ruby[data-out-of-grade="true"]');
      return {
        source: state.sessionProgress.source,
        prefGrade: state.preferences.grade,
        itemId: state.card.itemId,
        itemGrade: state.card.itemGrade,
        effectiveGrade: state.card.sentence.effectiveGrade,
        furiganaRuleLabel: state.card.sentence.furiganaRuleLabel,
        outOfGradeCount: state.card.sentence.stats.outOfGradeCount,
        domOutOfGradeRubies: outOfGradeRubies.length,
        ruleBadge: document.querySelector('[data-testid="furigana-rule-badge"]')?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(qa012ReinfCard2.source, 'reinforcement');
    assert.equal(qa012ReinfCard2.prefGrade, 1);
    assert.equal(qa012ReinfCard2.itemId, 'g5-01');
    assert.equal(qa012ReinfCard2.itemGrade, 5);
    assert.equal(qa012ReinfCard2.effectiveGrade, 5);
    assert.match(qa012ReinfCard2.furiganaRuleLabel, /Grade 5/);
    assert.match(qa012ReinfCard2.ruleBadge, /5年生より上の かんじに ふりがなが つくよ（文部科学省 2020）/);
    assert.equal(qa012ReinfCard2.outOfGradeCount, 0, 'QA-012: Grade 5 item must use Grade 5 furigana rule, not Grade 1');
    assert.equal(qa012ReinfCard2.domOutOfGradeRubies, 0);

    // 9c. Toggling Reading <-> Writing during Reinforcement stays in Reinforcement when target mode has bank items
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="writing-canvas-pane"]');
    const qa012ToggleToWriting = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      return {
        source: state.sessionProgress.source,
        mode: state.preferences.mode,
        totalItems: state.sessionProgress.totalItems,
        itemId: state.card.itemId,
        ruleBadge: document.querySelector('[data-testid="furigana-rule-badge"]')?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(qa012ToggleToWriting.source, 'reinforcement', 'QA-012: Toggling to Writing during Reinforcement must stay in Reinforcement');
    assert.equal(qa012ToggleToWriting.mode, 'writing');
    assert.equal(qa012ToggleToWriting.totalItems, 1);
    assert.equal(qa012ToggleToWriting.itemId, 'g5-01');
    assert.match(qa012ToggleToWriting.ruleBadge, /5年生/);

    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const qa012ToggleBackReading = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      return {
        source: state.sessionProgress.source,
        mode: state.preferences.mode,
        totalItems: state.sessionProgress.totalItems,
      };
    })()`);
    assert.equal(qa012ToggleBackReading.source, 'reinforcement', 'QA-012: Toggling back to Reading during Reinforcement must stay in Reinforcement');
    assert.equal(qa012ToggleBackReading.mode, 'reading');
    assert.equal(qa012ToggleBackReading.totalItems, 2);

    // 9d. Finish 2-item Reading Reinforcement (graduates g1-01 -> readingCount=1; g5-01 -> streak 1/2)
    //     Verify Session Complete summary says "Finished 2 reinforcement reading items." (NOT "for Grade 1")
    //     and displays explicit mode-specific bank review buttons
    await browser.evaluate(`(() => {
      const answerAndNext = (val) => {
        const input = document.querySelector('[data-testid="reading-text-input"]');
        input.value = val;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-testid="reading-submit-btn"]').click();
        document.querySelector('[data-testid="next-item-btn"]').click();
      };
      answerAndNext('gakkou');    // graduates reading:g1-01
      answerAndNext('shitsumon'); // reading:g5-01 cleanStreak=1 -> Session Complete
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    const qa012CompleteBoth = await browser.evaluate(`(() => ({
      summary: document.querySelector('[data-testid="session-complete-summary"]')?.textContent?.trim() || '',
      readingBtn: document.querySelector('[data-testid="review-reading-bank-from-complete"]')?.textContent?.trim() || null,
      writingBtn: document.querySelector('[data-testid="review-writing-bank-from-complete"]')?.textContent?.trim() || null,
      legacyBtn: Boolean(document.querySelector('[data-testid="start-reinforcement-from-complete"]')),
    }))()`);
    assert.equal(qa012CompleteBoth.summary, 'れんしゅうリスト（読よみ）全ぜん2もん かんりょう！');
    assert.equal(qa012CompleteBoth.summary.includes('1年生'), false);
    assert.match(qa012CompleteBoth.readingBtn || '', /読(?:よ)?みの れんしゅう \(1\)/);
    assert.match(qa012CompleteBoth.writingBtn || '', /書(?:か)?きの れんしゅう \(1\)/);
    assert.equal(qa012CompleteBoth.legacyBtn, false);

    // 9e. Graduate last Reading item (g5-01) so Reading Bank = 0 while Writing Bank = 1 on Reading Session Complete:
    //     Verify ONLY Review Writing Bank (1) renders and clicking it launches Writing Reinforcement (never silently restarting Reading curriculum!)
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="review-reading-bank-from-complete"]').click();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'shitsumon';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      document.querySelector('[data-testid="next-item-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    const qa012CompleteEmptyCurrentMode = await browser.evaluate(`(() => ({
      summary: document.querySelector('[data-testid="session-complete-summary"]')?.textContent?.trim() || '',
      hasReadingBtn: Boolean(document.querySelector('[data-testid="review-reading-bank-from-complete"]')),
      writingBtnText: document.querySelector('[data-testid="review-writing-bank-from-complete"]')?.textContent?.trim() || null,
    }))()`);
    assert.equal(qa012CompleteEmptyCurrentMode.summary, 'れんしゅうリスト（読よみ）全ぜん1もん かんりょう！');
    assert.equal(qa012CompleteEmptyCurrentMode.hasReadingBtn, false, 'QA-012: Empty Reading Bank must NOT show Review Reading Bank button');
    assert.match(qa012CompleteEmptyCurrentMode.writingBtnText || '', /書(?:か)?きの れんしゅう \(1\)/);

    await browser.evaluate(`document.querySelector('[data-testid="review-writing-bank-from-complete"]').click()`);
    await browser.waitForSelector('[data-testid="writing-canvas-pane"]');
    const qa012FromCompleteToWriting = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      return {
        source: state.sessionProgress.source,
        mode: state.preferences.mode,
        totalItems: state.sessionProgress.totalItems,
        itemId: state.card.itemId,
      };
    })()`);
    assert.equal(qa012FromCompleteToWriting.source, 'reinforcement');
    assert.equal(qa012FromCompleteToWriting.mode, 'writing');
    assert.equal(qa012FromCompleteToWriting.totalItems, 1);
    assert.equal(qa012FromCompleteToWriting.itemId, 'g5-01');

    // 9f. Switching to Reading now that Reading Bank is empty falls back cleanly to Curriculum
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const qa012EmptyTargetFallback = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      return {
        source: state.sessionProgress.source,
        mode: state.preferences.mode,
        grade: state.preferences.grade,
      };
    })()`);
    assert.equal(qa012EmptyTargetFallback.source, 'curriculum');
    assert.equal(qa012EmptyTargetFallback.mode, 'reading');
    assert.equal(qa012EmptyTargetFallback.grade, 1);

    // 10. QA-015: Mode-specific target headers, morpheme tiles, English Hints, Stroke Order title,
    //     and feedback banners match the active sentence target on g2-04 (春 / 春・夏) and g2-06 (友)
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    // Enter standalone Reading mode so skipping 3 items in Grade 2 lands on g2-04 (春)
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // Switch to Grade 2 Reading via Parent Hub, skip 3 items to land on g2-04 (春), open English Hint
    await selectGradeViaParentHub(browser, 2);
    await browser.evaluate(`(() => {
      for (let i = 0; i < 3; i++) document.querySelector('[data-testid="skip-btn"]').click();
      document.querySelector('[data-testid="hint-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    const qa015G204Read = await browser.evaluate(`(() => ({
      itemId: window.__KANJI_APP__.getState().card.itemId,
      morphemeText: document.querySelector('[data-testid="morpheme-tiles"]')?.textContent?.trim() || '',
      morphemeChipCount: document.querySelectorAll('[data-testid="morpheme-tiles"] .morpheme-chip').length,
      hintTarget: document.querySelector('[data-testid="english-hint-target"]')?.textContent?.trim() || '',
    }))()`);
    assert.equal(qa015G204Read.itemId, 'g2-04');
    assert.equal(qa015G204Read.morphemeChipCount, 1, 'QA-015: g2-04 Reading morpheme tiles must only show 春');
    assert.equal(qa015G204Read.morphemeText.includes('夏'), false);
    assert.equal(qa015G204Read.hintTarget, 'もんだいのことば：春 ＝ spring');

    // Skip 2 items to g2-06 (友), open English Hint, and verify Target word is 友 (NOT 友だち)
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="skip-btn"]').click(); // -> g2-05
      document.querySelector('[data-testid="skip-btn"]').click(); // -> g2-06
      document.querySelector('[data-testid="hint-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    const qa015G206Read = await browser.evaluate(`(() => ({
      itemId: window.__KANJI_APP__.getState().card.itemId,
      hintTarget: document.querySelector('[data-testid="english-hint-target"]')?.textContent?.trim() || '',
    }))()`);
    assert.equal(qa015G206Read.itemId, 'g2-06');
    assert.equal(qa015G206Read.hintTarget, 'もんだいのことば：友 ＝ friend (in 友だち)');

    // Switch to Grade 2 Writing, skip 3 items to g2-04 (春・夏), Give Up -> verify header, hint, stroke title, feedback
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="mode-btn-writing"]').click();
      for (let i = 0; i < 3; i++) document.querySelector('[data-testid="skip-btn"]').click();
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    const qa015G204Write = await browser.evaluate(`(() => ({
      itemId: window.__KANJI_APP__.getState().card.itemId,
      headerText: document.querySelector('[data-testid="writing-target-header"]')?.textContent?.trim() || '',
      hintTarget: document.querySelector('[data-testid="english-hint-target"]')?.textContent?.trim() || '',
      strokeHeading: document.querySelector('[data-testid="stroke-demo-heading"]')?.textContent?.trim() || '',
      feedbackJa: document.querySelector('[data-testid="attempt-feedback"] .feedback-ja')?.textContent?.trim() || '',
      boxCount: document.querySelectorAll('[data-testid="writing-boxes-grid"] .writing-box-wrapper').length,
    }))()`);
    assert.equal(qa015G204Write.itemId, 'g2-04');
    assert.equal(qa015G204Write.headerText, 'かくことば：「はる・なつ」');
    assert.equal(qa015G204Write.hintTarget, 'もんだいのことば：はる・なつ ＝ spring · summer');
    assert.match(qa015G204Write.strokeHeading, /— 春・夏$/);
    assert.match(qa015G204Write.feedbackJa, /「春・夏」/);
    assert.equal(qa015G204Write.feedbackJa.includes('春夏'), false);
    assert.equal(qa015G204Write.boxCount, 2);

    // 11. QA-021: iPad Landscape (1024x768) compact single-row topbar + above-fold Reading Mode,
    //     WCAG AA (>= 4.5:1) Learning Bank badge contrast, Japanese no-split typography on g1-01 & g3-01,
    //     and QA-017 >= 44x44px hit-target verification!
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await sleep(150);

    // Switch explicitly to Design B (Pencil Workbench) — the canonical default — and verify Reading Mode above 768px fold
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-B"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await sleep(150);

    const qa021ReadingIpad = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const topbar = document.querySelector('[data-testid="app-topbar"]');
      const brandGroup = topbar.querySelector('.brand-group');
      const controls = topbar.querySelector('.topbar-controls');
      const brandSub = topbar.querySelector('.brand-sub');
      const readingCard = document.querySelector('[data-testid="reading-card"]');
      const actionBtns = [...readingCard.querySelectorAll('.action-bar .btn')];
      const topbarRect = topbar.getBoundingClientRect();
      const brandRect = brandGroup.getBoundingClientRect();
      const controlsRect = controls.getBoundingClientRect();
      const cardRect = readingCard.getBoundingClientRect();

      const visibleControls = [...document.querySelectorAll('#app button, #app a')]
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            label: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' '),
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
            touchAction: cs.touchAction,
            display: cs.display,
            visibility: cs.visibility,
          };
        })
        .filter((item) => item.display !== 'none' && item.visibility !== 'hidden' && (item.width > 0 || item.height > 0));

      return {
        design: document.body.dataset.design,
        brandSubDisplay: brandSub ? getComputedStyle(brandSub).display : null,
        topbarHeight: Math.round(topbarRect.height * 100) / 100,
        brandRight: Math.round(brandRect.right * 100) / 100,
        controlsLeft: Math.round(controlsRect.left * 100) / 100,
        brandCenterY: Math.round(((brandRect.top + brandRect.bottom) / 2) * 100) / 100,
        controlsCenterY: Math.round(((controlsRect.top + controlsRect.bottom) / 2) * 100) / 100,
        readingCardBottom: Math.round(cardRect.bottom * 100) / 100,
        maxActionBtnBottom: Math.round(Math.max(...actionBtns.map((b) => b.getBoundingClientRect().bottom)) * 100) / 100,
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        visibleControls,
      };
    })()`);
    assert.equal(qa021ReadingIpad.design, 'pencil-workbench');
    assert.equal(qa021ReadingIpad.brandSubDisplay, 'none', 'QA-021: .brand-sub must be hidden at <= 1120px to keep .topbar single-row');
    assert.ok(
      qa021ReadingIpad.topbarHeight <= 58,
      `QA-021: .topbar must stay single-row <= 58px tall at 1024x768 (got ${qa021ReadingIpad.topbarHeight}px)`
    );
    assert.ok(
      qa021ReadingIpad.brandRight <= qa021ReadingIpad.controlsLeft + 1 &&
        Math.abs(qa021ReadingIpad.brandCenterY - qa021ReadingIpad.controlsCenterY) <= 4,
      `QA-021: .topbar brand and controls must stay strictly on ONE horizontal row at 1024x768 (brandRight=${qa021ReadingIpad.brandRight}, controlsLeft=${qa021ReadingIpad.controlsLeft}, brandY=${qa021ReadingIpad.brandCenterY}, controlsY=${qa021ReadingIpad.controlsCenterY})`
    );
    assert.ok(
      qa021ReadingIpad.readingCardBottom <= 768,
      `QA-021: Reading Mode card must fit completely above 768px fold at 1024x768 (bottom=${qa021ReadingIpad.readingCardBottom})`
    );
    assert.ok(
      qa021ReadingIpad.maxActionBtnBottom <= 768,
      `QA-021: Reading Mode action buttons must fit above 768px fold at 1024x768 (bottom=${qa021ReadingIpad.maxActionBtnBottom})`
    );
    assert.equal(qa021ReadingIpad.docOverflow, false, 'QA-021: Reading Mode at 1024x768 must have zero horizontal overflow');
    for (const ctrl of qa021ReadingIpad.visibleControls) {
      assert.ok(
        ctrl.width >= 44 && ctrl.height >= 44,
        `QA-021/QA-017: Reading Mode control ("${ctrl.label}") must remain >= 44x44px at 1024x768 (got ${ctrl.width}x${ctrl.height})`
      );
      assert.equal(ctrl.touchAction, 'manipulation', `QA-021/QA-017: Reading Mode control ("${ctrl.label}") must keep touch-action: manipulation`);
    }

    // 11b. QA-021: Activate English Hint to populate Learning Bank -> verify WCAG AA (>= 4.5:1)
    //      computed contrast ratios on .grade-bank-dot (active & inactive tab), .bank-trigger-btn, and .bank-count-pill!
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    await sleep(100);

    const qa021ContrastAudit = await browser.evaluate(`(() => {
      const parseRgb = (str) => {
        const m = String(str).match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        if (!m) return null;
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const relLum = ([r, g, b]) => {
        const lin = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const contrast = (el) => {
        const cs = getComputedStyle(el);
        const fg = parseRgb(cs.color);
        const bg = parseRgb(cs.backgroundColor);
        const l1 = relLum(fg);
        const l2 = relLum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return {
          fg: cs.color,
          bg: cs.backgroundColor,
          ratio: Math.round(ratio * 100) / 100,
        };
      };

      const bankTrigger = document.querySelector('[data-testid="learning-bank-toggle"]');
      const bankCountPill = document.querySelector('[data-testid="learning-bank-count"]');
      const triggerMetrics = contrast(bankTrigger);
      const pillMetrics = contrast(bankCountPill);

      return {
        triggerMetrics,
        pillMetrics,
      };
    })()`);

    await openParentGradeTabUnlocked(browser);
    await browser.waitForSelector('.grade-bank-dot');
    const qa021GradeDotAudit = await browser.evaluate(`(() => {
      const parseRgb = (str) => {
        const m = String(str).match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        if (!m) return null;
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const relLum = ([r, g, b]) => {
        const lin = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const contrast = (el) => {
        const cs = getComputedStyle(el);
        const fg = parseRgb(cs.color);
        const bg = parseRgb(cs.backgroundColor);
        const l1 = relLum(fg);
        const l2 = relLum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return { fg: cs.color, bg: cs.backgroundColor, ratio: Math.round(ratio * 100) / 100 };
      };

      const dotActiveTab = document.querySelector('[data-testid="grade-tab-1"] .grade-bank-dot');
      const activeDotMetrics = contrast(dotActiveTab);

      // Switch to Grade 2 inside Parent Hub so Grade 1 tab becomes inactive, verifying .grade-bank-dot on inactive white tab too
      document.querySelector('[data-testid="grade-tab-2"]').click();
      const dotInactiveTab = document.querySelector('[data-testid="grade-tab-1"] .grade-bank-dot');
      const inactiveDotMetrics = contrast(dotInactiveTab);
      return { activeDotMetrics, inactiveDotMetrics };
    })()`);
    qa021ContrastAudit.activeDotMetrics = qa021GradeDotAudit.activeDotMetrics;
    qa021ContrastAudit.inactiveDotMetrics = qa021GradeDotAudit.inactiveDotMetrics;
    await closeParentHubIfOpen(browser);
    assert.ok(
      qa021ContrastAudit.activeDotMetrics.ratio >= 4.5,
      `QA-021: .grade-bank-dot on active tab must meet WCAG AA >= 4.5:1 (got ${qa021ContrastAudit.activeDotMetrics.ratio}:1, fg=${qa021ContrastAudit.activeDotMetrics.fg}, bg=${qa021ContrastAudit.activeDotMetrics.bg})`
    );
    assert.ok(
      qa021ContrastAudit.inactiveDotMetrics.ratio >= 4.5,
      `QA-021: .grade-bank-dot on inactive tab must meet WCAG AA >= 4.5:1 (got ${qa021ContrastAudit.inactiveDotMetrics.ratio}:1)`
    );
    assert.ok(
      qa021ContrastAudit.triggerMetrics.ratio >= 4.5,
      `QA-021: .bank-trigger-btn must meet WCAG AA >= 4.5:1 (got ${qa021ContrastAudit.triggerMetrics.ratio}:1, fg=${qa021ContrastAudit.triggerMetrics.fg}, bg=${qa021ContrastAudit.triggerMetrics.bg})`
    );
    assert.ok(
      qa021ContrastAudit.pillMetrics.ratio >= 4.5,
      `QA-021: .bank-count-pill must meet WCAG AA >= 4.5:1 (got ${qa021ContrastAudit.pillMetrics.ratio}:1, fg=${qa021ContrastAudit.pillMetrics.fg}, bg=${qa021ContrastAudit.pillMetrics.bg})`
    );

    // 11c. QA-021: Writing Mode at 1024x768 on g1-01 ([がっこう]まで) and g3-01 (図書館 / 自由 / 研究):
    //      Verify ま/で stays together on ONE line right next to [がっこう], 自由 & 研究 NEVER split across lines,
    //      and Check My Kanji still fits above 768px fold!
    await selectGradeViaParentHub(browser, 1);
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="writing-target-slot"]');
    await sleep(150);

    const qa021G1Typography = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const sentenceEl = document.querySelector('[data-testid="sentence-display"] .sentence-jp');
      const sentenceCs = getComputedStyle(sentenceEl);
      const cluster = document.querySelector('.writing-slot-cluster');
      const slot = cluster?.querySelector('[data-testid="writing-target-slot"]');
      const particleEl = cluster?.querySelector('.writing-slot-particle');
      const textNode = particleEl?.firstChild;

      const rMa = document.createRange();
      rMa.setStart(textNode, 0);
      rMa.setEnd(textNode, 1);
      const rectMa = rMa.getBoundingClientRect();

      const rDe = document.createRange();
      rDe.setStart(textNode, 1);
      rDe.setEnd(textNode, 2);
      const rectDe = rDe.getBoundingClientRect();

      const slotRect = slot.getBoundingClientRect();
      const clusterRect = cluster.getBoundingClientRect();
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();

      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        lineBreak: sentenceCs.lineBreak,
        overflowWrap: sentenceCs.overflowWrap,
        clusterPresent: Boolean(cluster),
        particleText: particleEl?.textContent || '',
        maTop: Math.round(rectMa.top * 100) / 100,
        deTop: Math.round(rectDe.top * 100) / 100,
        maRight: Math.round(rectMa.right * 100) / 100,
        deLeft: Math.round(rectDe.left * 100) / 100,
        slotTop: Math.round(slotRect.top * 100) / 100,
        slotBottom: Math.round(slotRect.bottom * 100) / 100,
        slotRight: Math.round(slotRect.right * 100) / 100,
        maLeft: Math.round(rectMa.left * 100) / 100,
        clusterHeight: Math.round(clusterRect.height * 100) / 100,
        slotHeight: Math.round(slotRect.height * 100) / 100,
        checkBtnBottom: Math.round(checkBtn.bottom * 100) / 100,
      };
    })()`);
    assert.equal(qa021G1Typography.itemId, 'g1-01');
    assert.equal(qa021G1Typography.lineBreak, 'strict', 'QA-021: .sentence-jp must set line-break: strict');
    assert.equal(qa021G1Typography.overflowWrap, 'break-word', 'QA-021: .sentence-jp must set overflow-wrap: break-word');
    assert.equal(qa021G1Typography.clusterPresent, true, 'QA-021: g1-01 must group [がっこう] + まで inside .writing-slot-cluster');
    assert.equal(qa021G1Typography.particleText, 'まで');
    assert.ok(
      Math.abs(qa021G1Typography.maTop - qa021G1Typography.deTop) <= 1 &&
        qa021G1Typography.maRight <= qa021G1Typography.deLeft + 1,
      `QA-021: g1-01 まで must NEVER split across lines (maTop=${qa021G1Typography.maTop}, deTop=${qa021G1Typography.deTop}, maRight=${qa021G1Typography.maRight}, deLeft=${qa021G1Typography.deLeft})`
    );
    assert.ok(
      qa021G1Typography.slotRight <= qa021G1Typography.maLeft + 8 &&
        qa021G1Typography.maTop >= qa021G1Typography.slotTop - 4 &&
        qa021G1Typography.maTop <= qa021G1Typography.slotBottom + 4,
      `QA-021: g1-01 まで must stay on the same line immediately after [がっこう] slot (slot=${qa021G1Typography.slotTop}..${qa021G1Typography.slotBottom}, slotRight=${qa021G1Typography.slotRight}, maLeft=${qa021G1Typography.maLeft}, maTop=${qa021G1Typography.maTop})`
    );
    assert.ok(
      qa021G1Typography.checkBtnBottom <= 768,
      `QA-021/QA-005: Writing Mode g1-01 Check My Kanji must stay above 768px fold (bottom=${qa021G1Typography.checkBtnBottom})`
    );

    // Switch to Grade 3 (g3-01: しずかな[[図書館]]で自由研究の調べものをします。) via Parent Hub
    await selectGradeViaParentHub(browser, 3);
    await browser.waitForSelector('[data-testid="kanji-canvas-2"]');
    await sleep(150);

    const qa021G3Typography = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      const tokens = [...document.querySelectorAll('[data-testid="sentence-display"] .kanji-token')];
      const measureWord = (word) => {
        const el = tokens.find((t) => t.textContent === word);
        if (!el || !el.firstChild) return null;
        const r0 = document.createRange();
        r0.setStart(el.firstChild, 0);
        r0.setEnd(el.firstChild, 1);
        const r1 = document.createRange();
        r1.setStart(el.firstChild, 1);
        r1.setEnd(el.firstChild, 2);
        const rect0 = r0.getBoundingClientRect();
        const rect1 = r1.getBoundingClientRect();
        return {
          whiteSpace: getComputedStyle(el).whiteSpace,
          clientRectCount: el.getClientRects().length,
          c0Top: Math.round(rect0.top * 100) / 100,
          c1Top: Math.round(rect1.top * 100) / 100,
          c0Right: Math.round(rect0.right * 100) / 100,
          c1Left: Math.round(rect1.left * 100) / 100,
        };
      };
      const cluster = document.querySelector('.writing-slot-cluster');
      const particleText = cluster?.querySelector('.writing-slot-particle')?.textContent || '';
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();
      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        clusterPresent: Boolean(cluster),
        particleText,
        jiyuu: measureWord('自由'),
        kenkyuu: measureWord('研究'),
        checkBtnBottom: Math.round(checkBtn.bottom * 100) / 100,
      };
    })()`);
    assert.equal(qa021G3Typography.itemId, 'g3-01');
    assert.equal(qa021G3Typography.clusterPresent, true, 'QA-021: g3-01 must group [としょかん] + で inside .writing-slot-cluster');
    assert.equal(qa021G3Typography.particleText, 'で');
    assert.ok(qa021G3Typography.jiyuu, 'QA-021: g3-01 must render 自由 as .kanji-token');
    assert.equal(qa021G3Typography.jiyuu.whiteSpace, 'nowrap');
    assert.equal(qa021G3Typography.jiyuu.clientRectCount, 1, 'QA-021: 自由 must stay on a single line rect');
    assert.ok(
      Math.abs(qa021G3Typography.jiyuu.c0Top - qa021G3Typography.jiyuu.c1Top) <= 1 &&
        qa021G3Typography.jiyuu.c0Right <= qa021G3Typography.jiyuu.c1Left + 1,
      `QA-021: g3-01 自由 must NOT split across lines (自 top=${qa021G3Typography.jiyuu.c0Top}, 由 top=${qa021G3Typography.jiyuu.c1Top})`
    );
    assert.ok(qa021G3Typography.kenkyuu, 'QA-021: g3-01 must render 研究 as .kanji-token');
    assert.equal(qa021G3Typography.kenkyuu.clientRectCount, 1, 'QA-021: 研究 must stay on a single line rect');
    assert.ok(
      qa021G3Typography.checkBtnBottom <= 768,
      `QA-021/QA-005: Writing Mode g3-01 Check My Kanji must stay above 768px fold (bottom=${qa021G3Typography.checkBtnBottom})`
    );

    // 12. QA-022: Learning Bank Slide-Over Overlay (zero layout shift, Escape + backdrop close,
    //     stroke preservation, >= 44x44px buttons, Practice Writing Bank launch) & Inline Error Banner
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(120);

    // Seed a Writing Learning Bank entry (hint on g3-01) and draw an active stroke in Box 0
    const qa022PreOpen = await browser.evaluate(`(() => {
      window.scrollTo(0, 0);
      document.querySelector('[data-testid="hint-btn"]').click();
      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]');
      const rect = c0.getBoundingClientRect();
      const mk = (type, pt) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.7, button: 0,
        clientX: rect.left + (pt.x / 100) * rect.width,
        clientY: rect.top + (pt.y / 100) * rect.height,
      });
      c0.dispatchEvent(mk('pointerdown', { x: 20, y: 20 }));
      c0.dispatchEvent(mk('pointermove', { x: 80, y: 20 }));
      c0.dispatchEvent(mk('pointerup', { x: 80, y: 20 }));
      return {
        stageTopBefore: document.querySelector('.practice-stage').getBoundingClientRect().top,
        pad0StrokesBefore: window.__KANJI_APP__.getPads()[0].getStrokeCount(),
      };
    })()`);
    assert.equal(qa022PreOpen.pad0StrokesBefore, 1);

    // Open Learning Bank -> verify fixed slide-over overlay + backdrop + ARIA + ZERO shift on .practice-stage + >=44px targets
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-backdrop"]');
    await sleep(120);

    const qa022OpenAudit = await browser.evaluate(`(() => {
      const backdrop = document.querySelector('[data-testid="learning-bank-backdrop"]');
      const drawer = document.querySelector('[data-testid="learning-bank-drawer"]');
      const stageTopAfter = document.querySelector('.practice-stage').getBoundingClientRect().top;
      const backdropRect = backdrop.getBoundingClientRect();
      const drawerRect = drawer.getBoundingClientRect();
      const drawerBtns = [...drawer.querySelectorAll('button')].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          testId: el.dataset?.testid || '',
          label: el.textContent.trim(),
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          touchAction: getComputedStyle(el).touchAction,
        };
      });
      return {
        backdropPosition: getComputedStyle(backdrop).position,
        backdropWidth: Math.round(backdropRect.width),
        backdropHeight: Math.round(backdropRect.height),
        drawerPosition: getComputedStyle(drawer).position,
        drawerRole: drawer.getAttribute('role'),
        drawerAriaModal: drawer.getAttribute('aria-modal'),
        drawerAriaLabel: drawer.getAttribute('aria-label'),
        drawerRight: Math.round(drawerRect.right),
        stageTopAfter,
        drawerBtns,
      };
    })()`);
    assert.equal(qa022OpenAudit.backdropPosition, 'fixed', 'QA-022: learning-bank-backdrop must be position: fixed');
    assert.ok(qa022OpenAudit.backdropWidth >= 1280 && qa022OpenAudit.backdropHeight >= 920);
    assert.equal(qa022OpenAudit.drawerPosition, 'fixed', 'QA-022: learning-bank-drawer must be position: fixed');
    assert.equal(qa022OpenAudit.drawerRole, 'dialog');
    assert.equal(qa022OpenAudit.drawerAriaModal, 'true');
    assert.equal(qa022OpenAudit.drawerAriaLabel, 'れんしゅうリスト');
    assert.ok(
      Math.abs(qa022OpenAudit.stageTopAfter - qa022PreOpen.stageTopBefore) < 1,
      `QA-022: Opening Learning Bank must NOT shift .practice-stage.top by even 1px (before=${qa022PreOpen.stageTopBefore}, after=${qa022OpenAudit.stageTopAfter})`
    );
    assert.ok(qa022OpenAudit.drawerBtns.length >= 3, 'QA-022: Expected Reading Bank, Writing Bank, and Close buttons in drawer');
    for (const btn of qa022OpenAudit.drawerBtns) {
      assert.ok(
        btn.width >= 44 && btn.height >= 44,
        `QA-022/QA-017: Drawer button "${btn.label}" must be >= 44x44px (got ${btn.width}x${btn.height})`
      );
      assert.equal(btn.touchAction, 'manipulation');
    }

    // Press Escape -> closes Learning Bank cleanly AND preserves active writing strokes!
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await sleep(120);

    const qa022AfterEscape = await browser.evaluate(`(() => ({
      hasBackdrop: Boolean(document.querySelector('[data-testid="learning-bank-backdrop"]')),
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      pad0Strokes: window.__KANJI_APP__.getPads()[0]?.getStrokeCount(),
      stageTop: document.querySelector('.practice-stage').getBoundingClientRect().top,
    }))()`);
    assert.equal(qa022AfterEscape.hasBackdrop, false, 'QA-022: Pressing Escape must close learning-bank-backdrop');
    assert.equal(qa022AfterEscape.hasDrawer, false, 'QA-022: Pressing Escape must close learning-bank-drawer');
    assert.equal(qa022AfterEscape.pad0Strokes, 1, 'QA-022: Pressing Escape to close drawer must preserve active writing strokes');
    assert.ok(Math.abs(qa022AfterEscape.stageTop - qa022PreOpen.stageTopBefore) < 1);

    // Re-open and click backdrop -> closes Learning Bank cleanly AND preserves active writing strokes!
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-backdrop"]');
    await sleep(80);
    // Click inside drawer first (must NOT close)
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-drawer"] h2').click()`);
    await sleep(60);
    const stillOpenAfterInsideClick = await browser.evaluate(
      `Boolean(document.querySelector('[data-testid="learning-bank-drawer"]'))`
    );
    assert.equal(stillOpenAfterInsideClick, true, 'QA-022: Clicking inside the drawer sheet must NOT close it');

    // Click backdrop via real mouse click on left dimmed area (x=100, y=300)
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 300, button: 'left', clickCount: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 100, y: 300, button: 'left', clickCount: 1 });
    await sleep(120);

    const qa022AfterBackdropClick = await browser.evaluate(`(() => ({
      hasBackdrop: Boolean(document.querySelector('[data-testid="learning-bank-backdrop"]')),
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      pad0Strokes: window.__KANJI_APP__.getPads()[0]?.getStrokeCount(),
    }))()`);
    assert.equal(qa022AfterBackdropClick.hasBackdrop, false, 'QA-022: Clicking backdrop must close Learning Bank');
    assert.equal(qa022AfterBackdropClick.hasDrawer, false);
    assert.equal(qa022AfterBackdropClick.pad0Strokes, 1, 'QA-022: Clicking backdrop must preserve active writing strokes');

    // Re-open and click Practice Writing Bank -> launches Writing Reinforcement smoothly!
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="practice-writing-bank-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="practice-writing-bank-btn"]').click()`);
    await browser.waitForSelector('[data-testid="session-source-badge"]');
    await sleep(120);

    const qa022ReinfLaunch = await browser.evaluate(`(() => ({
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      source: window.__KANJI_APP__.getState().sessionProgress.source,
      mode: window.__KANJI_APP__.getState().preferences.mode,
      badge: document.querySelector('[data-testid="session-source-badge"]')?.textContent?.trim() || '',
    }))()`);
    assert.equal(qa022ReinfLaunch.hasDrawer, false);
    assert.equal(qa022ReinfLaunch.source, 'reinforcement');
    assert.equal(qa022ReinfLaunch.mode, 'writing');
    assert.match(qa022ReinfLaunch.badge, /れんしゅうリスト/);

    // 12b. QA-022: Failed command dispatch surfaces dismissible inline error banner at top of #app
    //      (no uncaught errors, clears on Close click AND clears automatically on next successful command)
    const qa022ErrorBannerAudit = await browser.evaluate(`(() => {
      const ok = window.__KANJI_APP__.dispatchCommand('select_grade', { grade: 7 });
      const banner = document.querySelector('[data-testid="inline-error-banner"]');
      const closeBtn = document.querySelector('[data-testid="dismiss-inline-error-btn"]');
      const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;
      const appFirstChildIsBanner = document.getElementById('app')?.firstElementChild === banner;
      return {
        returnedOk: ok,
        bannerPresent: Boolean(banner),
        bannerRole: banner?.getAttribute('role'),
        bannerText: document.querySelector('[data-testid="inline-error-text"]')?.textContent?.trim() || '',
        appFirstChildIsBanner,
        closeWidth: closeRect ? Math.round(closeRect.width * 100) / 100 : 0,
        closeHeight: closeRect ? Math.round(closeRect.height * 100) / 100 : 0,
      };
    })()`);
    assert.equal(qa022ErrorBannerAudit.returnedOk, false);
    assert.equal(qa022ErrorBannerAudit.bannerPresent, true, 'QA-022: Failed command dispatch must render inline-error-banner');
    assert.equal(qa022ErrorBannerAudit.bannerRole, 'alert');
    assert.match(qa022ErrorBannerAudit.bannerText, /学年は 1〜6 の整数/);
    assert.equal(qa022ErrorBannerAudit.appFirstChildIsBanner, true, 'QA-022: inline-error-banner must render at top of #app');
    assert.ok(qa022ErrorBannerAudit.closeWidth >= 44 && qa022ErrorBannerAudit.closeHeight >= 44);

    // Dismiss via Close button
    await browser.evaluate(`document.querySelector('[data-testid="dismiss-inline-error-btn"]').click()`);
    await sleep(60);
    const bannerAfterClose = await browser.evaluate(
      `Boolean(document.querySelector('[data-testid="inline-error-banner"]'))`
    );
    assert.equal(bannerAfterClose, false, 'QA-022: Clicking Close must dismiss inline-error-banner');

    // Trigger another failed command, then run a successful command -> clears automatically!
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('unknown_qa022_command')`);
    await browser.waitForSelector('[data-testid="inline-error-banner"]');
    await selectGradeViaParentHub(browser, 1);
    await sleep(100);
    const bannerAfterSuccess = await browser.evaluate(
      `Boolean(document.querySelector('[data-testid="inline-error-banner"]'))`
    );
    assert.equal(bannerAfterSuccess, false, 'QA-022: Next successful command must clear inline-error-banner automatically');

    // 13. QA-030: Clicking the already-active Grade tab or already-active Mode button mid-session
    //     must be a safe no-op that preserves card index, session counters, reading draft, and drawn strokes,
    //     while still allowing exit from Reinforcement or restart from a finished session!
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 13a. Reading Mode on Card 2: advance cleanly from Card 1 -> Card 2, type draft, then click active Reading & 小1 buttons
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'gakkou';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      document.querySelector('[data-testid="next-item-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    const qa030ReadingAudit = await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'せん';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      const before = window.__KANJI_APP__.getState();
      const snapshot = (s) => ({
        grade: s.preferences.grade,
        mode: s.preferences.mode,
        source: s.sessionProgress.source,
        currentIndex: s.sessionProgress.currentIndex,
        cleanCorrectCount: s.sessionProgress.cleanCorrectCount,
        itemId: s.card.itemId,
        draft: document.querySelector('[data-testid="reading-text-input"]')?.value || '',
      });

      const snapBefore = snapshot(before);

      document.querySelector('[data-testid="mode-btn-reading"]').click();
      const snapAfterActiveModeClick = snapshot(window.__KANJI_APP__.getState());

      return { snapBefore, snapAfterActiveModeClick };
    })()`);
    await openParentGradeTabUnlocked(browser);
    qa030ReadingAudit.snapAfterActiveGradeClick = await browser.evaluate(`(() => {
      document.querySelector('[data-testid="grade-tab-1"]').click();
      const s = window.__KANJI_APP__.getState();
      return {
        grade: s.preferences.grade,
        mode: s.preferences.mode,
        source: s.sessionProgress.source,
        currentIndex: s.sessionProgress.currentIndex,
        cleanCorrectCount: s.sessionProgress.cleanCorrectCount,
        itemId: s.card.itemId,
        draft: document.querySelector('[data-testid="reading-text-input"]')?.value || '',
      };
    })()`);
    await closeParentHubIfOpen(browser);
    assert.equal(qa030ReadingAudit.snapBefore.currentIndex, 1, 'QA-030: Expected to be on Reading Card 2 (index 1)');
    assert.equal(qa030ReadingAudit.snapBefore.itemId, 'g1-02');
    assert.equal(qa030ReadingAudit.snapBefore.cleanCorrectCount, 1);
    assert.equal(qa030ReadingAudit.snapBefore.draft, 'せん');
    assert.deepEqual(
      qa030ReadingAudit.snapAfterActiveModeClick,
      qa030ReadingAudit.snapBefore,
      'QA-030: Clicking already-active Reading mode button on Card 2 must be a no-op without resetting to Card 1'
    );
    assert.deepEqual(
      qa030ReadingAudit.snapAfterActiveGradeClick,
      qa030ReadingAudit.snapBefore,
      'QA-030: Clicking already-active 小1 grade tab on Card 2 must be a no-op without resetting to Card 1'
    );

    // 13b. Writing Mode mid-session: advance to Card 2 (skipCount=1), draw strokes in Box 1 (kanji-canvas-0),
    //      then click already-active Writing button AND already-active 小1 grade tab -> all state & strokes stay 100% intact!
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    await browser.evaluate(`document.querySelector('[data-testid="skip-btn"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    await sleep(100);

    const qa030WritingAudit = await browser.evaluate(`(() => {
      const drawStroke = (canvas, pts) => {
        const rect = canvas.getBoundingClientRect();
        const mk = (type, pt) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
        canvas.dispatchEvent(mk('pointerdown', pts[0]));
        for (let i = 1; i < pts.length; i++) canvas.dispatchEvent(mk('pointermove', pts[i]));
        canvas.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
      };

      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]');
      drawStroke(c0, [{ x: 20, y: 25 }, { x: 80, y: 25 }]);
      drawStroke(c0, [{ x: 50, y: 20 }, { x: 50, y: 80 }]);

      const snapshot = () => {
        const s = window.__KANJI_APP__.getState();
        const pad0 = window.__KANJI_APP__.getPads()[0];
        return {
          grade: s.preferences.grade,
          mode: s.preferences.mode,
          source: s.sessionProgress.source,
          currentIndex: s.sessionProgress.currentIndex,
          skipCount: s.sessionProgress.skipCount,
          itemId: s.card.itemId,
          pad0StrokeCount: pad0 ? pad0.getStrokeCount() : -1,
        };
      };

      const snapBefore = snapshot();
      const pad0RefBefore = window.__KANJI_APP__.getPads()[0];

      document.querySelector('[data-testid="mode-btn-writing"]').click();
      const snapAfterActiveModeClick = snapshot();
      const samePadAfterModeClick = window.__KANJI_APP__.getPads()[0] === pad0RefBefore;

      return {
        snapBefore,
        snapAfterActiveModeClick,
        samePadAfterModeClick,
      };
    })()`);
    await openParentGradeTabUnlocked(browser);
    const qa030GradeClick = await browser.evaluate(`(() => {
      const pad0RefBefore = window.__KANJI_APP__.getPads()[0];
      document.querySelector('[data-testid="grade-tab-1"]').click();
      const s = window.__KANJI_APP__.getState();
      const pad0 = window.__KANJI_APP__.getPads()[0];
      return {
        snapAfterActiveGradeClick: {
          grade: s.preferences.grade,
          mode: s.preferences.mode,
          source: s.sessionProgress.source,
          currentIndex: s.sessionProgress.currentIndex,
          skipCount: s.sessionProgress.skipCount,
          itemId: s.card.itemId,
          pad0StrokeCount: pad0 ? pad0.getStrokeCount() : -1,
        },
        samePadAfterGradeClick: pad0 === pad0RefBefore,
      };
    })()`);
    qa030WritingAudit.snapAfterActiveGradeClick = qa030GradeClick.snapAfterActiveGradeClick;
    qa030WritingAudit.samePadAfterGradeClick = qa030GradeClick.samePadAfterGradeClick;
    await closeParentHubIfOpen(browser);
    assert.equal(qa030WritingAudit.snapBefore.grade, 1);
    assert.equal(qa030WritingAudit.snapBefore.mode, 'writing');
    assert.equal(qa030WritingAudit.snapBefore.currentIndex, 1);
    assert.equal(qa030WritingAudit.snapBefore.skipCount, 1);
    assert.equal(qa030WritingAudit.snapBefore.itemId, 'g1-02');
    assert.equal(qa030WritingAudit.snapBefore.pad0StrokeCount, 2);
    assert.deepEqual(
      qa030WritingAudit.snapAfterActiveModeClick,
      qa030WritingAudit.snapBefore,
      'QA-030: Clicking already-active Writing mode button must preserve card index, session counters, and pad0 strokes'
    );
    assert.equal(qa030WritingAudit.samePadAfterModeClick, true, 'QA-030: Active Writing mode click must not re-mount canvas pad');
    assert.deepEqual(
      qa030WritingAudit.snapAfterActiveGradeClick,
      qa030WritingAudit.snapBefore,
      'QA-030: Clicking already-active 小1 grade tab in Writing Mode must preserve card index, session counters, and pad0 strokes'
    );
    assert.equal(qa030WritingAudit.samePadAfterGradeClick, true, 'QA-030: Active grade tab click must not re-mount canvas pad');

    // 13c. Allowed actions still work: exiting Reinforcement via active 小1 tab AND restarting a finished session
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="learning-bank-toggle"]').click();
      document.querySelector('[data-testid="practice-writing-bank-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    const qa030ReinfSourceBefore = await browser.evaluate(
      `window.__KANJI_APP__.getState().sessionProgress.source`
    );
    await selectGradeViaParentHub(browser, 1);
    const qa030ReinfExit = await browser.evaluate(`(() => {
      const after = window.__KANJI_APP__.getState().sessionProgress;
      return {
        sourceBefore: ${JSON.stringify(qa030ReinfSourceBefore)},
        sourceAfter: after.source,
        indexAfter: after.currentIndex,
      };
    })()`);
    assert.equal(qa030ReinfExit.sourceBefore, 'reinforcement');
    assert.equal(qa030ReinfExit.sourceAfter, 'curriculum', 'QA-030: Clicking active grade tab during Reinforcement must still exit to curriculum');
    assert.equal(qa030ReinfExit.indexAfter, 0);

    // Finish the 1-item Writing Reinforcement session, then verify clicking active Writing mode button restarts it
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="learning-bank-toggle"]').click();
      document.querySelector('[data-testid="practice-writing-bank-btn"]').click();
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      document.querySelector('[data-testid="next-item-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    const qa030RestartFromFinished = await browser.evaluate(`(() => {
      const finishedBefore = window.__KANJI_APP__.getState().sessionProgress.finished;
      document.querySelector('[data-testid="mode-btn-writing"]').click();
      const afterModeClick = window.__KANJI_APP__.getState().sessionProgress;
      // Finish again, then restart Curriculum via active 小1 grade tab inside Parent Hub
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      document.querySelector('[data-testid="next-item-btn"]').click();
      const finishedBeforeGradeClick = window.__KANJI_APP__.getState().sessionProgress.finished;
      return {
        finishedBefore,
        finishedAfterModeClick: afterModeClick.finished,
        sourceAfterModeClick: afterModeClick.source,
        finishedBeforeGradeClick,
      };
    })()`);
    await selectGradeViaParentHub(browser, 1);
    const qa030AfterGradeRestart = await browser.evaluate(`(() => {
      const afterGradeClick = window.__KANJI_APP__.getState().sessionProgress;
      return {
        finishedAfterGradeClick: afterGradeClick.finished,
        sourceAfterGradeClick: afterGradeClick.source,
      };
    })()`);
    qa030RestartFromFinished.finishedAfterGradeClick = qa030AfterGradeRestart.finishedAfterGradeClick;
    qa030RestartFromFinished.sourceAfterGradeClick = qa030AfterGradeRestart.sourceAfterGradeClick;
    assert.equal(qa030RestartFromFinished.finishedBefore, true);
    assert.equal(qa030RestartFromFinished.finishedAfterModeClick, false, 'QA-030: Clicking active mode button on finished session must restart');
    assert.equal(qa030RestartFromFinished.sourceAfterModeClick, 'reinforcement');
    assert.equal(qa030RestartFromFinished.finishedBeforeGradeClick, true);
    assert.equal(qa030RestartFromFinished.finishedAfterGradeClick, false, 'QA-030: Clicking active grade tab on finished session must restart curriculum');
    assert.equal(qa030RestartFromFinished.sourceAfterGradeClick, 'curriculum');

    // 14. QA-031: Verify 3-card (図書館, Grade 3 Writing Mode, Design B) stroke-demo-cards fit side-by-side
    //     on 1024x768 with paired 2x2 controls ([◀][▶] row 1, [↻ Replay][1× Speed / 0.5× Slow] row 2),
    //     all 4 buttons >= 44x44px, and zero horizontal overflow on every .stroke-demo-card!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="design-switch-B"]').click();
      document.querySelector('[data-testid="mode-btn-writing"]').click();
    })()`);
    await selectGradeViaParentHub(browser, 3);
    await browser.waitForSelector('[data-testid="kanji-canvas-2"]');
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await browser.waitForSelector('[data-testid="stroke-animator-館"]');
    await sleep(180);

    const qa031ThreeCardAudit = await browser.evaluate(`(() => {
      const inspectCards = () => {
        const section = document.querySelector('[data-testid="stroke-order-demo"]');
        const sectionRect = section.getBoundingClientRect();
        const pane = document.querySelector('[data-testid="writing-canvas-pane"]');
        const tabs = [...section.querySelectorAll('[data-action="select-stroke-char"]')];
        const cards = tabs.map((tab, idx) => {
          tab.click();
          const card = section.querySelectorAll('.stroke-demo-card')[idx];
          const r = card.getBoundingClientRect();
          const slotRect = card.parentElement.getBoundingClientRect();
          const btnInfo = (action) => {
            const el = card.querySelector('[data-action="' + action + '"]');
            const br = el.getBoundingClientRect();
            return {
              action,
              text: el.textContent.trim(),
              top: Math.round(br.top * 100) / 100,
              bottom: Math.round(br.bottom * 100) / 100,
              left: Math.round(br.left * 100) / 100,
              right: Math.round(br.right * 100) / 100,
              width: Math.round(br.width * 100) / 100,
              height: Math.round(br.height * 100) / 100,
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
            };
          };
          return {
            testId: card.dataset.testid,
            slotTop: Math.round(slotRect.top * 100) / 100,
            top: Math.round(r.top * 100) / 100,
            left: Math.round(r.left * 100) / 100,
            right: Math.round(r.right * 100) / 100,
            width: Math.round(r.width * 100) / 100,
            scrollWidth: card.scrollWidth,
            clientWidth: card.clientWidth,
            prev: btnInfo('prev'),
            next: btnInfo('next'),
            replay: btnInfo('replay'),
            speed: btnInfo('speed'),
          };
        });
        return {
          vocab: window.__KANJI_APP__.getState().card.vocab,
          sectionRight: Math.round(sectionRect.right * 100) / 100,
          docScrollWidth: document.documentElement.scrollWidth,
          docClientWidth: document.documentElement.clientWidth,
          paneScrollWidth: pane.scrollWidth,
          paneClientWidth: pane.clientWidth,
          cards,
        };
      };

      const defaultSpeed = inspectCards();
      // Toggle all 3 speed buttons to '0.5× Slow' and re-verify zero overflow & row alignment
      for (const btn of document.querySelectorAll('[data-testid="stroke-order-demo"] [data-action="speed"]')) {
        btn.click();
      }
      const slowSpeed = inspectCards();
      return { defaultSpeed, slowSpeed };
    })()`);

    for (const [phase, snap] of Object.entries(qa031ThreeCardAudit)) {
      assert.equal(snap.vocab, '図書館');
      assert.equal(snap.cards.length, 3, `QA-031 (${phase}): Expected 3 stroke-demo-cards for 図書館`);
      assert.ok(
        snap.cards.every((c) => c.right <= snap.sectionRight + 1),
        `QA-031 (${phase}): Every focused stroke-demo-card must stay inside .stroke-demo-section`
      );
      assert.ok(
        snap.docScrollWidth <= snap.docClientWidth,
        `QA-031 (${phase}): Zero document horizontal overflow at 1024x768 (${snap.docScrollWidth} > ${snap.docClientWidth})`
      );
      assert.ok(
        snap.paneScrollWidth <= snap.paneClientWidth,
        `QA-031 (${phase}): Zero canvas-pane horizontal overflow at 1024x768 (${snap.paneScrollWidth} > ${snap.paneClientWidth})`
      );

      for (const c of snap.cards) {
        assert.ok(
          Math.abs(c.prev.top - c.next.top) <= 0.5,
          `QA-031 (${phase}): ${c.testId} prevBtn.top (${c.prev.top}) must equal nextBtn.top (${c.next.top})`
        );
        assert.ok(
          c.prev.right < c.next.left,
          `QA-031 (${phase}): ${c.testId} prevBtn.right (${c.prev.right}) must be strictly left of nextBtn.left (${c.next.left})`
        );
        assert.ok(
          Math.abs(c.replay.top - c.speed.top) <= 0.5,
          `QA-031 (${phase}): ${c.testId} replayBtn.top (${c.replay.top}) must equal speedBtn.top (${c.speed.top})`
        );
        assert.ok(
          c.replay.right < c.speed.left,
          `QA-031 (${phase}): ${c.testId} replayBtn.right (${c.replay.right}) must be strictly left of speedBtn.left (${c.speed.left})`
        );
        assert.ok(
          c.prev.bottom < c.replay.top,
          `QA-031 (${phase}): ${c.testId} Row 1 [◀][▶] must sit above Row 2 [↻ Replay][Speed]`
        );
        for (const b of [c.prev, c.next, c.replay, c.speed]) {
          assert.ok(
            b.width >= 44 && b.height >= 44,
            `QA-031/QA-017 (${phase}): ${c.testId} ${b.action} ("${b.text}") must be >= 44x44px (got ${b.width}x${b.height})`
          );
          assert.ok(
            b.scrollWidth <= b.clientWidth,
            `QA-031 (${phase}): ${c.testId} ${b.action} ("${b.text}") must have zero text overflow (${b.scrollWidth} > ${b.clientWidth})`
          );
          assert.ok(
            b.right <= c.right + 0.5,
            `QA-031 (${phase}): ${c.testId} ${b.action} must fit inside .stroke-demo-card (${b.right} > ${c.right})`
          );
        }
        assert.ok(
          c.scrollWidth <= c.clientWidth,
          `QA-031 (${phase}): ${c.testId} must have zero horizontal overflow (${c.scrollWidth} > ${c.clientWidth})`
        );
      }
    }

    // 15. QA-032: Verify Learning Bank slide-over drawer uses a single-column stack at 1024x768 so
    //     3-kanji / 5-kana entries like 図書館 (としょかん) never break mid-word and Reading · G3 /
    //     Writing · G3 badges stay strictly on a single line with zero horizontal overflow.
    //     (writing:g3-01 is already in the Learning Bank from QA-031; also add reading:g3-01.)
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="hint-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="bank-entry-reading:g3-01"]');
    await browser.waitForSelector('[data-testid="bank-entry-writing:g3-01"]');
    await sleep(140);

    const qa032BankAudit = await browser.evaluate(`(() => {
      const drawer = document.querySelector('[data-testid="learning-bank-drawer"]');
      const list = drawer.querySelector('.bank-list');
      const listCols = getComputedStyle(list).gridTemplateColumns.trim().split(/\\s+/).length;
      const measureTextRects = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      };
      const inspectEntry = (key) => {
        const card = drawer.querySelector('[data-testid="bank-entry-' + key + '"]');
        const cardRect = card.getBoundingClientRect();
        const readingEl = card.querySelector('.bank-item-reading');
        const readingRect = readingEl.getBoundingClientRect();
        const modeTag = card.querySelector('.bank-item-top .bank-tag');
        const modeTagRect = modeTag.getBoundingClientRect();
        const allTags = [...card.querySelectorAll('.bank-tag')].map((tag) => {
          const r = tag.getBoundingClientRect();
          return {
            text: tag.textContent.trim(),
            clientRects: tag.getClientRects().length,
            textRects: measureTextRects(tag),
            height: Math.round(r.height * 100) / 100,
            right: Math.round(r.right * 100) / 100,
            scrollWidth: tag.scrollWidth,
            clientWidth: tag.clientWidth,
          };
        });
        return {
          key,
          cardWidth: Math.round(cardRect.width * 100) / 100,
          cardTop: Math.round(cardRect.top * 100) / 100,
          cardRight: Math.round(cardRect.right * 100) / 100,
          cardScrollWidth: card.scrollWidth,
          cardClientWidth: card.clientWidth,
          readingText: readingEl.textContent.trim(),
          readingClientRects: readingEl.getClientRects().length,
          readingTextRects: measureTextRects(readingEl),
          readingHeight: Math.round(readingRect.height * 100) / 100,
          readingScrollWidth: readingEl.scrollWidth,
          readingClientWidth: readingEl.clientWidth,
          modeTagText: modeTag.textContent.trim(),
          modeTagClientRects: modeTag.getClientRects().length,
          modeTagTextRects: measureTextRects(modeTag),
          modeTagHeight: Math.round(modeTagRect.height * 100) / 100,
          modeTagRight: Math.round(modeTagRect.right * 100) / 100,
          modeTagScrollWidth: modeTag.scrollWidth,
          modeTagClientWidth: modeTag.clientWidth,
          allTags,
        };
      };
      return {
        listCols,
        drawerScrollWidth: drawer.scrollWidth,
        drawerClientWidth: drawer.clientWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        readingEntry: inspectEntry('reading:g3-01'),
        writingEntry: inspectEntry('writing:g3-01'),
      };
    })()`);

    assert.equal(qa032BankAudit.listCols, 1, `QA-032: .bank-list must be a single-column stack (got ${qa032BankAudit.listCols} columns)`);
    assert.ok(
      qa032BankAudit.drawerScrollWidth <= qa032BankAudit.drawerClientWidth,
      `QA-032: Learning Bank drawer must have zero horizontal overflow (${qa032BankAudit.drawerScrollWidth} > ${qa032BankAudit.drawerClientWidth})`
    );
    assert.ok(
      qa032BankAudit.docScrollWidth <= qa032BankAudit.docClientWidth,
      `QA-032: Document must have zero horizontal overflow (${qa032BankAudit.docScrollWidth} > ${qa032BankAudit.docClientWidth})`
    );
    assert.notEqual(
      qa032BankAudit.readingEntry.cardTop,
      qa032BankAudit.writingEntry.cardTop,
      'QA-032: Single-column .bank-list entries must stack vertically on distinct rows'
    );

    for (const [expectedModeTag, entry] of [
      ['読み・小3', qa032BankAudit.readingEntry],
      ['書き・小3', qa032BankAudit.writingEntry],
    ]) {
      assert.ok(
        entry.cardWidth >= 420,
        `QA-032 (${entry.key}): Single-column card must have generous width inside 520px drawer (got ${entry.cardWidth}px)`
      );
      assert.ok(
        entry.cardScrollWidth <= entry.cardClientWidth,
        `QA-032 (${entry.key}): Card must have zero horizontal overflow (${entry.cardScrollWidth} > ${entry.cardClientWidth})`
      );
      assert.equal(entry.readingText, '(としょかん)');
      assert.equal(
        entry.readingClientRects,
        1,
        `QA-032 (${entry.key}): .bank-item-reading must have strictly 1 client rect (got ${entry.readingClientRects})`
      );
      assert.equal(
        entry.readingTextRects,
        1,
        `QA-032 (${entry.key}): .bank-item-reading text "(としょかん)" must not split mid-word (got ${entry.readingTextRects} text rects)`
      );
      assert.ok(
        entry.readingScrollWidth <= entry.readingClientWidth,
        `QA-032 (${entry.key}): .bank-item-reading must have zero horizontal overflow`
      );
      assert.equal(entry.modeTagText, expectedModeTag);
      assert.equal(
        entry.modeTagClientRects,
        1,
        `QA-032 (${entry.key}): "${expectedModeTag}" .bank-tag must have strictly 1 client rect (got ${entry.modeTagClientRects})`
      );
      assert.equal(
        entry.modeTagTextRects,
        1,
        `QA-032 (${entry.key}): "${expectedModeTag}" .bank-tag text must sit on 1 line (got ${entry.modeTagTextRects} text rects)`
      );
      assert.ok(
        entry.modeTagHeight <= 26,
        `QA-032 (${entry.key}): "${expectedModeTag}" .bank-tag height must be <= 26px (got ${entry.modeTagHeight}px)`
      );
      assert.ok(
        entry.modeTagRight <= entry.cardRight + 0.5,
        `QA-032 (${entry.key}): "${expectedModeTag}" .bank-tag must fit inside card (${entry.modeTagRight} > ${entry.cardRight})`
      );
      for (const tag of entry.allTags) {
        assert.equal(
          tag.clientRects,
          1,
          `QA-032 (${entry.key}): Tag "${tag.text}" must have strictly 1 client rect (got ${tag.clientRects})`
        );
        assert.equal(
          tag.textRects,
          1,
          `QA-032 (${entry.key}): Tag "${tag.text}" text must sit on a single line (got ${tag.textRects} text rects)`
        );
        assert.ok(
          tag.height <= 26,
          `QA-032 (${entry.key}): Tag "${tag.text}" height must be <= 26px (got ${tag.height}px)`
        );
        assert.ok(
          tag.scrollWidth <= tag.clientWidth,
          `QA-032 (${entry.key}): Tag "${tag.text}" must have zero horizontal overflow`
        );
      }
    }

    // Close drawer cleanly via Escape
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await sleep(80);

    // 16. QA-033: Hide landscape-only Left/Right-Hand pane swap button ([data-testid="swap-hand-btn"])
    //     on stacked portrait/mobile viewports (@media (max-width: 820px)), while keeping it visible
    //     and >= 44x44px on Landscape (1024x768).
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="design-switch-B"]').click();
      document.querySelector('[data-testid="mode-btn-writing"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="swap-hand-btn"]');
    await sleep(120);

    const measureSwapHandBtn = async () =>
      browser.evaluate(`(() => {
        const btn = document.querySelector('[data-testid="swap-hand-btn"]');
        const pencilBtn = document.querySelector('[data-testid="pencil-only-toggle"]');
        const btnRect = btn ? btn.getBoundingClientRect() : null;
        const pencilRect = pencilBtn ? pencilBtn.getBoundingClientRect() : null;
        return {
          exists: Boolean(btn),
          display: btn ? getComputedStyle(btn).display : null,
          width: btnRect ? Math.round(btnRect.width * 100) / 100 : 0,
          height: btnRect ? Math.round(btnRect.height * 100) / 100 : 0,
          pencilDisplay: pencilBtn ? getComputedStyle(pencilBtn).display : null,
          pencilWidth: pencilRect ? Math.round(pencilRect.width * 100) / 100 : 0,
          pencilHeight: pencilRect ? Math.round(pencilRect.height * 100) / 100 : 0,
        };
      })()`);

    const qa033Landscape = await measureSwapHandBtn();
    assert.equal(qa033Landscape.exists, true, 'QA-033: swap-hand-btn must exist in Design B Writing Mode');
    assert.notEqual(
      qa033Landscape.display,
      'none',
      `QA-033: swap-hand-btn must be visible at 1024x768 iPad Landscape (display=${qa033Landscape.display})`
    );
    assert.ok(
      qa033Landscape.width >= 44 && qa033Landscape.height >= 44,
      `QA-033: swap-hand-btn must be >= 44x44px at 1024x768 iPad Landscape (got ${qa033Landscape.width}x${qa033Landscape.height})`
    );

    // Resize to 768x1024 iPad Portrait -> swap-hand-btn must hide cleanly
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 768,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(120);

    const qa033Portrait = await measureSwapHandBtn();
    assert.equal(qa033Portrait.exists, true);
    assert.equal(
      qa033Portrait.display,
      'none',
      `QA-033: swap-hand-btn must have display: none at 768x1024 iPad Portrait (got ${qa033Portrait.display})`
    );
    assert.equal(
      qa033Portrait.width,
      0,
      `QA-033: swap-hand-btn must have width === 0 at 768x1024 iPad Portrait (got ${qa033Portrait.width})`
    );
    assert.equal(qa033Portrait.height, 0);
    assert.notEqual(qa033Portrait.pencilDisplay, 'none', 'QA-033: pencil-only-toggle must stay visible on iPad Portrait');
    assert.ok(qa033Portrait.pencilWidth >= 44 && qa033Portrait.pencilHeight >= 44);

    // Resize to 390x844 Mobile -> swap-hand-btn must remain hidden cleanly
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(120);

    const qa033Mobile = await measureSwapHandBtn();
    assert.equal(qa033Mobile.exists, true);
    assert.equal(
      qa033Mobile.display,
      'none',
      `QA-033: swap-hand-btn must have display: none at 390x844 Mobile (got ${qa033Mobile.display})`
    );
    assert.equal(
      qa033Mobile.width,
      0,
      `QA-033: swap-hand-btn must have width === 0 at 390x844 Mobile (got ${qa033Mobile.width})`
    );
    assert.equal(qa033Mobile.height, 0);
    assert.notEqual(qa033Mobile.pencilDisplay, 'none', 'QA-033: pencil-only-toggle must stay visible on Mobile');
    assert.ok(qa033Mobile.pencilWidth >= 44 && qa033Mobile.pencilHeight >= 44);

    // Restore 1024x768 iPad Landscape -> swap-hand-btn reappears cleanly >= 44x44px
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(120);

    const qa033RestoredLandscape = await measureSwapHandBtn();
    assert.notEqual(qa033RestoredLandscape.display, 'none', 'QA-033: swap-hand-btn must reappear at 1024x768 Landscape');
    assert.ok(
      qa033RestoredLandscape.width >= 44 && qa033RestoredLandscape.height >= 44,
      `QA-033: restored swap-hand-btn must be >= 44x44px at 1024x768 Landscape (got ${qa033RestoredLandscape.width}x${qa033RestoredLandscape.height})`
    );

    // 17. QA-034: /prototypes Design Studio at 1024x768 — Apple HIG >= 44x44px + touch-action: manipulation
    //     on ALL visible button/a/select/label.radio-card controls inside #studio-root, single-line .score-pill
    //     (no 2-line wrap), and WCAG AA (>= 4.5:1) contrast on .status-chip.eliminated, .status-chip.finalist,
    //     .score-pill, and .finalist-badge!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/prototypes` });
    await browser.waitForSelector('[data-testid="ten-candidate-matrix"]');
    await sleep(200);

    const qa034StudioAudit = await browser.evaluate(`(() => {
      const root = document.getElementById('studio-root');
      const parseRgb = (str) => {
        const m = String(str).match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        if (!m) return null;
        return [Number(m[1]), Number(m[2]), Number(m[3])];
      };
      const relLum = ([r, g, b]) => {
        const lin = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const measureContrast = (el) => {
        const cs = getComputedStyle(el);
        const fg = parseRgb(cs.color);
        const bg = parseRgb(cs.backgroundColor);
        const l1 = relLum(fg);
        const l2 = relLum(bg);
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        return {
          text: el.textContent.trim(),
          fg: cs.color,
          bg: cs.backgroundColor,
          ratio: Math.round(ratio * 100) / 100,
        };
      };
      const measureTextRects = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      };

      const interactiveControls = [...root.querySelectorAll('button, a, select, label.radio-card')]
        .filter((el) => {
          const cs = getComputedStyle(el);
          return cs.display !== 'none' && cs.visibility !== 'hidden';
        })
        .map((el) => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          return {
            tag: el.tagName.toLowerCase(),
            id: el.id || null,
            testId: el.dataset?.testid || null,
            text: (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 48),
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
            touchAction: cs.touchAction,
          };
        });

      const scorePills = [...root.querySelectorAll('.score-pill')].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: el.textContent.trim(),
          clientRects: el.getClientRects().length,
          textRects: measureTextRects(el),
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      });

      const contrastGroups = {
        eliminatedChips: [...root.querySelectorAll('.status-chip.eliminated')].map(measureContrast),
        finalistChips: [...root.querySelectorAll('.status-chip.finalist')].map(measureContrast),
        scorePills: [...root.querySelectorAll('.score-pill')].map(measureContrast),
        finalistBadges: [...root.querySelectorAll('.finalist-badge')].map(measureContrast),
      };

      return {
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        radioCardCount: root.querySelectorAll('label.radio-card').length,
        radioInputTouchActions: [...root.querySelectorAll('.radio-card input')].map(
          (el) => getComputedStyle(el).touchAction
        ),
        interactiveControls,
        scorePills,
        contrastGroups,
      };
    })()`);

    assert.ok(
      qa034StudioAudit.docScrollWidth <= qa034StudioAudit.docClientWidth,
      `QA-034: /prototypes must have zero document horizontal overflow at 1024x768 (${qa034StudioAudit.docScrollWidth} > ${qa034StudioAudit.docClientWidth})`
    );
    assert.equal(qa034StudioAudit.radioCardCount, 3, 'QA-034: Expected 3 label.radio-card controls in #studio-root');
    assert.deepEqual(
      qa034StudioAudit.radioInputTouchActions,
      ['manipulation', 'manipulation', 'manipulation'],
      'QA-034: All 3 .radio-card input elements must set touch-action: manipulation'
    );
    assert.ok(
      qa034StudioAudit.interactiveControls.length >= 17,
      `QA-034: Expected >= 17 visible interactive button/a/select/label.radio-card controls in #studio-root (got ${qa034StudioAudit.interactiveControls.length})`
    );
    for (const ctrl of qa034StudioAudit.interactiveControls) {
      assert.ok(
        ctrl.width >= 44 && ctrl.height >= 44,
        `QA-034: /prototypes <${ctrl.tag}> ("${ctrl.text}", testId=${ctrl.testId}, id=${ctrl.id}) must be >= 44x44px at 1024x768 (got ${ctrl.width}x${ctrl.height})`
      );
      assert.equal(
        ctrl.touchAction,
        'manipulation',
        `QA-034: /prototypes <${ctrl.tag}> ("${ctrl.text}") must set touch-action: manipulation (got ${ctrl.touchAction})`
      );
    }

    assert.equal(qa034StudioAudit.scorePills.length, 3, 'QA-034: Expected 3 .score-pill elements on /prototypes');
    for (const pill of qa034StudioAudit.scorePills) {
      assert.equal(
        pill.clientRects,
        1,
        `QA-034: .score-pill ("${pill.text}") must have strictly 1 client rect at 1024x768 (got ${pill.clientRects})`
      );
      assert.equal(
        pill.textRects,
        1,
        `QA-034: .score-pill ("${pill.text}") text must stay on a single line at 1024x768 (got ${pill.textRects} text rects)`
      );
      assert.ok(
        pill.scrollWidth <= pill.clientWidth,
        `QA-034: .score-pill ("${pill.text}") must have zero horizontal overflow (${pill.scrollWidth} > ${pill.clientWidth})`
      );
    }

    assert.equal(qa034StudioAudit.contrastGroups.eliminatedChips.length, 7, 'QA-034: Expected 7 .status-chip.eliminated badges');
    assert.equal(qa034StudioAudit.contrastGroups.finalistChips.length, 3, 'QA-034: Expected 3 .status-chip.finalist badges');
    assert.equal(qa034StudioAudit.contrastGroups.scorePills.length, 3, 'QA-034: Expected 3 .score-pill badges');
    assert.equal(qa034StudioAudit.contrastGroups.finalistBadges.length, 3, 'QA-034: Expected 3 .finalist-badge badges');

    for (const [groupName, items] of Object.entries(qa034StudioAudit.contrastGroups)) {
      for (const item of items) {
        assert.ok(
          item.ratio >= 4.5,
          `QA-034: ${groupName} ("${item.text}") must meet WCAG AA >= 4.5:1 (got ${item.ratio}:1, fg=${item.fg}, bg=${item.bg})`
        );
      }
    }

    // 18. QA-035: Sweep all 3 main app designs (pencil-workbench, kokugo-notebook, bento-garden)
    //     and mathematically assert >= 4.5:1 computed WCAG 2.1 contrast (accounting for inherited
    //     backgrounds AND element opacity compositing) on:
    //       - .grade-tab.active .grade-count (must also have opacity === 1)
    //       - .target-reading-span
    //       - .target-writing-slot .slot-kana
    //       - .stroke-demo-title
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="current-grade-indicator"]');
    await sleep(150);

    const measureQa035Selectors = async (selectors) =>
      browser.evaluate(`(() => {
        const parseRgba = (str) => {
          const m = String(str).match(/rgba?\\(\\s*([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\s*\\)/);
          if (!m) return [0, 0, 0, 0];
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        };
        const blend = (fg, bg, alpha) => [
          fg[0] * alpha + bg[0] * (1 - alpha),
          fg[1] * alpha + bg[1] * (1 - alpha),
          fg[2] * alpha + bg[2] * (1 - alpha),
        ];
        const relLum = ([r, g, b]) => {
          const lin = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
        };
        const measure = (selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const chain = [];
          for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
            chain.push(cur);
          }
          chain.reverse();
          let bg = [255, 255, 255];
          let cumulativeOpacity = 1;
          for (const node of chain) {
            const cs = getComputedStyle(node);
            const nodeOpacity = Number.parseFloat(cs.opacity);
            cumulativeOpacity *= Number.isFinite(nodeOpacity) ? nodeOpacity : 1;
            const [r, g, b, a] = parseRgba(cs.backgroundColor);
            const effBgAlpha = a * cumulativeOpacity;
            if (effBgAlpha > 0) {
              bg = blend([r, g, b], bg, effBgAlpha);
            }
          }
          const elStyle = getComputedStyle(el);
          const [fr, fg, fb, fa] = parseRgba(elStyle.color);
          const effFg = blend([fr, fg, fb], bg, fa * cumulativeOpacity);
          const l1 = relLum(effFg);
          const l2 = relLum(bg);
          const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          return {
            selector,
            opacity: Number.parseFloat(elStyle.opacity),
            fg: elStyle.color,
            effectiveFg: 'rgb(' + effFg.map((v) => Math.round(v)).join(', ') + ')',
            effectiveBg: 'rgb(' + bg.map((v) => Math.round(v)).join(', ') + ')',
            ratio: Math.round(ratio * 100) / 100,
          };
        };
        const out = { design: document.body.dataset.design, results: {} };
        for (const sel of ${JSON.stringify(selectors)}) {
          out.results[sel] = measure(sel);
        }
        return out;
      })()`);

    const qa035Designs = [
      { key: 'pencil-workbench', switchTestId: 'design-switch-B' },
      { key: 'kokugo-notebook', switchTestId: 'design-switch-A' },
      { key: 'bento-garden', switchTestId: 'design-switch-C' },
    ];

    for (const design of qa035Designs) {
      await browser.evaluate(`document.querySelector('[data-testid="${design.switchTestId}"]').click()`);
      await browser.waitForSelector(`body[data-design="${design.key}"]`);
      await sleep(80);

      await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
      await browser.waitForSelector('[data-testid="mode-btn-reading"].active');
      await sleep(80);

      await selectGradeViaParentHub(browser, 1, { close: false });
      await browser.waitForSelector('[data-testid="grade-tab-1"].active .grade-count');
      await browser.waitForSelector('.target-reading-span');
      await sleep(280); // Wait for 200ms .bank-drawer slide-in opacity animation to settle to 1

      const readingContrast = await measureQa035Selectors([
        '.grade-tab.active .grade-count',
        '.target-reading-span',
        '.current-grade-pill',
        '.parent-settings-btn',
      ]);
      await closeParentHubIfOpen(browser);
      assert.equal(readingContrast.design, design.key, `QA-035: Expected active design ${design.key}`);

      const activeGradeCount = readingContrast.results['.grade-tab.active .grade-count'];
      assert.ok(activeGradeCount, `QA-035 (${design.key}): .grade-tab.active .grade-count must exist`);
      assert.equal(
        activeGradeCount.opacity,
        1,
        `QA-035 (${design.key}): .grade-tab.active .grade-count opacity must be 1 (got ${activeGradeCount.opacity})`
      );
      assert.ok(
        activeGradeCount.ratio >= 4.5,
        `QA-035 (${design.key}): .grade-tab.active .grade-count must meet WCAG AA >= 4.5:1 (got ${activeGradeCount.ratio}:1, fg=${activeGradeCount.effectiveFg}, bg=${activeGradeCount.effectiveBg})`
      );

      for (const newSel of ['.current-grade-pill', '.parent-settings-btn']) {
        const res = readingContrast.results[newSel];
        assert.ok(res, `QA-035 (${design.key}): ${newSel} must exist`);
        assert.ok(
          res.ratio >= 4.5,
          `QA-035 (${design.key}): ${newSel} must meet WCAG AA >= 4.5:1 (got ${res.ratio}:1, fg=${res.effectiveFg}, bg=${res.effectiveBg})`
        );
      }

      const targetReading = readingContrast.results['.target-reading-span'];
      assert.ok(targetReading, `QA-035 (${design.key}): .target-reading-span must exist`);
      assert.ok(
        targetReading.ratio >= 4.5,
        `QA-035 (${design.key}): .target-reading-span must meet WCAG AA >= 4.5:1 (got ${targetReading.ratio}:1, fg=${targetReading.effectiveFg}, bg=${targetReading.effectiveBg})`
      );

      // Switch to Writing Mode and trigger Give Up so both .target-writing-slot .slot-kana and .stroke-demo-title render
      await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
      await browser.waitForSelector('[data-testid="mode-btn-writing"].active');
      await browser.waitForSelector('.target-writing-slot .slot-kana');
      await sleep(80);
      await browser.evaluate(`(() => {
        if (!document.querySelector('.stroke-demo-title')) {
          document.querySelector('[data-testid="giveup-btn"]')?.click(); document.querySelector('[data-testid="giveup-btn"]')?.click();
        }
      })()`);
      await browser.waitForSelector('.stroke-demo-title');
      await sleep(80);

      const writingContrast = await measureQa035Selectors([
        '.target-writing-slot .slot-kana',
        '.stroke-demo-title',
      ]);
      assert.equal(writingContrast.design, design.key);

      const slotKana = writingContrast.results['.target-writing-slot .slot-kana'];
      assert.ok(slotKana, `QA-035 (${design.key}): .target-writing-slot .slot-kana must exist`);
      assert.ok(
        slotKana.ratio >= 4.5,
        `QA-035 (${design.key}): .target-writing-slot .slot-kana must meet WCAG AA >= 4.5:1 (got ${slotKana.ratio}:1, fg=${slotKana.effectiveFg}, bg=${slotKana.effectiveBg})`
      );

      const strokeDemoTitle = writingContrast.results['.stroke-demo-title'];
      assert.ok(strokeDemoTitle, `QA-035 (${design.key}): .stroke-demo-title must exist`);
      assert.ok(
        strokeDemoTitle.ratio >= 4.5,
        `QA-035 (${design.key}): .stroke-demo-title must meet WCAG AA >= 4.5:1 (got ${strokeDemoTitle.ratio}:1, fg=${strokeDemoTitle.effectiveFg}, bg=${strokeDemoTitle.effectiveBg})`
      );
    }

    // 19. QA-039: Verify Reading Mode .reading-input-row has zero horizontal overflow and keeps
    //     both .reading-input and [data-testid="reading-submit-btn"] (>= 44x44px) fully visible
    //     inside narrow /prototypes iframes (3-Up Compare at 1024x768 & Focused View at 390x844)
    //     and direct 296px / 280px narrow viewports.
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/prototypes` });
    await browser.waitForSelector('[data-action="set-preview-mode"][data-mode="reading"]');
    await browser.evaluate(`(() => {
      document.querySelector('[data-action="set-preview-mode"][data-mode="reading"]').click();
      document.querySelector('[data-action="set-view-mode"][data-view="three-up"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="three-up-preview"] iframe');

    const waitForIframesReady = async (selector, expectedCount, timeoutMs = 8000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const ready = await browser.evaluate(`(() => {
          const frames = [...document.querySelectorAll(${JSON.stringify(selector)})];
          if (frames.length !== ${expectedCount}) return false;
          return frames.every((f) => {
            const d = f.contentDocument;
            return Boolean(
              d &&
              d.querySelector('[data-testid="reading-text-input"]') &&
              d.querySelector('[data-testid="reading-submit-btn"]')
            );
          });
        })()`);
        if (ready) return;
        await sleep(80);
      }
      throw new Error(`Timed out waiting for Reading Mode iframes ready: ${selector}`);
    };

    const auditIframeReadingRow = async (selector) =>
      browser.evaluate(`(() => {
        return [...document.querySelectorAll(${JSON.stringify(selector)})].map((f) => {
          const w = f.contentWindow;
          const d = f.contentDocument;
          const inp = d.querySelector('[data-testid="reading-text-input"]');
          const btn = d.querySelector('[data-testid="reading-submit-btn"]');
          const ir = inp.getBoundingClientRect();
          const br = btn.getBoundingClientRect();
          return {
            src: f.getAttribute('src'),
            design: d.body.dataset.design,
            innerWidth: w.innerWidth,
            scrollWidth: d.documentElement.scrollWidth,
            clientWidth: d.documentElement.clientWidth,
            input: {
              left: Math.round(ir.left * 100) / 100,
              right: Math.round(ir.right * 100) / 100,
              width: Math.round(ir.width * 100) / 100,
              height: Math.round(ir.height * 100) / 100,
            },
            submitBtn: {
              left: Math.round(br.left * 100) / 100,
              right: Math.round(br.right * 100) / 100,
              width: Math.round(br.width * 100) / 100,
              height: Math.round(br.height * 100) / 100,
              scrollWidth: btn.scrollWidth,
              clientWidth: btn.clientWidth,
            },
          };
        });
      })()`);

    const assertReadingRowFits = (audit, label) => {
      assert.ok(
        audit.scrollWidth <= audit.clientWidth && audit.scrollWidth <= audit.innerWidth,
        `QA-039 (${label}): must have zero horizontal overflow (scrollWidth=${audit.scrollWidth}, clientWidth=${audit.clientWidth}, innerWidth=${audit.innerWidth})`
      );
      assert.ok(
        audit.input.left >= 0 &&
          audit.input.right <= audit.clientWidth + 0.5 &&
          audit.input.width >= 120 &&
          audit.input.height >= 44,
        `QA-039 (${label}): .reading-input must fit comfortably inside ${audit.clientWidth}px viewport (got ${JSON.stringify(audit.input)})`
      );
      assert.ok(
        audit.submitBtn.left >= 0 &&
          audit.submitBtn.right <= audit.clientWidth + 0.5 &&
          audit.submitBtn.width >= 44 &&
          audit.submitBtn.height >= 44 &&
          audit.submitBtn.scrollWidth <= audit.submitBtn.clientWidth,
        `QA-039 (${label}): reading-submit-btn must stay fully visible, >= 44x44px, with zero text clipping inside ${audit.clientWidth}px viewport (got ${JSON.stringify(audit.submitBtn)})`
      );
    };

    await waitForIframesReady('[data-testid="three-up-preview"] iframe', 3);
    const qa039ThreeUp = await auditIframeReadingRow('[data-testid="three-up-preview"] iframe');
    assert.equal(qa039ThreeUp.length, 3, 'QA-039: Expected 3 live iframes in /prototypes 3-Up Compare');
    for (const frame of qa039ThreeUp) {
      assertReadingRowFits(frame, `3-Up ${frame.design}`);
    }

    // Focused View at 390x844 mobile viewport (~296px iframe)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.evaluate(`document.querySelector('[data-action="set-view-mode"][data-view="single"]').click()`);
    await waitForIframesReady('[data-testid="prototype-live-iframe"]', 1);
    const [qa039Focused390] = await auditIframeReadingRow('[data-testid="prototype-live-iframe"]');
    assertReadingRowFits(qa039Focused390, `Focused 390 ${qa039Focused390.design}`);

    // Direct 296px and 280px narrow Reading viewports (embed mode)
    for (const narrowWidth of [296, 280]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: narrowWidth,
        height: 620,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await browser.evaluate(`window.__qa039Stale = true`);
      await browser.send('Page.navigate', {
        url: `${baseUrl}/?embed=1&design=bento-garden&grade=1&mode=reading`,
      });
      const waitStart = Date.now();
      while (Date.now() - waitStart < 8000) {
        const ready = await browser.evaluate(`Boolean(
          !window.__qa039Stale &&
          document.documentElement.clientWidth === ${narrowWidth} &&
          document.querySelector('[data-testid="reading-text-input"]') &&
          document.querySelector('[data-testid="reading-submit-btn"]')
        )`);
        if (ready) break;
        await sleep(60);
      }
      const narrowAudit = await browser.evaluate(`(() => {
        const inp = document.querySelector('[data-testid="reading-text-input"]');
        const btn = document.querySelector('[data-testid="reading-submit-btn"]');
        const ir = inp.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        return {
          stale: Boolean(window.__qa039Stale),
          innerWidth: window.innerWidth,
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          input: {
            left: Math.round(ir.left * 100) / 100,
            right: Math.round(ir.right * 100) / 100,
            width: Math.round(ir.width * 100) / 100,
            height: Math.round(ir.height * 100) / 100,
          },
          submitBtn: {
            left: Math.round(br.left * 100) / 100,
            right: Math.round(br.right * 100) / 100,
            width: Math.round(br.width * 100) / 100,
            height: Math.round(br.height * 100) / 100,
            scrollWidth: btn.scrollWidth,
            clientWidth: btn.clientWidth,
          },
        };
      })()`);
      assert.equal(narrowAudit.stale, false, `QA-039 (${narrowWidth}px embed): navigation must have committed cleanly`);
      assert.equal(narrowAudit.clientWidth, narrowWidth, `QA-039 (${narrowWidth}px embed): expected exact clientWidth`);
      assertReadingRowFits(narrowAudit, `${narrowWidth}px embed`);
    }

    // 20. QA-040: Trap focus, restore trigger focus, and lock background scroll for modal Learning Bank drawer
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="learning-bank-toggle"]');
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(120);

    const dispatchKey = async (key, code, keyCode, modifiers = 0) => {
      await browser.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key,
        code,
        modifiers,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
      });
      await browser.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code,
        modifiers,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
      });
      await sleep(50);
    };
    const pressTab = (shift = false) => dispatchKey('Tab', 'Tab', 9, shift ? 8 : 0);
    const pressEscape = () => dispatchKey('Escape', 'Escape', 27, 0);

    // 20a. Empty Learning Bank: single focusable button (Close) stays strictly trapped on Tab / Shift+Tab
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    await sleep(80);
    const qa040EmptyOpen = await browser.evaluate(`(() => {
      const drawer = document.querySelector('[data-testid="learning-bank-drawer"]');
      const closeBtn = document.querySelector('[data-testid="close-learning-bank-btn"]');
      const backdrop = document.querySelector('[data-testid="learning-bank-backdrop"]');
      const siblings = [...document.getElementById('app').children].filter((el) => el !== backdrop);
      return {
        activeTestId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
        focusedCloseBtn: document.activeElement === closeBtn,
        insideDrawer: Boolean(drawer && drawer.contains(document.activeElement)),
        hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
        bodyOverflow: getComputedStyle(document.body).overflow,
        drawerOverflowY: getComputedStyle(drawer).overflowY,
        allSiblingsHiddenAndInert: siblings.length > 0 && siblings.every((el) => el.getAttribute('aria-hidden') === 'true' && el.inert === true),
      };
    })()`);
    assert.equal(qa040EmptyOpen.focusedCloseBtn, true, 'QA-040: Opening empty Learning Bank must focus close-learning-bank-btn');
    assert.equal(qa040EmptyOpen.insideDrawer, true);
    assert.equal(qa040EmptyOpen.hasDrawerOpenClass, true, 'QA-040: Opening drawer must add drawer-open class to body');
    assert.equal(qa040EmptyOpen.bodyOverflow, 'hidden', 'QA-040: Opening drawer must lock body scroll with overflow: hidden');
    assert.equal(qa040EmptyOpen.drawerOverflowY, 'auto', 'QA-040: Drawer sheet itself must remain vertically scrollable');
    assert.equal(qa040EmptyOpen.allSiblingsHiddenAndInert, true, 'QA-040: Underlying app shell siblings must be aria-hidden and inert while modal is open');

    await pressTab(false);
    const emptyAfterTab = await browser.evaluate(`document.activeElement?.dataset?.testid || document.activeElement?.tagName`);
    assert.equal(emptyAfterTab, 'close-learning-bank-btn', 'QA-040: Tab on single-button empty drawer must stay trapped on close-learning-bank-btn');
    await pressTab(true);
    const emptyAfterShiftTab = await browser.evaluate(`document.activeElement?.dataset?.testid || document.activeElement?.tagName`);
    assert.equal(emptyAfterShiftTab, 'close-learning-bank-btn', 'QA-040: Shift+Tab on single-button empty drawer must stay trapped on close-learning-bank-btn');

    await pressEscape();
    const qa040EmptyClosed = await browser.evaluate(`(() => {
      const appChildren = [...document.getElementById('app').children];
      return {
        hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
        hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
        bodyOverflow: getComputedStyle(document.body).overflow,
        activeTestId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
        anyHiddenOrInert: appChildren.some((el) => el.hasAttribute('aria-hidden') || el.inert === true),
      };
    })()`);
    assert.equal(qa040EmptyClosed.hasDrawer, false);
    assert.equal(qa040EmptyClosed.hasDrawerOpenClass, false, 'QA-040: Escape must remove drawer-open class');
    assert.notEqual(qa040EmptyClosed.bodyOverflow, 'hidden', 'QA-040: Escape must unlock body scroll');
    assert.equal(qa040EmptyClosed.activeTestId, 'learning-bank-toggle', 'QA-040: Escape must restore focus to learning-bank-toggle');
    assert.equal(qa040EmptyClosed.anyHiddenOrInert, false, 'QA-040: Closing drawer must clear aria-hidden and inert on all app children');

    // 20b. Populate Learning Bank with both Reading & Writing entries so drawer has 3 focusable controls
    //      (practice-reading-bank-btn, practice-writing-bank-btn, close-learning-bank-btn),
    //      and type a reading draft on the active card to confirm draft preservation across open/close.
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click(); // reading:g1-01 -> bank
      document.querySelector('[data-testid="mode-btn-writing"]').click();
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click(); // writing:g1-01 -> bank
      document.querySelector('[data-testid="mode-btn-reading"]').click(); // fresh pending reading card
      const inp = document.querySelector('[data-testid="reading-text-input"]');
      inp.value = 'sen';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(80);

    const qa040StageTopBefore = await browser.evaluate(
      `document.querySelector('.practice-stage').getBoundingClientRect().top`
    );

    // Open drawer -> verify focus on close-learning-bank-btn + scroll lock + zero layout shift
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="practice-reading-bank-btn"]');
    await sleep(80);

    const qa040PopulatedOpen = await browser.evaluate(`(() => {
      const drawer = document.querySelector('[data-testid="learning-bank-drawer"]');
      return {
        activeTestId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
        insideDrawer: Boolean(drawer && drawer.contains(document.activeElement)),
        hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
        bodyOverflow: getComputedStyle(document.body).overflow,
        stageTopAfter: document.querySelector('.practice-stage').getBoundingClientRect().top,
      };
    })()`);
    assert.equal(qa040PopulatedOpen.activeTestId, 'close-learning-bank-btn');
    assert.equal(qa040PopulatedOpen.insideDrawer, true);
    assert.equal(qa040PopulatedOpen.hasDrawerOpenClass, true);
    assert.equal(qa040PopulatedOpen.bodyOverflow, 'hidden');
    assert.ok(
      Math.abs(qa040PopulatedOpen.stageTopAfter - qa040StageTopBefore) < 1,
      `QA-040: Opening drawer must cause zero layout shift (before=${qa040StageTopBefore}, after=${qa040PopulatedOpen.stageTopAfter})`
    );

    // Full forward Tab cycle strictly inside drawer (wraps cleanly across all populated drawer buttons)
    const drawerBtnIds = await browser.evaluate(
      `[...document.querySelectorAll('[data-testid="learning-bank-drawer"] button:not([disabled])')].map((b) => b.dataset.testid)`
    );
    assert.ok(drawerBtnIds.includes('practice-reading-bank-btn'));
    assert.ok(drawerBtnIds.includes('practice-writing-bank-btn'));
    assert.equal(drawerBtnIds[0], 'close-learning-bank-btn');

    const forwardTabOrder = [];
    for (let i = 0; i < drawerBtnIds.length; i += 1) {
      await pressTab(false);
      const step = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-testid="learning-bank-drawer"]');
        return {
          testId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
          insideDrawer: Boolean(drawer && drawer.contains(document.activeElement)),
        };
      })()`);
      assert.equal(step.insideDrawer, true, `QA-040: Forward Tab step ${i} must never escape learning-bank-drawer (landed on ${step.testId})`);
      forwardTabOrder.push(step.testId);
    }
    assert.deepEqual(
      forwardTabOrder,
      [...drawerBtnIds.slice(1), drawerBtnIds[0]],
      'QA-040: Forward Tab must wrap cleanly across drawer focusables'
    );

    // Full backward Shift+Tab cycle (first -> last -> ... -> first) strictly inside drawer
    const backwardTabOrder = [];
    for (let i = 0; i < drawerBtnIds.length; i += 1) {
      await pressTab(true);
      const step = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-testid="learning-bank-drawer"]');
        return {
          testId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
          insideDrawer: Boolean(drawer && drawer.contains(document.activeElement)),
        };
      })()`);
      assert.equal(step.insideDrawer, true, `QA-040: Shift+Tab step ${i} must never escape learning-bank-drawer (landed on ${step.testId})`);
      backwardTabOrder.push(step.testId);
    }
    assert.deepEqual(
      backwardTabOrder,
      [...drawerBtnIds.slice(1).reverse(), drawerBtnIds[0]],
      'QA-040: Shift+Tab must wrap cleanly backward across drawer focusables'
    );

    // If focus is somehow dropped to BODY while drawer is open, Tab / Shift+Tab redirects back inside drawer
    await browser.evaluate(`document.activeElement?.blur()`);
    await pressTab(false);
    const recoveredForward = await browser.evaluate(`document.activeElement?.dataset?.testid || document.activeElement?.tagName`);
    assert.equal(recoveredForward, drawerBtnIds[0], 'QA-040: Tab from outside drawer must redirect to first drawer focusable');

    await browser.evaluate(`document.activeElement?.blur()`);
    await pressTab(true);
    const recoveredBackward = await browser.evaluate(`document.activeElement?.dataset?.testid || document.activeElement?.tagName`);
    assert.equal(recoveredBackward, drawerBtnIds[drawerBtnIds.length - 1], 'QA-040: Shift+Tab from outside drawer must redirect to last drawer focusable');

    // Close via Close button -> restores focus to learning-bank-toggle, unlocks scroll, preserves reading draft!
    await browser.evaluate(`document.querySelector('[data-testid="close-learning-bank-btn"]').click()`);
    await sleep(80);
    const qa040AfterCloseBtn = await browser.evaluate(`(() => ({
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
      bodyOverflow: getComputedStyle(document.body).overflow,
      activeTestId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
      draftValue: document.querySelector('[data-testid="reading-text-input"]')?.value || '',
    }))()`);
    assert.equal(qa040AfterCloseBtn.hasDrawer, false);
    assert.equal(qa040AfterCloseBtn.hasDrawerOpenClass, false, 'QA-040: Close button must remove drawer-open');
    assert.notEqual(qa040AfterCloseBtn.bodyOverflow, 'hidden', 'QA-040: Close button must unlock body scroll');
    assert.equal(qa040AfterCloseBtn.activeTestId, 'learning-bank-toggle', 'QA-040: Close button must restore focus to learning-bank-toggle');
    assert.equal(qa040AfterCloseBtn.draftValue, 'sen', 'QA-040: Closing drawer must preserve reading input draft');

    // Re-open and close via backdrop click -> restores focus to learning-bank-toggle, unlocks scroll, preserves draft
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-backdrop"]');
    await sleep(80);
    await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 100, y: 300, button: 'left', clickCount: 1 });
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 100, y: 300, button: 'left', clickCount: 1 });
    await sleep(100);
    const qa040AfterBackdrop = await browser.evaluate(`(() => ({
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
      bodyOverflow: getComputedStyle(document.body).overflow,
      activeTestId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
      draftValue: document.querySelector('[data-testid="reading-text-input"]')?.value || '',
    }))()`);
    assert.equal(qa040AfterBackdrop.hasDrawer, false);
    assert.equal(qa040AfterBackdrop.hasDrawerOpenClass, false, 'QA-040: Backdrop click must remove drawer-open');
    assert.notEqual(qa040AfterBackdrop.bodyOverflow, 'hidden', 'QA-040: Backdrop click must unlock body scroll');
    assert.equal(qa040AfterBackdrop.activeTestId, 'learning-bank-toggle', 'QA-040: Backdrop click must restore focus to learning-bank-toggle');
    assert.equal(qa040AfterBackdrop.draftValue, 'sen');

    // 20c. Launching Reading Reinforcement from inside drawer clears drawer-open and moves focus to reading-text-input
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="practice-reading-bank-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="practice-reading-bank-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(80);
    const qa040LaunchReading = await browser.evaluate(`(() => ({
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
      bodyOverflow: getComputedStyle(document.body).overflow,
      source: window.__KANJI_APP__.getState().sessionProgress.source,
      mode: window.__KANJI_APP__.getState().preferences.mode,
      activeTestId: document.activeElement?.dataset?.testid || document.activeElement?.tagName,
      anyHiddenOrInert: [...document.getElementById('app').children].some((el) => el.hasAttribute('aria-hidden') || el.inert === true),
    }))()`);
    assert.equal(qa040LaunchReading.hasDrawer, false);
    assert.equal(qa040LaunchReading.hasDrawerOpenClass, false, 'QA-040: Launching Reading reinforcement must remove drawer-open');
    assert.notEqual(qa040LaunchReading.bodyOverflow, 'hidden');
    assert.equal(qa040LaunchReading.source, 'reinforcement');
    assert.equal(qa040LaunchReading.mode, 'reading');
    assert.equal(qa040LaunchReading.activeTestId, 'reading-text-input', 'QA-040: Launching Reading reinforcement must focus reading-text-input');
    assert.equal(qa040LaunchReading.anyHiddenOrInert, false);

    // 20d. Launching Writing Reinforcement from inside drawer clears drawer-open and focuses practice-stage cleanly
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="practice-writing-bank-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="practice-writing-bank-btn"]').click()`);
    await browser.waitForSelector('[data-testid="writing-canvas-pane"]');
    await sleep(80);
    const qa040LaunchWriting = await browser.evaluate(`(() => ({
      hasDrawer: Boolean(document.querySelector('[data-testid="learning-bank-drawer"]')),
      hasDrawerOpenClass: document.body.classList.contains('drawer-open'),
      bodyOverflow: getComputedStyle(document.body).overflow,
      source: window.__KANJI_APP__.getState().sessionProgress.source,
      mode: window.__KANJI_APP__.getState().preferences.mode,
      activeIsPracticeStage: document.activeElement === document.querySelector('.practice-stage'),
      anyHiddenOrInert: [...document.getElementById('app').children].some((el) => el.hasAttribute('aria-hidden') || el.inert === true),
    }))()`);
    assert.equal(qa040LaunchWriting.hasDrawer, false);
    assert.equal(qa040LaunchWriting.hasDrawerOpenClass, false, 'QA-040: Launching Writing reinforcement must remove drawer-open');
    assert.notEqual(qa040LaunchWriting.bodyOverflow, 'hidden');
    assert.equal(qa040LaunchWriting.source, 'reinforcement');
    assert.equal(qa040LaunchWriting.mode, 'writing');
    assert.equal(qa040LaunchWriting.activeIsPracticeStage, true, 'QA-040: Launching Writing reinforcement must move focus cleanly to .practice-stage');
    assert.equal(qa040LaunchWriting.anyHiddenOrInert, false);

    // 21. QA-041: Valid ARIA tablist semantics, progressbar attributes, aria-pressed toggles, and live-region status roles
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await sleep(100);

    const qa041InitialReading = await browser.evaluate(`(() => {
      const tablists = [...document.querySelectorAll('[role="tablist"]')].map((tl) => {
        const directButtons = [...tl.querySelectorAll(':scope > button')];
        const tabs = [...tl.querySelectorAll(':scope > [role="tab"]')];
        const selectedTabs = tabs.filter((t) => t.getAttribute('aria-selected') === 'true');
        const allValidAriaSelected = tabs.every((t) => {
          const v = t.getAttribute('aria-selected');
          return v === 'true' || v === 'false';
        });
        return {
          className: tl.className,
          buttonCount: directButtons.length,
          tabCount: tabs.length,
          selectedCount: selectedTabs.length,
          selectedTestIds: selectedTabs.map((t) => t.dataset.testid),
          allValidAriaSelected,
        };
      });
      const progressEl = document.querySelector('.progress-track');
      const designPills = [...document.querySelectorAll('.design-pill')].map((el) => ({
        testId: el.dataset.testid,
        slug: el.dataset.designSlug,
        ariaPressed: el.getAttribute('aria-pressed'),
      }));
      return {
        activeDesign: document.body.dataset.design,
        tablists,
        progress: {
          role: progressEl?.getAttribute('role'),
          ariaLabel: progressEl?.getAttribute('aria-label'),
          ariaValuemin: progressEl?.getAttribute('aria-valuemin'),
          ariaValuemax: progressEl?.getAttribute('aria-valuemax'),
          ariaValuenow: progressEl?.getAttribute('aria-valuenow'),
        },
        designPills,
        hintPressed: document.querySelector('[data-testid="hint-btn"]')?.getAttribute('aria-pressed'),
        choiceHintPressed: document.querySelector('[data-testid="choice-hint-btn"]')?.getAttribute('aria-pressed'),
      };
    })()`);

    assert.equal(qa041InitialReading.tablists.length, 1, 'QA-041: Expected 1 ARIA tablist (.mode-segment) on main kid screen (grade tabs live in Parent Hub)');
    for (const tl of qa041InitialReading.tablists) {
      assert.ok(tl.tabCount > 0, `QA-041: tablist "${tl.className}" must contain [role="tab"] children`);
      assert.equal(
        tl.tabCount,
        tl.buttonCount,
        `QA-041: Every button inside tablist "${tl.className}" must carry role="tab"`
      );
      assert.equal(tl.allValidAriaSelected, true, `QA-041: Every tab in "${tl.className}" must carry aria-selected="true"|"false"`);
      assert.equal(tl.selectedCount, 1, `QA-041: Exactly one tab must be aria-selected="true" in "${tl.className}"`);
    }
    assert.deepEqual(qa041InitialReading.tablists[0].selectedTestIds, ['mode-btn-reading']);

    assert.equal(qa041InitialReading.progress.role, 'progressbar', 'QA-041: .progress-track must carry role="progressbar"');
    assert.equal(qa041InitialReading.progress.ariaLabel, 'もんだいの すすみぐあい');
    assert.equal(qa041InitialReading.progress.ariaValuemin, '0');
    assert.equal(qa041InitialReading.progress.ariaValuemax, '100');
    assert.equal(qa041InitialReading.progress.ariaValuenow, '0');

    assert.equal(qa041InitialReading.designPills.length, 3);
    assert.equal(
      qa041InitialReading.designPills.filter((p) => p.ariaPressed === 'true').length,
      1,
      'QA-041: Exactly one .design-pill must have aria-pressed="true"'
    );
    assert.equal(
      qa041InitialReading.designPills.find((p) => p.slug === qa041InitialReading.activeDesign)?.ariaPressed,
      'true'
    );
    assert.equal(qa041InitialReading.hintPressed, 'false');
    assert.equal(qa041InitialReading.choiceHintPressed, 'false');

    // Toggle design pill, switch grade inside unlocked Parent Hub, hints, give-up feedback, and advance to verify progressbar aria-valuenow updates
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-A"]').click()`);
    await openParentGradeTabUnlocked(browser);
    await browser.evaluate(`document.querySelector('[data-testid="grade-tab-2"]').click()`);
    const qa041ParentGradeSelected = await browser.evaluate(`({
      gradeGroupRole: document.querySelector('[data-testid="parent-grade-selector"] [role="group"]')?.getAttribute('role') || null,
      grade1Pressed: document.querySelector('[data-testid="grade-tab-1"]')?.getAttribute('aria-pressed'),
      grade2Pressed: document.querySelector('[data-testid="grade-tab-2"]')?.getAttribute('aria-pressed'),
    })`);
    await closeParentHubIfOpen(browser);
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="hint-btn"]').click();
      document.querySelector('[data-testid="choice-hint-btn"]').click();
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');

    const qa041ReadingToggled = await browser.evaluate(`(() => {
      const fb = document.querySelector('[data-testid="attempt-feedback"]');
      return {
        designAPressed: document.querySelector('[data-testid="design-switch-A"]')?.getAttribute('aria-pressed'),
        designBPressed: document.querySelector('[data-testid="design-switch-B"]')?.getAttribute('aria-pressed'),
        hintPressed: document.querySelector('[data-testid="hint-btn"]')?.getAttribute('aria-pressed'),
        choiceHintPressed: document.querySelector('[data-testid="choice-hint-btn"]')?.getAttribute('aria-pressed'),
        feedbackRole: fb?.getAttribute('role'),
        feedbackAriaLive: fb?.getAttribute('aria-live'),
      };
    })()`);
    assert.equal(qa041ParentGradeSelected.gradeGroupRole, 'group');
    assert.equal(qa041ParentGradeSelected.grade1Pressed, 'false');
    assert.equal(qa041ParentGradeSelected.grade2Pressed, 'true');
    assert.equal(qa041ReadingToggled.designAPressed, 'true');
    assert.equal(qa041ReadingToggled.designBPressed, 'false');
    assert.equal(qa041ReadingToggled.hintPressed, 'true');
    assert.equal(qa041ReadingToggled.choiceHintPressed, 'true');
    assert.equal(qa041ReadingToggled.feedbackRole, 'status', 'QA-041: attempt-feedback must have role="status"');
    assert.equal(qa041ReadingToggled.feedbackAriaLive, 'polite', 'QA-041: attempt-feedback must have aria-live="polite"');

    // Advance one card -> verify progressbar aria-valuenow increases numerically
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await sleep(80);
    const qa041ProgressAfterAdvance = await browser.evaluate(
      `Number(document.querySelector('.progress-track')?.getAttribute('aria-valuenow'))`
    );
    assert.ok(
      Number.isFinite(qa041ProgressAfterAdvance) && qa041ProgressAfterAdvance > 0 && qa041ProgressAfterAdvance <= 100,
      `QA-041: .progress-track aria-valuenow must increase after advancing (got ${qa041ProgressAfterAdvance})`
    );

    // Switch back to Design B + Grade 1 + Writing Mode to verify mode tablist, writing toggles, and strokeAnimator speed toggle
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-B"]').click()`);
    await selectGradeViaParentHub(browser, 1);
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="writing-canvas-pane"]');
    await sleep(100);

    const qa041WritingToggles = await browser.evaluate(`(() => {
      const readTabSelected = document.querySelector('[data-testid="mode-btn-reading"]')?.getAttribute('aria-selected');
      const writeTabSelected = document.querySelector('[data-testid="mode-btn-writing"]')?.getAttribute('aria-selected');

      const swapBefore = document.querySelector('[data-testid="swap-hand-btn"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-testid="swap-hand-btn"]').click();
      const swapAfter = document.querySelector('[data-testid="swap-hand-btn"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-testid="swap-hand-btn"]').click();
      const swapRestored = document.querySelector('[data-testid="swap-hand-btn"]')?.getAttribute('aria-pressed');

      const pencilBefore = document.querySelector('[data-testid="pencil-only-toggle"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-testid="pencil-only-toggle"]').click();
      const pencilAfter = document.querySelector('[data-testid="pencil-only-toggle"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-testid="pencil-only-toggle"]').click();
      const pencilRestored = document.querySelector('[data-testid="pencil-only-toggle"]')?.getAttribute('aria-pressed');

      const writingHintBefore = document.querySelector('[data-testid="hint-btn"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-testid="hint-btn"]').click();
      const writingHintAfter = document.querySelector('[data-testid="hint-btn"]')?.getAttribute('aria-pressed');

      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      const feedbackEl = document.querySelector('[data-testid="attempt-feedback"]');
      const traceBefore = document.querySelector('[data-testid="trace-ghost-toggle"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-testid="trace-ghost-toggle"]').click();
      const traceAfter = document.querySelector('[data-testid="trace-ghost-toggle"]')?.getAttribute('aria-pressed');

      const speedBtn = document.querySelector('[data-testid="stroke-order-demo"] [data-action="speed"]');
      const speedBefore = speedBtn?.getAttribute('aria-pressed');
      speedBtn?.click();
      const speedAfter = speedBtn?.getAttribute('aria-pressed');
      speedBtn?.click();
      const speedRestored = speedBtn?.getAttribute('aria-pressed');

      return {
        readTabSelected,
        writeTabSelected,
        swapBefore,
        swapAfter,
        swapRestored,
        pencilBefore,
        pencilAfter,
        pencilRestored,
        writingHintBefore,
        writingHintAfter,
        feedbackRole: feedbackEl?.getAttribute('role'),
        feedbackAriaLive: feedbackEl?.getAttribute('aria-live'),
        traceBefore,
        traceAfter,
        speedBefore,
        speedAfter,
        speedRestored,
      };
    })()`);
    assert.equal(qa041WritingToggles.readTabSelected, 'false');
    assert.equal(qa041WritingToggles.writeTabSelected, 'true');
    assert.equal(qa041WritingToggles.swapBefore, 'false');
    assert.equal(qa041WritingToggles.swapAfter, 'true');
    assert.equal(qa041WritingToggles.swapRestored, 'false');
    assert.equal(qa041WritingToggles.pencilBefore, 'false');
    assert.equal(qa041WritingToggles.pencilAfter, 'true');
    assert.equal(qa041WritingToggles.pencilRestored, 'false');
    assert.equal(qa041WritingToggles.writingHintBefore, 'false');
    assert.equal(qa041WritingToggles.writingHintAfter, 'true');
    assert.equal(qa041WritingToggles.feedbackRole, 'status');
    assert.equal(qa041WritingToggles.feedbackAriaLive, 'polite');
    assert.equal(qa041WritingToggles.traceBefore, 'true');
    assert.equal(qa041WritingToggles.traceAfter, 'false');
    assert.equal(qa041WritingToggles.speedBefore, 'false');
    assert.equal(qa041WritingToggles.speedAfter, 'true');
    assert.equal(qa041WritingToggles.speedRestored, 'false');

    // Verify /prototypes ARIA: no invalid tablists, stateful pill buttons expose aria-pressed, and selection-confirmation exposes status/polite
    await browser.send('Page.navigate', { url: `${baseUrl}/prototypes` });
    await browser.waitForSelector('[data-testid="design-selection-form"]');
    await sleep(100);

    const qa041StudioAudit = await browser.evaluate(`(() => {
      const invalidTablists = [...document.querySelectorAll('[role="tablist"]')].filter(
        (tl) => tl.querySelectorAll(':scope > [role="tab"]').length === 0
      ).length;

      const modeReadingBefore = document.querySelector('[data-action="set-preview-mode"][data-mode="reading"]')?.getAttribute('aria-pressed');
      const modeWritingBefore = document.querySelector('[data-action="set-preview-mode"][data-mode="writing"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-action="set-preview-mode"][data-mode="reading"]').click();
      const modeReadingAfter = document.querySelector('[data-action="set-preview-mode"][data-mode="reading"]')?.getAttribute('aria-pressed');
      const modeWritingAfter = document.querySelector('[data-action="set-preview-mode"][data-mode="writing"]')?.getAttribute('aria-pressed');

      const viewSingleBefore = document.querySelector('[data-action="set-view-mode"][data-view="single"]')?.getAttribute('aria-pressed');
      const viewThreeUpBefore = document.querySelector('[data-action="set-view-mode"][data-view="three-up"]')?.getAttribute('aria-pressed');
      document.querySelector('[data-action="set-view-mode"][data-view="three-up"]').click();
      const viewSingleAfter = document.querySelector('[data-action="set-view-mode"][data-view="single"]')?.getAttribute('aria-pressed');
      const viewThreeUpAfter = document.querySelector('[data-action="set-view-mode"][data-view="three-up"]')?.getAttribute('aria-pressed');

      const pickBtns = [...document.querySelectorAll('[data-action="pick-candidate"]')].map((b) => b.getAttribute('aria-pressed'));
      const previewBtns = [...document.querySelectorAll('[data-action="preview-candidate"]')].map((b) => b.getAttribute('aria-pressed'));

      return {
        invalidTablists,
        modeReadingBefore,
        modeWritingBefore,
        modeReadingAfter,
        modeWritingAfter,
        viewSingleBefore,
        viewThreeUpBefore,
        viewSingleAfter,
        viewThreeUpAfter,
        pickBtns,
        previewBtns,
      };
    })()`);
    assert.equal(qa041StudioAudit.invalidTablists, 0, 'QA-041: /prototypes must have zero invalid [role="tablist"] containers');
    assert.equal(qa041StudioAudit.modeReadingBefore, 'false');
    assert.equal(qa041StudioAudit.modeWritingBefore, 'true');
    assert.equal(qa041StudioAudit.modeReadingAfter, 'true');
    assert.equal(qa041StudioAudit.modeWritingAfter, 'false');
    assert.equal(qa041StudioAudit.viewSingleBefore, 'true');
    assert.equal(qa041StudioAudit.viewThreeUpBefore, 'false');
    assert.equal(qa041StudioAudit.viewSingleAfter, 'false');
    assert.equal(qa041StudioAudit.viewThreeUpAfter, 'true');
    assert.equal(qa041StudioAudit.pickBtns.filter((v) => v === 'true').length, 1);
    assert.ok(qa041StudioAudit.pickBtns.every((v) => v === 'true' || v === 'false'));
    assert.ok(qa041StudioAudit.previewBtns.every((v) => v === 'true' || v === 'false'));

    await browser.evaluate(`document.querySelector('[data-testid="submit-design-selection-btn"]').click()`);
    await browser.waitForSelector('[data-testid="selection-confirmation"]');
    const qa041StudioConfirm = await browser.evaluate(`(() => {
      const el = document.querySelector('[data-testid="selection-confirmation"]');
      return {
        role: el?.getAttribute('role'),
        ariaLive: el?.getAttribute('aria-live'),
      };
    })()`);
    assert.equal(qa041StudioConfirm.role, 'status', 'QA-041: /prototypes selection-confirmation must have role="status"');
    assert.equal(qa041StudioConfirm.ariaLive, 'polite', 'QA-041: /prototypes selection-confirmation must have aria-live="polite"');

    // QA-043: Cross-tab storage sync clears stale writing strokes, teacherOverlayHidden, and reading drafts
    // when switching sessions/sources/resets on the same itemId, while preserving drafts on same-card toggles.
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="app-topbar"]');
    await sleep(100);

    // Start fresh on Grade 1 Writing (g1-01)
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('reset_progress');
      window.__KANJI_APP__.dispatchCommand('select_grade', { grade: 1 });
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'writing' });
    })()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    await sleep(80);

    // 1. Writing same-card preservation (hint, drawer, design, hand, pencil-only, cross-tab hand toggle)
    //    followed by Give Up + Hide Teacher Guide
    const qa043WritingBeforeSync = await browser.evaluate(`(() => {
      const drawStroke = (canvas, pts) => {
        const rect = canvas.getBoundingClientRect();
        const mk = (type, pt) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
        canvas.dispatchEvent(mk('pointerdown', pts[0]));
        for (let i = 1; i < pts.length; i++) canvas.dispatchEvent(mk('pointermove', pts[i]));
        canvas.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
      };
      const canvases = [...document.querySelectorAll('canvas[data-canvas-index]')];
      for (const c of canvases) {
        drawStroke(c, [{ x: 20, y: 20 }, { x: 80, y: 80 }]);
      }

      // Same-tab toggles must preserve drawn strokes
      document.querySelector('[data-testid="hint-btn"]').click();
      document.querySelector('[data-testid="learning-bank-toggle"]').click();
      document.querySelector('[data-testid="close-learning-bank-btn"]').click();
      document.querySelector('[data-testid="pencil-only-toggle"]').click();
      document.querySelector('[data-testid="pencil-only-toggle"]').click();
      document.querySelector('[data-testid="design-switch-A"]').click();
      document.querySelector('[data-testid="design-switch-B"]').click();
      const strokesAfterSameTabToggles = window.__KANJI_APP__.getPads().map((p) => p.getStrokeCount());
      const checkDisabledAfterSameTabToggles = document.querySelector('[data-testid="check-writing-btn"]').disabled;

      // Cross-tab same-card preference update (handPreference left) must preserve strokes
      const STATE_KEY = 'jyouyou_kanji_learner.state.v1';
      const savedNow = JSON.parse(window.localStorage.getItem(STATE_KEY));
      const crossTabSameCard = { ...savedNow, handPreference: 'left' };
      const rawSameCard = JSON.stringify(crossTabSameCard);
      window.localStorage.setItem(STATE_KEY, rawSameCard);
      window.dispatchEvent(new StorageEvent('storage', {
        key: STATE_KEY,
        newValue: rawSameCard,
        storageArea: window.localStorage,
      }));
      const strokesAfterCrossTabPref = window.__KANJI_APP__.getPads().map((p) => p.getStrokeCount());

      // Now Give Up and hide teacher guide
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      document.querySelector('[data-testid="trace-ghost-toggle"]').click();
      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        strokesAfterSameTabToggles,
        checkDisabledAfterSameTabToggles,
        strokesAfterCrossTabPref,
        tracePressedBeforeSync: document.querySelector('[data-testid="trace-ghost-toggle"]')?.getAttribute('aria-pressed'),
        rawStateAfterGiveUp: window.localStorage.getItem(STATE_KEY),
      };
    })()`);
    assert.ok(
      qa043WritingBeforeSync.strokesAfterSameTabToggles.every((n) => n > 0),
      'QA-043: Same-card hint/drawer/pencil/design toggles must preserve writing strokes'
    );
    assert.equal(qa043WritingBeforeSync.checkDisabledAfterSameTabToggles, false);
    assert.ok(
      qa043WritingBeforeSync.strokesAfterCrossTabPref.every((n) => n > 0),
      'QA-043: Cross-tab same-card preference sync must preserve writing strokes'
    );
    assert.equal(qa043WritingBeforeSync.tracePressedBeforeSync, 'false');

    // Scenario 1: Tab 2 launches Reinforcement Writing Bank on the SAME itemId (g1-01)
    const tab2WritingReinf = applyCommand(
      JSON.parse(qa043WritingBeforeSync.rawStateAfterGiveUp),
      'start_reinforcement',
      { mode: 'writing', scope: 'all' }
    );
    const qa043WritingAfterReinfSync = await browser.evaluate(`((rawReinf) => {
      const STATE_KEY = 'jyouyou_kanji_learner.state.v1';
      window.localStorage.setItem(STATE_KEY, rawReinf);
      window.dispatchEvent(new StorageEvent('storage', {
        key: STATE_KEY,
        newValue: rawReinf,
        storageArea: window.localStorage,
      }));
      const state = window.__KANJI_APP__.getState();
      const padStrokeCounts = window.__KANJI_APP__.getPads().map((p) => p.getStrokeCount());
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]');
      const counterTexts = [...document.querySelectorAll('[data-stroke-counter]')].map((el) => el.textContent.trim());
      // Tap Give Up on the fresh reinforcement card to verify teacherOverlayHidden was reset (default visible)
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      const tracePressedAfterFreshGiveUp = document.querySelector('[data-testid="trace-ghost-toggle"]')?.getAttribute('aria-pressed');
      return {
        source: state.sessionProgress.source,
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        padStrokeCounts,
        checkDisabled: checkBtn.disabled,
        checkAriaDisabled: checkBtn.getAttribute('aria-disabled'),
        counterTexts,
        tracePressedAfterFreshGiveUp,
      };
    })(${JSON.stringify(JSON.stringify(tab2WritingReinf))})`);
    assert.equal(qa043WritingAfterReinfSync.source, 'reinforcement');
    assert.equal(qa043WritingAfterReinfSync.itemId, qa043WritingBeforeSync.itemId);
    assert.equal(qa043WritingAfterReinfSync.status, 'pending');
    assert.ok(
      qa043WritingAfterReinfSync.padStrokeCounts.every((n) => n === 0),
      `QA-043 Scenario 1: Cross-tab reinforcement writing sync must clear stale strokes (got ${JSON.stringify(qa043WritingAfterReinfSync.padStrokeCounts)})`
    );
    assert.equal(qa043WritingAfterReinfSync.checkDisabled, true, 'QA-043 Scenario 1: Check My Kanji must be disabled on fresh reinforcement card');
    assert.equal(qa043WritingAfterReinfSync.checkAriaDisabled, 'true');
    assert.ok(qa043WritingAfterReinfSync.counterTexts.every((t) => t === '0かく'));
    assert.equal(
      qa043WritingAfterReinfSync.tracePressedAfterFreshGiveUp,
      'true',
      'QA-043 Scenario 1: teacherOverlayHidden must reset on fresh reinforcement card'
    );

    // Scenario 3 (Writing reset_progress on same curriculum g1-01): Give Up + strokes + Hide Teacher Guide -> cross-tab reset_progress
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('start_session', { source: 'curriculum', grade: 1, mode: 'writing' });
      const drawStroke = (canvas, pts) => {
        const rect = canvas.getBoundingClientRect();
        const mk = (type, pt) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
        canvas.dispatchEvent(mk('pointerdown', pts[0]));
        for (let i = 1; i < pts.length; i++) canvas.dispatchEvent(mk('pointermove', pts[i]));
        canvas.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
      };
      for (const c of document.querySelectorAll('canvas[data-canvas-index]')) {
        drawStroke(c, [{ x: 25, y: 25 }, { x: 75, y: 75 }]);
      }
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      document.querySelector('[data-testid="trace-ghost-toggle"]').click();
    })()`);
    const tab2WritingReset = createInitialAppState({ grade: 1, mode: 'writing', activeView: 'study' });
    const qa043WritingAfterReset = await browser.evaluate(`((rawReset) => {
      const STATE_KEY = 'jyouyou_kanji_learner.state.v1';
      window.localStorage.setItem(STATE_KEY, rawReset);
      window.dispatchEvent(new StorageEvent('storage', {
        key: STATE_KEY,
        newValue: rawReset,
        storageArea: window.localStorage,
      }));
      const state = window.__KANJI_APP__.getState();
      const padStrokeCounts = window.__KANJI_APP__.getPads().map((p) => p.getStrokeCount());
      const checkDisabled = document.querySelector('[data-testid="check-writing-btn"]').disabled;
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
      const tracePressedAfterResetGiveUp = document.querySelector('[data-testid="trace-ghost-toggle"]')?.getAttribute('aria-pressed');
      return {
        source: state.sessionProgress.source,
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        padStrokeCounts,
        checkDisabled,
        tracePressedAfterResetGiveUp,
      };
    })(${JSON.stringify(JSON.stringify(tab2WritingReset))})`);
    assert.equal(qa043WritingAfterReset.source, 'curriculum');
    assert.equal(qa043WritingAfterReset.itemId, qa043WritingBeforeSync.itemId);
    assert.equal(qa043WritingAfterReset.status, 'pending');
    assert.ok(
      qa043WritingAfterReset.padStrokeCounts.every((n) => n === 0),
      'QA-043 Scenario 3: Cross-tab reset_progress must clear stale writing strokes'
    );
    assert.equal(qa043WritingAfterReset.checkDisabled, true);
    assert.equal(
      qa043WritingAfterReset.tracePressedAfterResetGiveUp,
      'true',
      'QA-043 Scenario 3: Cross-tab reset_progress must reset teacherOverlayHidden'
    );

    // Scenario 2 (Reading): Same-card draft preservation + cross-tab Reading Hint+draft -> Reinforcement Bank g1-01
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('reset_progress');
      window.__KANJI_APP__.dispatchCommand('select_grade', { grade: 1 });
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'reading' });
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(80);

    const qa043ReadingBeforeSync = await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'stale-draft';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      // Same-card English Hint, 4-Choice Hint, Learning Bank drawer, and cross-tab design update must preserve draft
      document.querySelector('[data-testid="hint-btn"]').click();
      document.querySelector('[data-testid="choice-hint-btn"]').click();
      document.querySelector('[data-testid="learning-bank-toggle"]').click();
      document.querySelector('[data-testid="close-learning-bank-btn"]').click();
      const draftAfterSameTabToggles = document.querySelector('[data-testid="reading-text-input"]').value;

      const STATE_KEY = 'jyouyou_kanji_learner.state.v1';
      const savedNow = JSON.parse(window.localStorage.getItem(STATE_KEY));
      const rawDesignSync = JSON.stringify({ ...savedNow, designCandidate: 'kokugo-notebook' });
      window.localStorage.setItem(STATE_KEY, rawDesignSync);
      window.dispatchEvent(new StorageEvent('storage', {
        key: STATE_KEY,
        newValue: rawDesignSync,
        storageArea: window.localStorage,
      }));
      const draftAfterCrossTabDesign = document.querySelector('[data-testid="reading-text-input"]').value;

      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        draftAfterSameTabToggles,
        draftAfterCrossTabDesign,
        rawStateAfterHint: window.localStorage.getItem(STATE_KEY),
      };
    })()`);
    assert.equal(
      qa043ReadingBeforeSync.draftAfterSameTabToggles,
      'stale-draft',
      'QA-043: Same-card hint/4-choice/drawer toggles must preserve typed reading draft'
    );
    assert.equal(
      qa043ReadingBeforeSync.draftAfterCrossTabDesign,
      'stale-draft',
      'QA-043: Cross-tab same-card design sync must preserve typed reading draft'
    );

    // Tab 2 launches Reinforcement Reading Bank on the SAME itemId (g1-01)
    const tab2ReadingReinf = applyCommand(
      JSON.parse(qa043ReadingBeforeSync.rawStateAfterHint),
      'start_reinforcement',
      { mode: 'reading', scope: 'all' }
    );
    const qa043ReadingAfterReinfSync = await browser.evaluate(`((rawReinf) => {
      const STATE_KEY = 'jyouyou_kanji_learner.state.v1';
      window.localStorage.setItem(STATE_KEY, rawReinf);
      window.dispatchEvent(new StorageEvent('storage', {
        key: STATE_KEY,
        newValue: rawReinf,
        storageArea: window.localStorage,
      }));
      const state = window.__KANJI_APP__.getState();
      return {
        source: state.sessionProgress.source,
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        inputValue: document.querySelector('[data-testid="reading-text-input"]')?.value,
      };
    })(${JSON.stringify(JSON.stringify(tab2ReadingReinf))})`);
    assert.equal(qa043ReadingAfterReinfSync.source, 'reinforcement');
    assert.equal(qa043ReadingAfterReinfSync.itemId, qa043ReadingBeforeSync.itemId);
    assert.equal(qa043ReadingAfterReinfSync.status, 'pending');
    assert.equal(
      qa043ReadingAfterReinfSync.inputValue,
      '',
      'QA-043 Scenario 2: Cross-tab reinforcement reading sync must clear stale reading draft'
    );

    // Scenario 3 (Reading localStorage.clear() on same curriculum g1-01 with draft + Hint)
    const qa043ReadingAfterClear = await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('start_session', { source: 'curriculum', grade: 1, mode: 'reading' });
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'draft-before-clear';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="hint-btn"]').click();
      const draftBeforeClear = document.querySelector('[data-testid="reading-text-input"]').value;

      // Simulate another tab calling localStorage.clear()
      window.localStorage.clear();
      window.dispatchEvent(new StorageEvent('storage', {
        key: null,
        newValue: null,
        storageArea: window.localStorage,
      }));
      // Re-enter Study from the reset Home screen to verify stale reading draft was cleared
      const startAfterClear = document.querySelector('[data-testid="home-start-session-btn"]');
      const resetToHome = Boolean(document.querySelector('[data-testid="home-screen"]'));
      if (startAfterClear && !startAfterClear.disabled) startAfterClear.click();
      const state = window.__KANJI_APP__.getState();
      return {
        draftBeforeClear,
        resetToHome,
        source: state.sessionProgress.source,
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        hintVisible: state.card.hint.visible,
        inputAfterClear: document.querySelector('[data-testid="reading-text-input"]')?.value,
      };
    })()`);
    assert.equal(qa043ReadingAfterClear.draftBeforeClear, 'draft-before-clear');
    assert.equal(qa043ReadingAfterClear.resetToHome, true);
    assert.equal(qa043ReadingAfterClear.source, 'curriculum');
    assert.equal(qa043ReadingAfterClear.itemId, qa043ReadingBeforeSync.itemId);
    assert.equal(qa043ReadingAfterClear.status, 'pending');
    assert.equal(qa043ReadingAfterClear.hintVisible, false);
    assert.equal(
      qa043ReadingAfterClear.inputAfterClear,
      '',
      'QA-043 Scenario 3: Cross-tab localStorage.clear() must clear stale reading draft'
    );

    // QA-044: Resting pointerdown (without pointermove/pointerup) on Box 1 + Hint re-render
    // must NOT trap a 1-point stroke or enable Check My Kanji prematurely; completing Box 1 then grades cleanly!
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('reset_progress');
      window.__KANJI_APP__.dispatchCommand('select_grade', { grade: 1 });
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'writing' });
    })()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-1"]');
    await sleep(80);

    const qa044Audit = await browser.evaluate(`(() => {
      const mkEvent = (canvas, type, pt, pointerId = 1) => {
        const rect = canvas.getBoundingClientRect();
        return new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId,
          pointerType: 'pen',
          pressure: 0.65,
          button: 0,
          clientX: rect.left + (pt.x / 100) * rect.width,
          clientY: rect.top + (pt.y / 100) * rect.height,
        });
      };

      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]');
      const c1 = document.querySelector('[data-testid="kanji-canvas-1"]');
      const checkBtn = document.querySelector('[data-testid="check-writing-btn"]');

      // Draw a completed stroke on Box 0
      c0.dispatchEvent(mkEvent(c0, 'pointerdown', { x: 20, y: 25 }, 1));
      c0.dispatchEvent(mkEvent(c0, 'pointermove', { x: 80, y: 25 }, 1));
      c0.dispatchEvent(mkEvent(c0, 'pointerup', { x: 80, y: 25 }, 1));

      // Rest Apple Pencil on Box 1 (pointerdown ONLY, no pointermove/pointerup)
      c1.dispatchEvent(mkEvent(c1, 'pointerdown', { x: 50, y: 50 }, 2));
      const beforeHint = {
        box0Counter: document.querySelector('[data-stroke-counter="0"]')?.textContent?.trim(),
        box1Counter: document.querySelector('[data-stroke-counter="1"]')?.textContent?.trim(),
        pad1Count: window.__KANJI_APP__.getPads()[1]?.getStrokeCount(),
        checkDisabled: checkBtn.disabled,
      };

      // Tap Hint with other hand while pen is still resting down -> triggers full re-render
      document.querySelector('[data-testid="hint-btn"]').click();
      const afterHint = {
        hintVisible: Boolean(document.querySelector('[data-testid="english-hint-panel"]')),
        box0Counter: document.querySelector('[data-stroke-counter="0"]')?.textContent?.trim(),
        box1Counter: document.querySelector('[data-stroke-counter="1"]')?.textContent?.trim(),
        pad0Count: window.__KANJI_APP__.getPads()[0]?.getStrokeCount(),
        pad1Count: window.__KANJI_APP__.getPads()[1]?.getStrokeCount(),
        pad1NormalizedLen: window.__KANJI_APP__.getPads()[1]?.getNormalizedStrokes().length,
        checkDisabled: document.querySelector('[data-testid="check-writing-btn"]').disabled,
      };

      // Now complete a real stroke on the re-mounted Box 1 -> Check enables and grades cleanly!
      const c1After = document.querySelector('[data-testid="kanji-canvas-1"]');
      c1After.dispatchEvent(mkEvent(c1After, 'pointerdown', { x: 25, y: 40 }, 3));
      c1After.dispatchEvent(mkEvent(c1After, 'pointermove', { x: 75, y: 40 }, 3));
      const checkDisabledMidMove = document.querySelector('[data-testid="check-writing-btn"]').disabled;
      c1After.dispatchEvent(mkEvent(c1After, 'pointerup', { x: 75, y: 40 }, 3));

      const checkDisabledAfterComplete = document.querySelector('[data-testid="check-writing-btn"]').disabled;
      document.querySelector('[data-testid="check-writing-btn"]').click();

      const stateAfterCheck = window.__KANJI_APP__.getState();
      return {
        beforeHint,
        afterHint,
        checkDisabledMidMove,
        checkDisabledAfterComplete,
        feedbackEn: stateAfterCheck.card.attempt.feedbackEn,
        boxEvalCount: document.querySelectorAll('[data-testid^="box-eval-"]').length,
        box1UserStrokeCount: stateAfterCheck.card.writingExercise.boxes[1]?.evaluation?.userStrokeCount ?? null,
      };
    })()`);

    assert.equal(qa044Audit.beforeHint.box0Counter, '1かく');
    assert.equal(qa044Audit.beforeHint.box1Counter, '0かく', 'QA-044: Resting pointerdown must not increment Box 1 stroke counter');
    assert.equal(qa044Audit.beforeHint.pad1Count, 0);
    assert.equal(qa044Audit.beforeHint.checkDisabled, true, 'QA-044: Resting pointerdown must not enable Check My Kanji');

    assert.equal(qa044Audit.afterHint.hintVisible, true);
    assert.equal(qa044Audit.afterHint.box0Counter, '1かく', 'QA-044: Completed Box 0 stroke must survive Hint re-render');
    assert.equal(qa044Audit.afterHint.box1Counter, '0かく', 'QA-044: Mid-stroke Hint re-render must leave Box 1 at 0 strokes');
    assert.equal(qa044Audit.afterHint.pad0Count, 1);
    assert.equal(qa044Audit.afterHint.pad1Count, 0);
    assert.equal(qa044Audit.afterHint.pad1NormalizedLen, 0);
    assert.equal(qa044Audit.afterHint.checkDisabled, true, 'QA-044: Check My Kanji must remain disabled after Hint re-render');

    assert.equal(qa044Audit.checkDisabledMidMove, false, 'QA-044: Check My Kanji must enable immediately on 2nd point (pointermove)');
    assert.equal(qa044Audit.checkDisabledAfterComplete, false);
    assert.doesNotMatch(
      qa044Audit.feedbackEn || '',
      /Draw in every character box before checking/i,
      'QA-044: Completing Box 1 after Hint re-render must grade cleanly without empty-box error'
    );
    assert.equal(qa044Audit.boxEvalCount, 2, 'QA-044: Both boxes must receive grading badges');
    assert.equal(qa044Audit.box1UserStrokeCount, 1);

    // QA-045: On iPad Landscape (1024x768, scrollY = 0), ALL 3 designs (kokugo-notebook,
    // pencil-workbench, bento-garden) must keep .curriculum-bar on 1 single row AND keep
    // 1-box (友), 2-box (学校), and 3-box (図書館) square 4x4 writing canvases + Check My Kanji
    // cleanly above the 768px fold with zero overflow, zero overlap, and >= 44x44px touch targets!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('reset_progress');
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'writing' });
    })()`);
    await sleep(120);

    const qa045Designs = ['kokugo-notebook', 'pencil-workbench', 'bento-garden'];
    const qa045Cases = [
      { label: '2-box (学校)', grade: 1, skips: 0, expectedBoxes: 2, expectedVocab: '学校' },
      { label: '3-box (図書館)', grade: 3, skips: 0, expectedBoxes: 3, expectedVocab: '図書館' },
      { label: '1-box (友)', grade: 2, skips: 5, expectedBoxes: 1, expectedVocab: '友' },
    ];

    for (const designSlug of qa045Designs) {
      await browser.evaluate(
        `window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: ${JSON.stringify(designSlug)} })`
      );
      await browser.waitForSelector(`body[data-design="${designSlug}"]`);

      for (const testCase of qa045Cases) {
        await browser.evaluate(`(() => {
          window.__KANJI_APP__.dispatchCommand('start_session', { source: 'curriculum', grade: ${testCase.grade}, mode: 'writing' });
          for (let i = 0; i < ${testCase.skips}; i += 1) {
            window.__KANJI_APP__.dispatchCommand('skip_item');
          }
          window.scrollTo(0, 0);
        })()`);
        await browser.waitForSelector(`[data-testid="kanji-canvas-${testCase.expectedBoxes - 1}"]`);
        await sleep(100);

        const qa045Audit = await browser.evaluate(`(() => {
          window.scrollTo(0, 0);
          const currBar = document.querySelector('.curriculum-bar');
          const currControls = [...currBar.querySelectorAll('.current-grade-pill, .parent-settings-btn, .mode-btn')];
          const currRects = currControls.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: el.textContent.trim().replace(/\\s+/g, ' '),
              top: r.top,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
              clipped: el.scrollWidth > el.clientWidth + 1,
            };
          });
          const currRowSpan = Math.max(...currRects.map((r) => r.bottom)) - Math.min(...currRects.map((r) => r.top));

          const frames = [...document.querySelectorAll('.kanji-canvas-frame')].map((el, idx) => {
            const r = el.getBoundingClientRect();
            return {
              idx,
              width: Math.round(r.width * 100) / 100,
              height: Math.round(r.height * 100) / 100,
              top: Math.round(r.top * 100) / 100,
              bottom: Math.round(r.bottom * 100) / 100,
            };
          });

          const checkBtn = document.querySelector('[data-testid="check-writing-btn"]');
          const checkRect = checkBtn.getBoundingClientRect();
          const canvasPane = document.querySelector('[data-testid="writing-canvas-pane"]');

          const visibleButtons = [...document.querySelectorAll('button, a.studio-link')].filter((el) => {
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
          });
          const undersizedButtons = visibleButtons
            .map((el) => {
              const r = el.getBoundingClientRect();
              return {
                text: el.textContent.trim().replace(/\\s+/g, ' '),
                testId: el.dataset.testid || null,
                width: Math.round(r.width * 100) / 100,
                height: Math.round(r.height * 100) / 100,
              };
            })
            .filter((b) => b.width < 44 || b.height < 44);

          const overlappingButtons = [];
          for (let i = 0; i < visibleButtons.length; i += 1) {
            const a = visibleButtons[i].getBoundingClientRect();
            for (let j = i + 1; j < visibleButtons.length; j += 1) {
              const b = visibleButtons[j].getBoundingClientRect();
              const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapX > 0.5 && overlapY > 0.5) {
                overlappingButtons.push({
                  a: visibleButtons[i].textContent.trim().replace(/\\s+/g, ' '),
                  b: visibleButtons[j].textContent.trim().replace(/\\s+/g, ' '),
                });
              }
            }
          }

          return {
            design: document.body.dataset.design,
            vocab: window.__KANJI_APP__.getState().card.vocab,
            currRowSpan: Math.round(currRowSpan * 100) / 100,
            clippedCurrControls: currRects.filter((c) => c.clipped),
            frames,
            checkBtn: {
              width: Math.round(checkRect.width * 100) / 100,
              height: Math.round(checkRect.height * 100) / 100,
              bottom: Math.round(checkRect.bottom * 100) / 100,
            },
            docScrollWidth: document.documentElement.scrollWidth,
            docClientWidth: document.documentElement.clientWidth,
            paneScrollWidth: canvasPane.scrollWidth,
            paneClientWidth: canvasPane.clientWidth,
            undersizedButtons,
            overlappingButtons,
          };
        })()`);

        const ctx = `QA-045 [${designSlug} · ${testCase.label} @ 1024x768]`;
        assert.equal(qa045Audit.design, designSlug, `${ctx}: Active design must match`);
        assert.equal(qa045Audit.vocab, testCase.expectedVocab, `${ctx}: Expected vocab ${testCase.expectedVocab}`);
        assert.ok(
          qa045Audit.currRowSpan <= 60,
          `${ctx}: .curriculum-bar must fit on 1 row (max(bottom)-min(top)=${qa045Audit.currRowSpan}px)`
        );
        assert.deepEqual(
          qa045Audit.clippedCurrControls,
          [],
          `${ctx}: .curriculum-bar controls must not clip text`
        );
        assert.equal(
          qa045Audit.frames.length,
          testCase.expectedBoxes,
          `${ctx}: Expected ${testCase.expectedBoxes} writing canvas frames`
        );
        for (const frame of qa045Audit.frames) {
          assert.ok(
            Math.abs(frame.width - frame.height) <= 1,
            `${ctx}: Canvas frame ${frame.idx} must be strictly square (${frame.width}x${frame.height})`
          );
          assert.ok(
            frame.width >= 120 && frame.height >= 120,
            `${ctx}: Canvas frame ${frame.idx} must be >= 120px (${frame.width}x${frame.height})`
          );
          assert.ok(
            frame.bottom <= 768,
            `${ctx}: Canvas frame ${frame.idx} must fit above 768px fold (bottom=${frame.bottom})`
          );
        }
        assert.ok(
          qa045Audit.checkBtn.bottom <= 768,
          `${ctx}: Check My Kanji must fit above 768px fold (bottom=${qa045Audit.checkBtn.bottom})`
        );
        assert.ok(
          qa045Audit.checkBtn.height >= 44 && qa045Audit.checkBtn.width >= 44,
          `${ctx}: Check My Kanji must be >= 44x44px (${qa045Audit.checkBtn.width}x${qa045Audit.checkBtn.height})`
        );
        assert.ok(
          qa045Audit.docScrollWidth <= qa045Audit.docClientWidth,
          `${ctx}: Document must have zero horizontal overflow (${qa045Audit.docScrollWidth} > ${qa045Audit.docClientWidth})`
        );
        assert.ok(
          qa045Audit.paneScrollWidth <= qa045Audit.paneClientWidth,
          `${ctx}: Canvas pane must have zero horizontal overflow (${qa045Audit.paneScrollWidth} > ${qa045Audit.paneClientWidth})`
        );
        assert.deepEqual(
          qa045Audit.undersizedButtons,
          [],
          `${ctx}: All visible interactive controls must remain >= 44x44px`
        );
        assert.deepEqual(
          qa045Audit.overlappingButtons,
          [],
          `${ctx}: Visible interactive controls must not overlap`
        );
      }
    }

    // Verify Desktop 1280x920 preserves stacked layout for kokugo-notebook & bento-garden
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(120);

    for (const stackedDesign of ['kokugo-notebook', 'bento-garden']) {
      await browser.evaluate(
        `window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: ${JSON.stringify(stackedDesign)} })`
      );
      await browser.waitForSelector(`body[data-design="${stackedDesign}"]`);
      await sleep(80);
      const desktopStack = await browser.evaluate(`(() => {
        const prompt = document.querySelector('[data-testid="writing-prompt-pane"]').getBoundingClientRect();
        const canvas = document.querySelector('[data-testid="writing-canvas-pane"]').getBoundingClientRect();
        return {
          promptBottom: prompt.bottom,
          canvasTop: canvas.top,
          leftDiff: Math.abs(prompt.left - canvas.left),
        };
      })()`);
      assert.ok(
        desktopStack.promptBottom <= desktopStack.canvasTop + 1 && desktopStack.leftDiff <= 1,
        `QA-045: Desktop 1280x920 must preserve stacked layout for ${stackedDesign} (${JSON.stringify(desktopStack)})`
      );
    }

    // QA-046: WCAG 2.1 SC 1.4.11 (>= 3.0:1) form input/select/textarea/radio-card border contrast
    // AND SC 1.4.3 (>= 4.5:1) .romaji-preview-arrow & .romaji-preview-kana text contrast across
    // all 3 themes (kokugo-notebook, pencil-workbench, bento-garden) and /prototypes.
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('reset_progress');
      window.__KANJI_APP__.dispatchCommand('select_grade', { grade: 1 });
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'reading' });
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(80);

    const qa046Themes = ['kokugo-notebook', 'pencil-workbench', 'bento-garden'];
    for (const themeSlug of qa046Themes) {
      await browser.evaluate(`(() => {
        window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: ${JSON.stringify(themeSlug)} });
      })()`);
      await browser.waitForSelector(`body[data-design="${themeSlug}"]`);
      await browser.waitForSelector('[data-testid="reading-text-input"]');
      await sleep(80);

      const qa046AppAudit = await browser.evaluate(`(() => {
        const input = document.querySelector('[data-testid="reading-text-input"]');
        input.blur();
        input.value = 'gakkou';
        input.dispatchEvent(new Event('input', { bubbles: true }));

        const parseRgba = (str) => {
          const m = String(str).match(/rgba?\\(\\s*([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\s*\\)/);
          if (!m) return [0, 0, 0, 0];
          return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
        };
        const blend = (fg, bg, alpha) => [
          fg[0] * alpha + bg[0] * (1 - alpha),
          fg[1] * alpha + bg[1] * (1 - alpha),
          fg[2] * alpha + bg[2] * (1 - alpha),
        ];
        const relLum = ([r, g, b]) => {
          const lin = [r, g, b].map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
        };
        const ratioOf = (c1, c2) => {
          const l1 = relLum(c1);
          const l2 = relLum(c2);
          return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
        };
        const effectiveBg = (el) => {
          const chain = [];
          for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) chain.push(cur);
          chain.reverse();
          let bg = [255, 255, 255];
          let cumOp = 1;
          for (const node of chain) {
            const cs = getComputedStyle(node);
            const op = Number.parseFloat(cs.opacity);
            cumOp *= Number.isFinite(op) ? op : 1;
            const [r, g, b, a] = parseRgba(cs.backgroundColor);
            if (a * cumOp > 0) bg = blend([r, g, b], bg, a * cumOp);
          }
          return bg;
        };
        const fmt = (rgb) => 'rgb(' + rgb.map((v) => Math.round(v)).join(', ') + ')';

        const inputStyle = getComputedStyle(input);
        const [br, bg, bb, ba] = parseRgba(inputStyle.borderTopColor);
        const inputOwnBg = effectiveBg(input);
        const cardBg = effectiveBg(input.closest('.card'));
        const effBorderOnOwn = blend([br, bg, bb], inputOwnBg, ba);
        const effBorderOnCard = blend([br, bg, bb], cardBg, ba);

        const preview = document.querySelector('[data-testid="romaji-preview"]');
        const arrow = document.querySelector('.romaji-preview-arrow');
        const kana = document.querySelector('[data-testid="romaji-preview-kana"]');
        const previewBg = effectiveBg(preview);
        const [ar, ag, ab, aa] = parseRgba(getComputedStyle(arrow).color);
        const [kr, kg, kb, ka] = parseRgba(getComputedStyle(kana).color);

        return {
          design: document.body.dataset.design,
          previewVisible: Boolean(preview && !preview.hidden && getComputedStyle(preview).display !== 'none'),
          inputBorder: {
            color: inputStyle.borderTopColor,
            ownBg: fmt(inputOwnBg),
            cardBg: fmt(cardBg),
            ratioOwn: ratioOf(effBorderOnOwn, inputOwnBg),
            ratioCard: ratioOf(effBorderOnCard, cardBg),
          },
          romajiArrow: {
            color: getComputedStyle(arrow).color,
            bg: fmt(previewBg),
            ratio: ratioOf(blend([ar, ag, ab], previewBg, aa), previewBg),
          },
          romajiKana: {
            color: getComputedStyle(kana).color,
            bg: fmt(previewBg),
            ratio: ratioOf(blend([kr, kg, kb], previewBg, ka), previewBg),
          },
        };
      })()`);

      assert.equal(qa046AppAudit.design, themeSlug);
      assert.equal(qa046AppAudit.previewVisible, true, `QA-046 (${themeSlug}): .romaji-preview must be visible after romaji input`);
      assert.ok(
        qa046AppAudit.inputBorder.ratioOwn >= 3.0 && qa046AppAudit.inputBorder.ratioCard >= 3.0,
        `QA-046 (${themeSlug}): [data-testid="reading-text-input"] border must meet WCAG 1.4.11 >= 3.0:1 against own & card bg (got own=${qa046AppAudit.inputBorder.ratioOwn}:1, card=${qa046AppAudit.inputBorder.ratioCard}:1, border=${qa046AppAudit.inputBorder.color})`
      );
      assert.ok(
        qa046AppAudit.romajiArrow.ratio >= 4.5,
        `QA-046 (${themeSlug}): .romaji-preview-arrow must meet WCAG 1.4.3 >= 4.5:1 (got ${qa046AppAudit.romajiArrow.ratio}:1, fg=${qa046AppAudit.romajiArrow.color}, bg=${qa046AppAudit.romajiArrow.bg})`
      );
      assert.ok(
        qa046AppAudit.romajiKana.ratio >= 4.5,
        `QA-046 (${themeSlug}): .romaji-preview-kana must meet WCAG 1.4.3 >= 4.5:1 (got ${qa046AppAudit.romajiKana.ratio}:1, fg=${qa046AppAudit.romajiKana.color}, bg=${qa046AppAudit.romajiKana.bg})`
      );
    }

    // Navigate to /prototypes and assert WCAG 2.1 SC 1.4.11 (>= 3.0:1) on select, textarea, and radio-card borders
    await browser.send('Page.navigate', { url: `${baseUrl}/prototypes` });
    await browser.waitForSelector('select#preview-grade-select');
    await browser.waitForSelector('textarea#design-notes');
    await browser.waitForSelector('.radio-card');
    await sleep(100);

    const qa046ProtoAudit = await browser.evaluate(`(() => {
      const parseRgba = (str) => {
        const m = String(str).match(/rgba?\\(\\s*([\\d.]+),\\s*([\\d.]+),\\s*([\\d.]+)(?:,\\s*([\\d.]+))?\\s*\\)/);
        if (!m) return [0, 0, 0, 0];
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
      };
      const blend = (fg, bg, alpha) => [
        fg[0] * alpha + bg[0] * (1 - alpha),
        fg[1] * alpha + bg[1] * (1 - alpha),
        fg[2] * alpha + bg[2] * (1 - alpha),
      ];
      const relLum = ([r, g, b]) => {
        const lin = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
      };
      const ratioOf = (c1, c2) => {
        const l1 = relLum(c1);
        const l2 = relLum(c2);
        return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
      };
      const effectiveBg = (el) => {
        const chain = [];
        for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) chain.push(cur);
        chain.reverse();
        let bg = [255, 255, 255];
        let cumOp = 1;
        for (const node of chain) {
          const cs = getComputedStyle(node);
          const op = Number.parseFloat(cs.opacity);
          cumOp *= Number.isFinite(op) ? op : 1;
          const [r, g, b, a] = parseRgba(cs.backgroundColor);
          if (a * cumOp > 0) bg = blend([r, g, b], bg, a * cumOp);
        }
        return bg;
      };
      const adjacentBgs = (el) => {
        const parent = el.parentElement;
        const bgs = [effectiveBg(parent), effectiveBg(document.body)];
        for (let cur = parent; cur && cur.nodeType === 1; cur = cur.parentElement) {
          const bgImg = getComputedStyle(cur).backgroundImage;
          if (bgImg && bgImg.includes('gradient')) {
            const matches = bgImg.match(/rgba?\\([^)]+\\)/g) || [];
            for (const m of matches) {
              const [r, g, b, a] = parseRgba(m);
              if (a > 0) bgs.push(blend([r, g, b], effectiveBg(cur), a));
            }
          }
        }
        return bgs;
      };
      const measureControl = (el) => {
        const cs = getComputedStyle(el);
        const [br, bg, bb, ba] = parseRgba(cs.borderTopColor);
        const ownBg = effectiveBg(el);
        const ownRatio = ratioOf(blend([br, bg, bb], ownBg, ba), ownBg);
        const adjRatios = adjacentBgs(el).map((abg) => ratioOf(blend([br, bg, bb], abg, ba), abg));
        return {
          borderColor: cs.borderTopColor,
          ownRatio,
          minAdjacentRatio: Math.min(...adjRatios),
        };
      };

      const selectEl = document.querySelector('select#preview-grade-select');
      const notesEl = document.querySelector('textarea#design-notes');
      const radioCards = [...document.querySelectorAll('.radio-card')];
      return {
        select: measureControl(selectEl),
        textarea: measureControl(notesEl),
        uncheckedRadios: radioCards.filter((el) => !el.classList.contains('checked')).map(measureControl),
        checkedRadios: radioCards.filter((el) => el.classList.contains('checked')).map(measureControl),
      };
    })()`);

    assert.ok(
      qa046ProtoAudit.select.ownRatio >= 3.0 && qa046ProtoAudit.select.minAdjacentRatio >= 3.0,
      `QA-046 (/prototypes): select#preview-grade-select border must meet WCAG 1.4.11 >= 3.0:1 (got ${JSON.stringify(qa046ProtoAudit.select)})`
    );
    assert.ok(
      qa046ProtoAudit.textarea.ownRatio >= 3.0 && qa046ProtoAudit.textarea.minAdjacentRatio >= 3.0,
      `QA-046 (/prototypes): textarea#design-notes border must meet WCAG 1.4.11 >= 3.0:1 (got ${JSON.stringify(qa046ProtoAudit.textarea)})`
    );
    assert.ok(qa046ProtoAudit.uncheckedRadios.length >= 2, 'QA-046 (/prototypes): Expected >= 2 unchecked .radio-card elements');
    for (const r of qa046ProtoAudit.uncheckedRadios) {
      assert.ok(
        r.ownRatio >= 3.0 && r.minAdjacentRatio >= 3.0,
        `QA-046 (/prototypes): unchecked .radio-card border must meet WCAG 1.4.11 >= 3.0:1 (got ${JSON.stringify(r)})`
      );
    }
    assert.equal(qa046ProtoAudit.checkedRadios.length, 1, 'QA-046 (/prototypes): Expected 1 checked .radio-card element');
    for (const r of qa046ProtoAudit.checkedRadios) {
      assert.ok(
        r.ownRatio >= 3.0 && r.minAdjacentRatio >= 3.0,
        `QA-046 (/prototypes): checked .radio-card border must meet WCAG 1.4.11 >= 3.0:1 (got ${JSON.stringify(r)})`
      );
    }

    // 25. QA-047: Disable Check button until Reading input is non-empty, show non-penalizing bilingual
    //     validation guidance with focus return on blank/whitespace submit, and preserve IME + Enter-to-advance.
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(100);

    // 25a. Fresh Reading card -> Check starts disabled & aria-disabled="true"
    const qa047Fresh = await browser.evaluate(`(() => {
      const btn = document.querySelector('[data-testid="reading-submit-btn"]');
      const input = document.querySelector('[data-testid="reading-text-input"]');
      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        inputValue: input.value,
        disabled: btn.disabled,
        ariaDisabled: btn.getAttribute('aria-disabled'),
        hasFeedback: Boolean(document.querySelector('[data-testid="attempt-feedback"]')),
      };
    })()`);
    assert.equal(qa047Fresh.itemId, 'g1-01');
    assert.equal(qa047Fresh.inputValue, '');
    assert.equal(qa047Fresh.disabled, true, 'QA-047: reading-submit-btn must start disabled on fresh empty Reading card');
    assert.equal(qa047Fresh.ariaDisabled, 'true');
    assert.equal(qa047Fresh.hasFeedback, false);

    // 25b. IME composition Enter (isComposing=true / keyCode=229) on empty input must be ignored
    const qa047ImeIgnored = await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      const k229 = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      Object.defineProperty(k229, 'keyCode', { value: 229 });
      input.dispatchEvent(k229);
      return {
        hasFeedback: Boolean(document.querySelector('[data-testid="attempt-feedback"]')),
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
      };
    })()`);
    assert.equal(qa047ImeIgnored.hasFeedback, false, 'QA-047: IME composition Enter must not trigger validation feedback');
    assert.equal(qa047ImeIgnored.bankCount, '0');

    // 25c. Typing whitespace '   ' keeps Check disabled; pressing Enter shows bilingual guidance, status='pending',
    //      zero Learning Bank penalty, and keeps focus on reading-text-input
    await browser.evaluate(`document.querySelector('[data-testid="reading-text-input"]').focus()`);
    await browser.send('Input.insertText', { text: '   ' });
    await sleep(60);

    const qa047WhitespaceState = await browser.evaluate(`(() => {
      const btn = document.querySelector('[data-testid="reading-submit-btn"]');
      const input = document.querySelector('[data-testid="reading-text-input"]');
      return {
        value: input.value,
        disabled: btn.disabled,
        ariaDisabled: btn.getAttribute('aria-disabled'),
      };
    })()`);
    assert.equal(qa047WhitespaceState.value, '   ');
    assert.equal(qa047WhitespaceState.disabled, true, 'QA-047: Check must remain disabled for whitespace-only input');
    assert.equal(qa047WhitespaceState.ariaDisabled, 'true');

    await pressEnter();
    const qa047AfterWhitespaceEnter = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      const btn = document.querySelector('[data-testid="reading-submit-btn"]');
      const fb = document.querySelector('[data-testid="attempt-feedback"]');
      return {
        status: state.card.attempt.status,
        recordedInBank: state.card.attempt.recordedInBank,
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
        feedbackRole: fb?.getAttribute('role') || null,
        feedbackAriaLive: fb?.getAttribute('aria-live') || null,
        feedbackJa: fb?.querySelector('.feedback-ja')?.textContent?.trim() || '',
        inputFocused: document.activeElement === input,
        inputValue: input.value,
        btnDisabled: btn.disabled,
        btnAriaDisabled: btn.getAttribute('aria-disabled'),
      };
    })()`);
    assert.equal(qa047AfterWhitespaceEnter.status, 'pending', 'QA-047: Blank/whitespace Enter must keep attempt status=pending');
    assert.equal(qa047AfterWhitespaceEnter.recordedInBank, false, 'QA-047: Blank/whitespace Enter must not record in Learning Bank');
    assert.equal(qa047AfterWhitespaceEnter.bankCount, '0');
    assert.equal(qa047AfterWhitespaceEnter.feedbackRole, 'status');
    assert.equal(qa047AfterWhitespaceEnter.feedbackAriaLive, 'polite');
    assert.match(qa047AfterWhitespaceEnter.feedbackJa, /よみかたを/);
    assert.match(qa047AfterWhitespaceEnter.feedbackJa, /チェックしよう！/);
    assert.equal(qa047AfterWhitespaceEnter.inputFocused, true, 'QA-047: Focus must stay on reading-text-input after empty Enter');
    assert.equal(qa047AfterWhitespaceEnter.inputValue, '');
    assert.equal(qa047AfterWhitespaceEnter.btnDisabled, true);
    assert.equal(qa047AfterWhitespaceEnter.btnAriaDisabled, 'true');

    // 25d. Direct reading-form submit while empty (with focus elsewhere) returns focus to reading-text-input without penalty
    const qa047DirectFormSubmit = await browser.evaluate(`(() => {
      document.activeElement?.blur();
      const form = document.querySelector('[data-action="reading-form"]');
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      const state = window.__KANJI_APP__.getState();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      const fb = document.querySelector('[data-testid="attempt-feedback"]');
      return {
        status: state.card.attempt.status,
        bankCount: document.querySelector('[data-testid="learning-bank-count"]').textContent.trim(),
        feedbackJa: fb?.querySelector('.feedback-ja')?.textContent?.trim() || '',
        inputFocused: document.activeElement === input,
      };
    })()`);
    assert.equal(qa047DirectFormSubmit.status, 'pending');
    assert.equal(qa047DirectFormSubmit.bankCount, '0');
    assert.match(qa047DirectFormSubmit.feedbackJa, /よみかたを/);
    assert.match(qa047DirectFormSubmit.feedbackJa, /チェックしよう！/);
    assert.equal(qa047DirectFormSubmit.inputFocused, true, 'QA-047: Empty form submit must return focus to reading-text-input');

    // 25e. Typing 'gakkou' immediately enables Check and stays enabled across Hint, 4-Choice Hint, and Drawer toggle
    await browser.send('Input.insertText', { text: 'gakkou' });
    await sleep(60);

    const qa047EnabledAndPreserved = await browser.evaluate(`(() => {
      const readBtn = () => {
        const btn = document.querySelector('[data-testid="reading-submit-btn"]');
        const inp = document.querySelector('[data-testid="reading-text-input"]');
        return {
          value: inp.value,
          disabled: btn.disabled,
          ariaDisabled: btn.getAttribute('aria-disabled'),
        };
      };
      const afterType = readBtn();

      document.querySelector('[data-testid="hint-btn"]').click();
      const afterEnglishHint = readBtn();

      document.querySelector('[data-testid="choice-hint-btn"]').click();
      const afterChoiceHint = readBtn();

      document.querySelector('[data-testid="learning-bank-toggle"]').click();
      document.querySelector('[data-testid="close-learning-bank-btn"]').click();
      const afterDrawerToggle = readBtn();

      // Clearing back to '' immediately re-disables Check
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const afterClear = readBtn();

      // Replacing with whitespace only also keeps Check disabled
      input.value = '   ';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const afterSpacesOnly = readBtn();

      return {
        afterType,
        afterEnglishHint,
        afterChoiceHint,
        afterDrawerToggle,
        afterClear,
        afterSpacesOnly,
      };
    })()`);
    assert.deepEqual(qa047EnabledAndPreserved.afterType, { value: 'gakkou', disabled: false, ariaDisabled: 'false' });
    assert.deepEqual(qa047EnabledAndPreserved.afterEnglishHint, { value: 'gakkou', disabled: false, ariaDisabled: 'false' });
    assert.deepEqual(qa047EnabledAndPreserved.afterChoiceHint, { value: 'gakkou', disabled: false, ariaDisabled: 'false' });
    assert.deepEqual(qa047EnabledAndPreserved.afterDrawerToggle, { value: 'gakkou', disabled: false, ariaDisabled: 'false' });
    assert.deepEqual(qa047EnabledAndPreserved.afterClear, { value: '', disabled: true, ariaDisabled: 'true' });
    assert.deepEqual(qa047EnabledAndPreserved.afterSpacesOnly, { value: '   ', disabled: true, ariaDisabled: 'true' });

    // 25f. Typing valid answer 'gakkou' and submitting resolves cleanly, consolidates Check into enabled
    //      Next Sentence → inside .reading-input-row (FB-002), and Enter-to-advance moves to g1-02 with
    //      empty input focused and Check disabled again
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.focus();
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await browser.send('Input.insertText', { text: 'gakkou' });
    await sleep(60);
    await pressEnter();

    const qa047AfterValidSubmit = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      const submitBtn = document.querySelector('[data-testid="reading-submit-btn"]');
      const nextBtn = document.querySelector('[data-testid="next-item-btn"]');
      const rowButtons = [...document.querySelectorAll('.reading-input-row button')];
      const actionBarNextBtns = [...document.querySelectorAll('.action-bar [data-testid="next-item-btn"]')];
      return {
        itemId: state.card.itemId,
        status: state.card.attempt.status,
        canAdvance: state.card.attempt.canAdvance,
        hasSubmitBtn: Boolean(submitBtn),
        hasNextBtn: Boolean(nextBtn),
        nextInInputRow: Boolean(nextBtn && nextBtn.closest('.reading-input-row')),
        nextType: nextBtn?.getAttribute('type'),
        nextDisabled: nextBtn?.disabled,
        nextText: nextBtn?.textContent?.trim(),
        rowButtonCount: rowButtons.length,
        actionBarNextCount: actionBarNextBtns.length,
        nextBtnFocused: document.activeElement === nextBtn,
      };
    })()`);
    assert.equal(qa047AfterValidSubmit.itemId, 'g1-01');
    assert.equal(qa047AfterValidSubmit.status, 'correct');
    assert.equal(qa047AfterValidSubmit.canAdvance, true);
    assert.equal(qa047AfterValidSubmit.hasSubmitBtn, false, 'FB-002: reading-submit-btn must be replaced by next-item-btn once resolved');
    assert.equal(qa047AfterValidSubmit.hasNextBtn, true);
    assert.equal(qa047AfterValidSubmit.nextInInputRow, true, 'FB-002: next-item-btn must live inside .reading-input-row');
    assert.equal(qa047AfterValidSubmit.nextType, 'button', 'FB-002: next-item-btn must use type="button" so it never submits the form');
    assert.equal(qa047AfterValidSubmit.nextDisabled, false);
    assert.equal(qa047AfterValidSubmit.nextText, 'つぎの ぶんへ →');
    assert.equal(qa047AfterValidSubmit.rowButtonCount, 1);
    assert.equal(qa047AfterValidSubmit.actionBarNextCount, 0, 'FB-002: action-bar must not render a duplicate next-item-btn');
    assert.equal(qa047AfterValidSubmit.nextBtnFocused, true, 'FB-002: focus should move to the consolidated Next Sentence → button after valid Reading submit');

    await pressEnter();
    const qa047AfterEnterAdvance = await browser.evaluate(`(() => {
      const state = window.__KANJI_APP__.getState();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      const btn = document.querySelector('[data-testid="reading-submit-btn"]');
      return {
        itemId: state.card.itemId,
        inputFocused: document.activeElement === input,
        inputValue: input.value,
        btnDisabled: btn.disabled,
        btnAriaDisabled: btn.getAttribute('aria-disabled'),
      };
    })()`);
    assert.equal(qa047AfterEnterAdvance.itemId, 'g1-02', 'QA-047: Post-resolution Enter-to-advance must remain intact');
    assert.equal(qa047AfterEnterAdvance.inputFocused, true);
    assert.equal(qa047AfterEnterAdvance.inputValue, '');
    assert.equal(qa047AfterEnterAdvance.btnDisabled, true, 'QA-047: Next fresh Reading card must start with Check disabled');
    assert.equal(qa047AfterEnterAdvance.btnAriaDisabled, 'true');

    // 26. In-App Region-Selection Feedback & Autonomous EGM Publish Flow
    // 26a. Verify topbar Feedback trigger stays single-row at 1024x768 with >=44x44 touch target and 0px overflow
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(100);
    const fbTopbar1024 = await browser.evaluate(`(() => {
      const topbar = document.querySelector('[data-testid="app-topbar"]');
      const btn = document.querySelector('[data-testid="feedback-trigger-btn"]');
      const tRect = topbar.getBoundingClientRect();
      const bRect = btn.getBoundingClientRect();
      return {
        topbarHeight: Math.round(tRect.height),
        btnWidth: Math.round(bRect.width),
        btnHeight: Math.round(bRect.height),
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })()`);
    assert.ok(fbTopbar1024.topbarHeight <= 62, `Feedback button should keep 1024px topbar single-row, got ${fbTopbar1024.topbarHeight}px`);
    assert.ok(fbTopbar1024.btnWidth >= 44 && fbTopbar1024.btnHeight >= 44, `Feedback trigger must be >=44x44, got ${fbTopbar1024.btnWidth}x${fbTopbar1024.btnHeight}`);
    assert.equal(fbTopbar1024.docOverflow, false, 'Topbar with Feedback button must have 0px horizontal overflow at 1024x768');

    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(80);

    // 26b. Type draft in reading input, open Feedback picker, drag marquee across reading card -> draft preserved & composer opens
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'draft-keep';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="feedback-trigger-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="feedback-selection-layer"]');

    const dragResult = await browser.evaluate(`(() => {
      const card = document.querySelector('[data-testid="reading-card"]').getBoundingClientRect();
      const layer = document.querySelector('[data-testid="feedback-selection-layer"]');
      const x1 = Math.round(card.left + 20);
      const y1 = Math.round(card.top + 20);
      const x2 = Math.round(card.left + 260);
      const y2 = Math.round(card.top + 140);
      layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x1, clientY: y1, button: 0, pointerId: 1, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x2, clientY: y2, buttons: 1, pointerId: 1, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x2, clientY: y2, button: 0, pointerId: 1, pointerType: 'mouse' }));
      return { x1, y1, x2, y2 };
    })()`);
    assert.ok(dragResult.x2 > dragResult.x1);
    await browser.waitForSelector('[data-testid="feedback-composer-modal"]');

    const composerAudit = await browser.evaluate(`(() => {
      const modal = document.querySelector('[data-testid="feedback-composer-modal"]');
      const desc = document.querySelector('[data-testid="feedback-description-input"]');
      const submit = document.querySelector('[data-testid="feedback-submit-btn"]');
      const regionChip = document.querySelector('[data-testid="feedback-region-summary"]')?.textContent || '';
      const lockedRegion = document.querySelector('[data-testid="feedback-locked-region"]');
      const readingInput = document.querySelector('[data-testid="reading-text-input"]');
      const appRoot = document.getElementById('app');
      return {
        role: modal.getAttribute('role'),
        ariaModal: modal.getAttribute('aria-modal'),
        descFocused: document.activeElement === desc,
        submitDisabledInitially: submit.disabled,
        hasRegionChip: regionChip.includes('240×120px'),
        hasLockedRegion: Boolean(lockedRegion),
        draftPreserved: readingInput.value === 'draft-keep',
        appInert: Boolean(appRoot.inert) && appRoot.getAttribute('aria-hidden') === 'true',
        bodyLocked: document.body.classList.contains('feedback-modal-open'),
      };
    })()`);
    assert.equal(composerAudit.role, 'dialog');
    assert.equal(composerAudit.ariaModal, 'true');
    assert.equal(composerAudit.descFocused, true);
    assert.equal(composerAudit.submitDisabledInitially, true);
    assert.equal(composerAudit.hasRegionChip, true);
    assert.equal(composerAudit.hasLockedRegion, true);
    assert.equal(composerAudit.draftPreserved, true, 'Feedback overlay must never wipe #app reading draft');
    assert.equal(composerAudit.appInert, true);
    assert.equal(composerAudit.bodyLocked, true);

    // 26c. Verify Tab focus trap inside Composer modal, fill description, submit -> dispatches to autonomous worker & opens live pipeline drawer
    const composerTrapOk = await browser.evaluate(`(() => {
      const modal = document.querySelector('[data-testid="feedback-composer-modal"]');
      const buttons = [...modal.querySelectorAll('button, input, textarea')];
      const smallBtn = buttons.find((el) => {
        const r = el.getBoundingClientRect();
        return r.width < 43.5 || r.height < 43.5;
      });
      return { hasAll44pxControls: !smallBtn };
    })()`);
    assert.equal(composerTrapOk.hasAll44pxControls, true, 'All Composer interactive controls must be >= 44x44px');

    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const tabStayedInComposer = await browser.evaluate(`Boolean(document.querySelector('[data-testid="feedback-composer-modal"]').contains(document.activeElement))`);
    assert.equal(tabStayedInComposer, true, 'Tab must remain trapped inside feedback composer modal');

    await browser.evaluate(`(() => {
      const title = document.querySelector('[data-testid="feedback-title-input"]');
      const desc = document.querySelector('[data-testid="feedback-description-input"]');
      title.value = 'Enlarge sentence font';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      desc.value = 'Please increase sentence display size by 2px for easier reading.';
      desc.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="feedback-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="feedback-drawer"]');
    await sleep(80);
    assert.equal(e2eDispatchedRequests.length, 1, 'Submitting feedback must auto-dispatch autonomous worker');
    assert.match(e2eDispatchedRequests[0].body.prompt[0].text, /egm-codebase-details/);

    // Verify silent refresh preserves focus inside drawer when state hasn't changed
    const focusPreservedOnPoll = await browser.evaluate(`(async () => {
      const closeBtn = document.querySelector('[data-testid="feedback-drawer-close-btn"]');
      closeBtn.focus();
      await window.__KANJI_APP__.getFeedbackOverlay().refresh({ silent: true });
      return document.activeElement === document.querySelector('[data-testid="feedback-drawer-close-btn"]');
    })()`);
    assert.equal(focusPreservedOnPoll, true, 'Background poll must preserve keyboard focus inside Feedback drawer');

    // 26d. Advance FB-001 properly with per-job Bearer token through egm_review -> verifying -> published -> verify EGM badge, commit, WCAG contrast, reload banner & publish toast
    const fb1WorkerToken = e2eFeedbackStore.getWorkerToken('FB-001');
    assert.ok(fb1WorkerToken, 'Dispatched FB-001 must have a per-job workerToken');
    for (const patch of [
      { status: 'egm_review', egmRounds: 1, message: 'Running fresh EGM review' },
      { status: 'verifying', egmVerdict: 'PASS', egmSummary: 'Verified clean by egm-codebase-details' },
      {
        status: 'published',
        egmVerdict: 'PASS',
        egmRounds: 1,
        egmSummary: 'Verified clean by egm-codebase-details',
        commitSha: 'e2e7777',
        summary: 'Increased sentence font size by 2px',
      },
    ]) {
      const stRes = await fetch(`${baseUrl}/api/feedback/FB-001/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${fb1WorkerToken}`,
        },
        body: JSON.stringify(patch),
      });
      assert.equal(stRes.status, 200);
    }
    await browser.evaluate(`window.__KANJI_APP__.getFeedbackOverlay().refresh()`);
    await sleep(60);

    const publishedDrawerAudit = await browser.evaluate(`(() => {
      function parseRgb(str) {
        const m = str && str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [+m[1], +m[2], +m[3]] : null;
      }
      function lum([r, g, b]) {
        const f = (v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      }
      function ratio(fg, bg) {
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      const statusEl = document.querySelector('[data-testid="feedback-status-FB-001"]');
      const statusText = statusEl?.textContent?.trim();
      const cardText = document.querySelector('[data-testid="feedback-item-FB-001"]')?.textContent || '';
      const hasReloadBanner = Boolean(document.querySelector('[data-testid="feedback-drawer-reload-banner"]'));
      const statusSt = getComputedStyle(statusEl);
      const statusContrast = ratio(parseRgb(statusSt.color), parseRgb(statusSt.backgroundColor));
      const badgeEl = document.querySelector('[data-testid="feedback-badge"]');
      const badgeSt = getComputedStyle(badgeEl);
      const badgeContrast = ratio(parseRgb(badgeSt.color), parseRgb(badgeSt.backgroundColor));
      const egmEl = document.querySelector('.fb-egm-pill.egm-pass');
      const egmSt = getComputedStyle(egmEl);
      const egmContrast = ratio(parseRgb(egmSt.color), parseRgb(egmSt.backgroundColor));
      return { statusText, cardText, hasReloadBanner, statusContrast, badgeContrast, egmContrast };
    })()`);
    assert.equal(publishedDrawerAudit.statusText, '公開済み');
    assert.ok(publishedDrawerAudit.cardText.includes('レビュー: 合格'));
    assert.ok(publishedDrawerAudit.cardText.includes('コミット e2e7777'));
    assert.equal(publishedDrawerAudit.hasReloadBanner, true);
    assert.ok(publishedDrawerAudit.statusContrast >= 4.5, `Published pill contrast must be >=4.5:1, got ${publishedDrawerAudit.statusContrast}`);
    assert.ok(publishedDrawerAudit.badgeContrast >= 4.5, `New feedback badge contrast must be >=4.5:1, got ${publishedDrawerAudit.badgeContrast}`);
    assert.ok(publishedDrawerAudit.egmContrast >= 4.5, `EGM PASS pill contrast must be >=4.5:1, got ${publishedDrawerAudit.egmContrast}`);

    // 26e. Close drawer via Escape -> focus restores to feedback-trigger-btn, scroll unlocks, publish toast appears
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(60);

    const postCloseAudit = await browser.evaluate(`(() => {
      const trigger = document.querySelector('[data-testid="feedback-trigger-btn"]');
      const toast = document.querySelector('[data-testid="feedback-publish-toast"]');
      const appRoot = document.getElementById('app');
      return {
        drawerClosed: !document.querySelector('[data-testid="feedback-drawer"]'),
        focusRestored: document.activeElement === trigger,
        toastVisible: Boolean(toast),
        toastRole: toast?.getAttribute('role'),
        appUnlocked: !appRoot.inert && !appRoot.hasAttribute('aria-hidden') && !document.body.classList.contains('feedback-modal-open'),
      };
    })()`);
    assert.equal(postCloseAudit.drawerClosed, true);
    assert.equal(postCloseAudit.focusRestored, true);
    assert.equal(postCloseAudit.toastVisible, true);
    assert.equal(postCloseAudit.toastRole, 'status');
    assert.equal(postCloseAudit.appUnlocked, true);

    // 26f. Click-to-select element capture in Writing Mode preserves drawn canvas strokes untouched
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="mode-btn-writing"]').click();
    })()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    await browser.evaluate(`(() => {
      const c = document.querySelector('canvas[data-canvas-index="0"]');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 30, clientY: r.top + 30, pointerId: 2, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 2, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 2, pointerType: 'pen', isPrimary: true }));
      document.querySelector('[data-testid="feedback-trigger-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="feedback-selection-layer"]');
    await browser.evaluate(`(() => {
      const c = document.querySelector('canvas[data-canvas-index="0"]').getBoundingClientRect();
      const layer = document.querySelector('[data-testid="feedback-selection-layer"]');
      const cx = Math.round(c.left + c.width / 2);
      const cy = Math.round(c.top + c.height / 2);
      layer.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: cx, clientY: cy, pointerId: 3, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 3, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 3, pointerType: 'mouse' }));
    })()`);
    await browser.waitForSelector('[data-testid="feedback-composer-modal"]');
    const writingStrokePreserved = await browser.evaluate(`(() => {
      const pads = window.__KANJI_APP__.getPads();
      return {
        strokeCount: pads[0]?.getStrokeCount?.() || 0,
        regionText: document.querySelector('[data-testid="feedback-region-summary"]')?.textContent || '',
      };
    })()`);
    assert.equal(writingStrokePreserved.strokeCount, 1, 'Feedback click-selection must preserve drawn Writing canvas strokes');
    assert.ok(writingStrokePreserved.regionText.length > 0);
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });

    // 26g. Verify embed=1 excludes Feedback button and overlay completely
    await browser.send('Page.navigate', { url: `${baseUrl}/?embed=1&design=pencil-workbench&grade=1&mode=reading` });
    await browser.waitForSelector('[data-testid="embed-header"]');
    const embedExclusion = await browser.evaluate(`({
      hasFeedbackBtn: Boolean(document.querySelector('[data-testid="feedback-trigger-btn"]')),
      hasCompanionSwitcher: Boolean(document.querySelector('[data-testid="companion-switcher"]')),
      hasCompanionBuddy: Boolean(document.querySelector('[data-testid="companion-buddy"]')),
      bodyCompanion: document.body.dataset.companion,
      overlayInstance: window.__KANJI_APP__.getFeedbackOverlay(),
    })`);
    assert.equal(embedExclusion.hasFeedbackBtn, false, 'embed=1 must not render feedback-trigger-btn');
    assert.equal(embedExclusion.hasCompanionSwitcher, false, 'embed=1 must not render companion-switcher');
    assert.equal(embedExclusion.hasCompanionBuddy, false, 'embed=1 must not render companion-buddy');
    assert.equal(embedExclusion.bodyCompanion, 'none', 'embed=1 must keep body data-companion="none"');
    assert.equal(embedExclusion.overlayInstance, null, 'embed=1 must not instantiate feedbackOverlay');

    // 27. Kid-Friendly Companion Modes (🐱 Chubby Cat & 🐶 Red-White Corgi)
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="companion-switcher"]');
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'reading' });
      window.__KANJI_APP__.dispatchCommand('reset_progress', {});
      window.__KANJI_APP__.dispatchCommand('start_session', { source: 'curriculum', mode: 'reading' });
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(60);

    // 27a. Switch to Chubby Cat mode -> verify SVG, WCAG AA contrast, tap-to-pet cheer, draft preservation & Cat Paw Hanamaru
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'gakkou';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="companion-btn-cat"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="companion-buddy"]');

    const catAudit = await browser.evaluate(`(() => {
      function parseRgb(str) {
        const m = str && str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [+m[1], +m[2], +m[3]] : null;
      }
      function lum([r, g, b]) {
        const f = (v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      }
      function ratio(fg, bg) {
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      const buddy = document.querySelector('[data-testid="companion-buddy"]');
      const namePill = buddy.querySelector('.companion-name-pill');
      const speechJa = document.querySelector('[data-testid="companion-speech-ja"]');
      const petBtn = document.querySelector('[data-testid="companion-pet-btn"]');
      const catBtn = document.querySelector('[data-testid="companion-btn-cat"]');
      const pRect = petBtn.getBoundingClientRect();
      const cRect = catBtn.getBoundingClientRect();
      const nameSt = getComputedStyle(namePill);
      const speechSt = getComputedStyle(speechJa);
      return {
        bodyCompanion: document.body.dataset.companion,
        catPressed: catBtn.getAttribute('aria-pressed'),
        hasCatSvg: Boolean(buddy.querySelector('.companion-svg-cat')),
        mood: buddy.dataset.companionMood,
        draftPreserved: document.querySelector('[data-testid="reading-text-input"]').value === 'gakkou',
        petBtnSizeOk: pRect.width >= 44 && pRect.height >= 44,
        catBtnSizeOk: cRect.width >= 44 && cRect.height >= 44,
        nameContrast: ratio(parseRgb(nameSt.color), parseRgb(nameSt.backgroundColor)),
        speechContrast: ratio(parseRgb(speechSt.color), [255, 243, 232]),
      };
    })()`);
    assert.equal(catAudit.bodyCompanion, 'cat');
    assert.equal(catAudit.catPressed, 'true');
    assert.equal(catAudit.hasCatSvg, true);
    assert.equal(catAudit.mood, 'study');
    assert.equal(catAudit.draftPreserved, true, 'Switching to Cat mode must preserve typed reading draft');
    assert.equal(catAudit.petBtnSizeOk, true);
    assert.equal(catAudit.catBtnSizeOk, true);
    assert.ok(catAudit.nameContrast >= 4.5, `Cat name pill contrast must be >=4.5:1, got ${catAudit.nameContrast}`);
    assert.ok(catAudit.speechContrast >= 4.5, `Cat speech contrast must be >=4.5:1, got ${catAudit.speechContrast}`);

    // Tap to pet chubby cat -> purr cheer appears without wiping draft
    await browser.evaluate(`document.querySelector('[data-testid="companion-pet-btn"]').click()`);
    const catPetAudit = await browser.evaluate(`({
      isPetted: document.querySelector('[data-testid="companion-buddy"]').classList.contains('is-petted'),
      speechJa: document.querySelector('[data-testid="companion-speech-ja"]').textContent,
      draftStillThere: document.querySelector('[data-testid="reading-text-input"]').value === 'gakkou',
    })`);
    assert.equal(catPetAudit.isPetted, true);
    assert.ok(catPetAudit.speechJa.includes('ごろごろ'));
    assert.equal(catPetAudit.draftStillThere, true);

    // Submit correct reading -> celebrate mood + Cat Paw Hanamaru stamp
    await browser.evaluate(`document.querySelector('[data-testid="reading-submit-btn"]').click()`);
    await sleep(60);
    const catCelebrateAudit = await browser.evaluate(`({
      mood: document.querySelector('[data-testid="companion-buddy"]')?.dataset.companionMood,
      hasCatStamp: Boolean(document.querySelector('[data-testid="attempt-feedback"] .companion-stamp-cat')),
    })`);
    assert.equal(catCelebrateAudit.mood, 'celebrate');
    assert.equal(catCelebrateAudit.hasCatStamp, true, 'Cat mode correct feedback must show Cat Paw Hanamaru');

    // 27b. Switch to Writing Mode + Red & White Corgi mode at iPad Landscape 1024x768 -> verify strokes preserved, Corgi markings, tap-to-pet, above-fold & persistence
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    await browser.evaluate(`(() => {
      const c = document.querySelector('canvas[data-canvas-index="0"]');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 30, clientY: r.top + 30, pointerId: 7, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 7, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 7, pointerType: 'pen', isPrimary: true }));
      document.querySelector('[data-testid="companion-btn-corgi"]').click();
    })()`);
    await sleep(80);

    const corgiIpadAudit = await browser.evaluate(`(() => {
      const buddy = document.querySelector('[data-testid="companion-buddy"]');
      const svg = buddy.querySelector('.companion-svg-corgi');
      const checkRect = document.querySelector('[data-testid="check-writing-btn"]').getBoundingClientRect();
      return {
        bodyCompanion: document.body.dataset.companion,
        hasCorgiSvg: Boolean(svg),
        hasRedCoat: Boolean(svg && svg.innerHTML.includes('#D96B27')),
        hasWhiteMarkings: Boolean(svg && svg.innerHTML.includes('#FFFFFF')),
        strokePreserved: window.__KANJI_APP__.getPads()[0]?.getStrokeCount?.() === 1,
        checkBottom: Math.round(checkRect.bottom),
        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })()`);
    assert.equal(corgiIpadAudit.bodyCompanion, 'corgi');
    assert.equal(corgiIpadAudit.hasCorgiSvg, true);
    assert.equal(corgiIpadAudit.hasRedCoat, true);
    assert.equal(corgiIpadAudit.hasWhiteMarkings, true);
    assert.equal(corgiIpadAudit.strokePreserved, true, 'Switching Cat -> Corgi must preserve drawn writing strokes');
    assert.ok(corgiIpadAudit.checkBottom <= 768, `iPad 1024x768 Check My Kanji must remain above 768px fold in Corgi mode, got ${corgiIpadAudit.checkBottom}px`);
    assert.equal(corgiIpadAudit.docOverflow, false, 'Corgi mode at 1024x768 must have 0px horizontal overflow');

    // Pet Corgi -> woof cheer & check Corgi name pill WCAG AA contrast + touch-action
    await browser.evaluate(`document.querySelector('[data-testid="companion-pet-btn"]').click()`);
    const corgiDetailAudit = await browser.evaluate(`(() => {
      function parseRgb(str) {
        const m = str && str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [+m[1], +m[2], +m[3]] : null;
      }
      function lum([r, g, b]) {
        const f = (v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      }
      function ratio(fg, bg) {
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      const namePill = document.querySelector('[data-testid="companion-buddy"] .companion-name-pill');
      const nameSt = getComputedStyle(namePill);
      const corgiBtn = document.querySelector('[data-testid="companion-btn-corgi"]');
      const petBtn = document.querySelector('[data-testid="companion-pet-btn"]');
      return {
        speechJa: document.querySelector('[data-testid="companion-speech-ja"]').textContent,
        nameContrast: ratio(parseRgb(nameSt.color), parseRgb(nameSt.backgroundColor)),
        corgiBtnTouchAction: getComputedStyle(corgiBtn).touchAction,
        petBtnTouchAction: getComputedStyle(petBtn).touchAction,
      };
    })()`);
    assert.ok(corgiDetailAudit.speechJa.includes('わふっ'));
    assert.ok(corgiDetailAudit.nameContrast >= 4.5, `Corgi name pill contrast must be >=4.5:1, got ${corgiDetailAudit.nameContrast}`);
    assert.equal(corgiDetailAudit.corgiBtnTouchAction, 'manipulation');
    assert.equal(corgiDetailAudit.petBtnTouchAction, 'manipulation');

    // Reload persists Corgi mode in localStorage -> verify Corgi Hanamaru stamp on correct reading & clean Classic (none) reset
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="companion-buddy"]');
    const persistedMode = await browser.evaluate(`document.body.dataset.companion`);
    assert.equal(persistedMode, 'corgi', 'Companion mode must persist across reloads in localStorage');

    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'reading' });
      window.__KANJI_APP__.dispatchCommand('reset_progress', {});
      window.__KANJI_APP__.dispatchCommand('start_session', { source: 'curriculum', mode: 'reading' });
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'gakkou';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await sleep(60);
    const corgiStampOk = await browser.evaluate(`Boolean(document.querySelector('[data-testid="attempt-feedback"] .companion-stamp-corgi'))`);
    assert.equal(corgiStampOk, true, 'Corgi mode correct feedback must show Corgi Hanamaru stamp');

    await browser.evaluate(`document.querySelector('[data-testid="companion-btn-none"]').click()`);
    await sleep(40);
    const resetNoneAudit = await browser.evaluate(`({
      bodyCompanion: document.body.dataset.companion,
      hasBuddy: Boolean(document.querySelector('[data-testid="companion-buddy"]')),
      nonePressed: document.querySelector('[data-testid="companion-btn-none"]')?.getAttribute('aria-pressed'),
    })`);
    assert.equal(resetNoneAudit.bodyCompanion, 'none');
    assert.equal(resetNoneAudit.hasBuddy, false);
    assert.equal(resetNoneAudit.nonePressed, 'true');

    // 27c. Verify Reading Mode input disables browser/iPadOS autocomplete, autocorrect, autocapitalize, and spellcheck
    const readingAutocompleteAudit = await browser.evaluate(`(() => {
      const form = document.querySelector('[data-action="reading-form"]');
      const input = document.querySelector('[data-testid="reading-text-input"]');
      return {
        formAutocomplete: form?.getAttribute('autocomplete'),
        inputAutocomplete: input?.getAttribute('autocomplete'),
        inputAutocorrect: input?.getAttribute('autocorrect'),
        inputAutocapitalize: input?.getAttribute('autocapitalize'),
        inputSpellcheck: input?.getAttribute('spellcheck'),
        inputAriaAutocomplete: input?.getAttribute('aria-autocomplete'),
        inputHasNameAttr: input?.hasAttribute('name'),
      };
    })()`);
    assert.equal(readingAutocompleteAudit.formAutocomplete, 'off');
    assert.equal(readingAutocompleteAudit.inputAutocomplete, 'off');
    assert.equal(readingAutocompleteAudit.inputAutocorrect, 'off');
    assert.equal(readingAutocompleteAudit.inputAutocapitalize, 'none');
    assert.equal(readingAutocompleteAudit.inputSpellcheck, 'false');
    assert.equal(readingAutocompleteAudit.inputAriaAutocomplete, 'none');
    assert.equal(readingAutocompleteAudit.inputHasNameAttr, false);

    // 27d. Verify Writing Mode disables text selection across #app (and blocks selectstart) while keeping Feedback inputs selectable and restoring selection in Reading Mode
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const writingSelectAudit = await browser.evaluate(`(() => {
      const appEl = document.getElementById('app');
      const sentenceEl = document.querySelector('[data-testid="sentence-display"] .sentence-jp');
      const labelEl = document.querySelector('.writing-box-label');
      const canvasEl = document.querySelector('canvas[data-canvas-index="0"]');
      const evt = new Event('selectstart', { bubbles: true, cancelable: true });
      sentenceEl.dispatchEvent(evt);
      return {
        bodyMode: document.body.dataset.mode,
        appUserSelect: getComputedStyle(appEl).userSelect,
        sentenceUserSelect: getComputedStyle(sentenceEl).userSelect,
        labelUserSelect: getComputedStyle(labelEl).userSelect,
        canvasUserSelect: getComputedStyle(canvasEl).userSelect,
        selectStartPrevented: evt.defaultPrevented,
      };
    })()`);
    assert.equal(writingSelectAudit.bodyMode, 'writing');
    assert.equal(writingSelectAudit.appUserSelect, 'none');
    assert.equal(writingSelectAudit.sentenceUserSelect, 'none');
    assert.equal(writingSelectAudit.labelUserSelect, 'none');
    assert.equal(writingSelectAudit.canvasUserSelect, 'none');
    assert.equal(writingSelectAudit.selectStartPrevented, true, 'selectstart inside #app must be prevented in Writing Mode');

    // Open Feedback composer while in Writing Mode -> textarea inside #feedback-root must remain selectable
    await browser.evaluate(`document.querySelector('[data-testid="feedback-trigger-btn"]').click()`);
    await browser.waitForSelector('[data-testid="feedback-selection-layer"]');
    await browser.evaluate(`(() => {
      const c = document.querySelector('canvas[data-canvas-index="0"]').getBoundingClientRect();
      const layer = document.querySelector('[data-testid="feedback-selection-layer"]');
      const cx = Math.round(c.left + c.width / 2);
      const cy = Math.round(c.top + c.height / 2);
      layer.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: cx, clientY: cy, pointerId: 21, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 21, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 21, pointerType: 'mouse' }));
    })()`);
    await browser.waitForSelector('[data-testid="feedback-composer-modal"]');
    const feedbackSelectAudit = await browser.evaluate(`(() => {
      const textarea = document.querySelector('#feedback-root textarea');
      const evt = new Event('selectstart', { bubbles: true, cancelable: true });
      textarea.dispatchEvent(evt);
      return {
        bodyMode: document.body.dataset.mode,
        textareaUserSelect: getComputedStyle(textarea).userSelect,
        selectStartPrevented: evt.defaultPrevented,
      };
    })()`);
    assert.equal(feedbackSelectAudit.bodyMode, 'writing');
    assert.notEqual(feedbackSelectAudit.textareaUserSelect, 'none');
    assert.equal(feedbackSelectAudit.selectStartPrevented, false, 'Feedback textarea inside #feedback-root must stay selectable in Writing Mode');
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(40);

    // Switch back to Reading Mode -> text selection is cleanly restored
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    const readingSelectAudit = await browser.evaluate(`(() => {
      const sentenceEl = document.querySelector('[data-testid="sentence-display"] .sentence-jp');
      const evt = new Event('selectstart', { bubbles: true, cancelable: true });
      sentenceEl.dispatchEvent(evt);
      return {
        bodyMode: document.body.dataset.mode,
        sentenceUserSelect: getComputedStyle(sentenceEl).userSelect,
        selectStartPrevented: evt.defaultPrevented,
      };
    })()`);
    assert.equal(readingSelectAudit.bodyMode, 'reading');
    assert.notEqual(readingSelectAudit.sentenceUserSelect, 'none');
    assert.equal(readingSelectAudit.selectStartPrevented, false);

    // 27e. Verify Give Up & Skip clear input fields (Reading) and drawing canvases (Writing) cleanly
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('reset_progress', {});
      window.__KANJI_APP__.dispatchCommand('start_session', { source: 'curriculum', mode: 'reading' });
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'machigai';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      // Now type midway again and Give Up
      const input2 = document.querySelector('[data-testid="reading-text-input"]');
      input2.value = 'gakk';
      input2.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
    })()`);
    const readingGiveUpClear = await browser.evaluate(`({
      inputVal: document.querySelector('[data-testid="reading-text-input"]').value,
      previewHidden: Boolean(document.querySelector('[data-testid="romaji-preview"]')?.hidden),
    })`);
    assert.equal(readingGiveUpClear.inputVal, '', 'Reading Give Up must clear input field');
    assert.equal(readingGiveUpClear.previewHidden, true, 'Reading Give Up must hide romaji preview');

    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="next-item-btn"]').click();
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'halfway';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="skip-btn"]').click();
    })()`);
    const readingSkipClear = await browser.evaluate(`({
      inputVal: document.querySelector('[data-testid="reading-text-input"]').value,
      checkDisabled: document.querySelector('[data-testid="reading-submit-btn"]').disabled,
    })`);
    assert.equal(readingSkipClear.inputVal, '', 'Reading Skip must clear input field on next card');
    assert.equal(readingSkipClear.checkDisabled, true);

    // Writing Mode: draw wrong strokes on all boxes -> Check My Kanji (incorrect badge appears) -> Give Up clears canvases AND removes stale evaluation badges
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    await browser.evaluate(`(() => {
      const canvases = [...document.querySelectorAll('canvas[data-canvas-index]')];
      canvases.forEach((c, idx) => {
        const r = c.getBoundingClientRect();
        c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 30, clientY: r.top + 30, pointerId: 11 + idx, pointerType: 'pen', isPrimary: true }));
        c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 11 + idx, pointerType: 'pen', isPrimary: true }));
        c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 11 + idx, pointerType: 'pen', isPrimary: true }));
      });
      document.querySelector('[data-testid="check-writing-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="box-eval-0"]');
    const beforeGiveUpEval = await browser.evaluate(`({
      status: window.__KANJI_APP__.getState().card.attempt.status,
      hasEvalBadge: Boolean(document.querySelector('[data-testid="box-eval-0"]')),
    })`);
    assert.equal(beforeGiveUpEval.status, 'incorrect');
    assert.equal(beforeGiveUpEval.hasEvalBadge, true);

    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    const writingGiveUpClear = await browser.evaluate(`({
      padCounts: window.__KANJI_APP__.getPads().map((p) => p.getStrokeCount()),
      counters: [...document.querySelectorAll('[data-stroke-counter]')].map((el) => el.textContent.trim()),
      hasGhost: window.__KANJI_APP__.getPads().every((p) => p.hasGhostStrokes()),
      hasStaleEvalBadge: Boolean(document.querySelector('[data-testid^="box-eval-"]')),
    })`);
    assert.ok(writingGiveUpClear.padCounts.every((n) => n === 0), 'Writing Give Up must clear drawn strokes from all boxes');
    assert.ok(writingGiveUpClear.counters.every((t) => t === '0かく'));
    assert.equal(writingGiveUpClear.hasGhost, true, 'Writing Give Up still displays clean teacher guide over empty boxes');
    assert.equal(writingGiveUpClear.hasStaleEvalBadge, false, 'Writing Give Up must clear stale evaluation badges over cleared canvases');

    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="next-item-btn"]').click();
    })()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    await browser.evaluate(`(() => {
      const c = document.querySelector('canvas[data-canvas-index="0"]');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 30, clientY: r.top + 30, pointerId: 12, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 12, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 120, clientY: r.top + 30, pointerId: 12, pointerType: 'pen', isPrimary: true }));
      document.querySelector('[data-testid="skip-btn"]').click();
    })()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const writingSkipClear = await browser.evaluate(`({
      padCounts: window.__KANJI_APP__.getPads().map((p) => p.getStrokeCount()),
      checkDisabled: document.querySelector('[data-testid="check-writing-btn"]').disabled,
    })`);
    assert.ok(writingSkipClear.padCounts.every((n) => n === 0), 'Writing Skip must clear drawn strokes on next card');
    assert.equal(writingSkipClear.checkDisabled, true);

    // 28. Gamification (Coins + Parent Reward Shop), Always-Alternating Non-Overlapping Sessions (FB-014), Flip, 復習, and Parent Streak Calendar
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="session-order-bar"]');

    // 28a. Fresh visit defaults to alternating (interleaved) with 0 kanji overlap (6 Reading + 6 Writing = 12)
    //      and drops the sequencing selection UI (`order-btn-*`, `.order-bar-label`, `じゅんばん:` / `読み→書き` / `書き→読み` / `こうご`)
    const chainedDefault = await browser.evaluate(`(() => {
      const s = window.__KANJI_APP__.getState();
      const bar = document.querySelector('[data-testid="session-order-bar"]');
      const flipBtn = bar?.querySelector('[data-testid="flip-split-btn"]');
      const flipRect = flipBtn?.getBoundingClientRect();
      return {
        order: s.preferences.sessionOrder,
        isChained: s.preferences.isChained,
        overlapCount: s.splitInfo.overlapCount,
        readingCount: s.sessionProgress.readingTotal,
        writingCount: s.sessionProgress.writingTotal,
        totalItems: s.sessionProgress.totalItems,
        coins: s.rewards.coins,
        stepModes: s.sessionProgress.stepsOverview.map((step) => step.mode),
        orderPickerBtnCount: bar ? bar.querySelectorAll('[data-testid^="order-btn-"]').length : -1,
        orderBarLabelCount: bar ? bar.querySelectorAll('.order-bar-label').length : -1,
        barText: bar?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        flipOk: Boolean(flipRect && flipRect.width >= 44 && flipRect.height >= 44),
        hasOverlapBadge: Boolean(bar?.querySelector('[data-testid="disjoint-split-badge"]')),
      };
    })()`);
    assert.equal(chainedDefault.order, 'interleaved');
    assert.equal(chainedDefault.isChained, true);
    assert.equal(chainedDefault.overlapCount, 0);
    assert.equal(chainedDefault.readingCount, 6);
    assert.equal(chainedDefault.writingCount, 6);
    assert.equal(chainedDefault.totalItems, 12);
    assert.equal(chainedDefault.coins, 0);
    assert.deepEqual(chainedDefault.stepModes, [
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
    ]);
    assert.equal(chainedDefault.orderPickerBtnCount, 0, 'FB-014: sequencing picker buttons must be removed');
    assert.equal(chainedDefault.orderBarLabelCount, 0, 'FB-014: order-bar-label must be removed');
    assert.equal(/じゅんばん:|読み→書き|書き→読み|こうご/.test(chainedDefault.barText), false, `FB-014: sequencing selector text leaked: "${chainedDefault.barText}"`);
    assert.equal(chainedDefault.flipOk, true, 'FB-014: flip-split-btn must remain >= 44x44px');
    assert.equal(chainedDefault.hasOverlapBadge, true, 'FB-014: disjoint-split-badge must remain visible');

    // Step 0 is Reading (g1-01), answer cleanly (+10 coins), Next -> Step 1 is Writing (g1-07, non-overlapping!)
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'gakkou';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="coin-award-badge"]');
    const afterFirstCoin = await browser.evaluate(`({
      coinBadgeText: document.querySelector('[data-testid="coin-award-badge"]')?.textContent || '',
      autoAdvanceLabel: document.querySelector('[data-testid="auto-advance-label"]')?.textContent?.trim() || '',
      topbarCoins: document.querySelector('[data-testid="topbar-coin-count"]')?.textContent?.trim(),
      topbarStreak: document.querySelector('[data-testid="topbar-streak-count"]')?.textContent?.trim(),
    })`);
    assert.match(afterFirstCoin.coinBadgeText, /\+10/);
    assert.match(afterFirstCoin.autoAdvanceLabel, /^つぎの書(?:か)?き問題(?:もんだい)?まで$/);
    assert.equal(afterFirstCoin.topbarCoins, '10');
    assert.equal(afterFirstCoin.topbarStreak, '1日');

    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const interleavedStep1 = await browser.evaluate(`({
      bodyMode: document.body.dataset.mode,
      itemId: window.__KANJI_APP__.getState().card.itemId,
      mode: window.__KANJI_APP__.getState().card.mode,
    })`);
    assert.equal(interleavedStep1.bodyMode, 'writing', 'Interleaved step 1 must automatically switch into Writing Mode');
    assert.equal(interleavedStep1.mode, 'writing');
    assert.equal(interleavedStep1.itemId, 'g1-07', 'Interleaved Writing step must draw from non-overlapping Writing half');

    // Flag this Writing item via Give Up -> swap Set A/B via flip-split-btn -> 復習 (Previous Review) button appears!
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    await browser.evaluate(`document.querySelector('[data-testid="flip-split-btn"]').click()`);
    await browser.waitForSelector('[data-testid="start-previous-review-btn"]');
    const prevReviewBtnText = await browser.evaluate(
      `document.querySelector('[data-testid="start-previous-review-btn"]')?.textContent?.trim()`
    );
    assert.match(prevReviewBtnText, /前回(?:ぜんかい)?の (?:復習|れんしゅう) \(1\)/);
    const flippedCheck = await browser.evaluate(`(() => {
      const s = window.__KANJI_APP__.getState();
      const flipBtn = document.querySelector('[data-testid="flip-split-btn"]');
      const reviewBtn = document.querySelector('[data-testid="start-previous-review-btn"]');
      const rr = reviewBtn?.getBoundingClientRect();
      return {
        order: s.preferences.sessionOrder,
        splitFlipped: s.preferences.splitFlipped,
        flipText: flipBtn?.textContent?.trim() || '',
        reviewBtnOk: Boolean(rr && rr.width >= 44 && rr.height >= 44),
      };
    })()`);
    assert.equal(flippedCheck.order, 'interleaved');
    assert.equal(flippedCheck.splitFlipped, true);
    assert.match(flippedCheck.flipText, /セットB\/A/);
    assert.equal(flippedCheck.reviewBtnOk, true, 'FB-014: start-previous-review-btn must be >= 44x44px');

    // Launch 復習 session -> queues exactly the flagged Writing item (g1-07)
    await browser.evaluate(`document.querySelector('[data-testid="start-previous-review-btn"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const inPrevReview = await browser.evaluate(`(() => {
      const s = window.__KANJI_APP__.getState();
      return {
        source: s.sessionProgress.source,
        totalItems: s.sessionProgress.totalItems,
        itemId: s.card.itemId,
        mode: s.card.mode,
      };
    })()`);
    assert.equal(inPrevReview.source, 'previous_review');
    assert.equal(inPrevReview.totalItems, 1);
    assert.equal(inPrevReview.itemId, 'g1-07');
    assert.equal(inPrevReview.mode, 'writing');

    // 28b. Seed 60 coins + multi-day study history (including a skipped day) -> test Parent Gate TV-time exchange & Parent Calendar
    await browser.evaluate(`(() => {
      const key = 'jyouyou_kanji_learner.state.v1';
      const raw = JSON.parse(window.localStorage.getItem(key) || '{}');
      const today = window.__KANJI_APP__.getState().streakCalendar.todayDateKey;
      const shift = (dateKey, delta) => {
        const [y, m, d] = dateKey.split('-').map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d + delta));
        return dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0');
      };
      const d3 = shift(today, -3);
      const d1 = shift(today, -1);
      raw.rewards = { ...(raw.rewards || {}), coins: 60, lifetimeCoins: 60, spentCoins: 0 };
      raw.studyHistory = {
        [d3]: { date: d3, itemsAnswered: 12, sessionsCompleted: 1, coinsEarned: 120, readingDone: 6, writingDone: 6 },
        // d2 (today - 2) intentionally skipped!
        [d1]: { date: d1, itemsAnswered: 12, sessionsCompleted: 1, coinsEarned: 120, readingDone: 6, writingDone: 6 },
        [today]: { date: today, itemsAnswered: 6, sessionsCompleted: 0, coinsEarned: 60, readingDone: 6, writingDone: 0 },
      };
      window.localStorage.setItem(key, JSON.stringify(raw));
    })()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="rewards-hub-toggle"]');

    // Switch to Writing Mode BEFORE opening Rewards Hub -> verify #app Writing selection shield does NOT block Rewards Hub inputs!
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');

    // Open Parent Rewards Hub while in Writing Mode -> verify locked + selectable inputs -> solve multiplication gate -> redeem 15 min TV Time (50 coins)
    await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="rewards-hub-drawer"]');
    const beforeUnlock = await browser.evaluate(`(() => {
      const gateInp = document.querySelector('[data-testid="parent-gate-input"]');
      const evt = new Event('selectstart', { bubbles: true, cancelable: true });
      gateInp.dispatchEvent(evt);
      return {
        bodyMode: document.body.dataset.mode,
        inputUserSelect: getComputedStyle(gateInp).userSelect,
        inputSelectStartPrevented: evt.defaultPrevented,
        wallet: document.querySelector('[data-testid="wallet-coin-balance"]')?.textContent?.trim(),
        tvDisabled: document.querySelector('[data-testid="redeem-reward-btn-tv-15"]')?.disabled,
        question: document.querySelector('[data-testid="parent-gate-question"]')?.textContent?.trim(),
      };
    })()`);
    assert.equal(beforeUnlock.bodyMode, 'writing');
    assert.notEqual(beforeUnlock.inputUserSelect, 'none', 'Rewards Hub input must stay selectable in Writing Mode (CSS specificity)');
    assert.equal(beforeUnlock.inputSelectStartPrevented, false);
    assert.equal(beforeUnlock.wallet, '🪙 60');
    assert.equal(beforeUnlock.tvDisabled, true, 'Redeem button must be locked until parent solves gate');

    const gateMatch = beforeUnlock.question.match(/(\d+)\s*×\s*(\d+)/);
    assert.ok(gateMatch, `Expected multiplication prompt, got ${beforeUnlock.question}`);
    const gateAnswer = Number(gateMatch[1]) * Number(gateMatch[2]);

    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="parent-gate-input"]');
      inp.value = '${gateAnswer}';
      document.querySelector('[data-testid="parent-gate-unlock-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="parent-gate-unlocked"]');

    await browser.evaluate(`document.querySelector('[data-testid="redeem-reward-btn-tv-15"]').click()`);
    await browser.waitForSelector('[data-testid="redemption-history-list"]');
    const afterRedeemUi = await browser.evaluate(`({
      wallet: document.querySelector('[data-testid="wallet-coin-balance"]')?.textContent?.trim(),
      historyText: document.querySelector('[data-testid="redemption-history-list"]')?.textContent || '',
    })`);
    assert.equal(afterRedeemUi.wallet, '🪙 10', 'Redeeming 50-coin TV Time from 60 coins must leave 10 coins');
    assert.match(afterRedeemUi.historyText, /テレビ 15ふん/);

    // Invalid whitespace custom reward shows visible error banner inside modal (not hidden behind inert #app)
    await browser.evaluate(`(() => {
      const form = document.querySelector('[data-testid="add-parent-reward-form"]');
      form.querySelector('[data-testid="new-reward-title-ja"]').value = '   ';
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await browser.waitForSelector('[data-testid="reward-error-banner"]');
    const drawerErrText = await browser.evaluate(`document.querySelector('[data-testid="reward-error-banner"]')?.textContent || ''`);
    assert.match(drawerErrText, /ごほうびのなまえを入力してください/);

    // Switch to Parent Streak Calendar tab -> verify 2-day streak (d1 + today) and skipped day (d2) highlighted!
    await browser.evaluate(`document.querySelector('[data-testid="hub-tab-calendar"]').click()`);
    await browser.waitForSelector('[data-testid="streak-calendar-grid"]');
    const calCheckMeta = await browser.evaluate(`(() => {
      const today = window.__KANJI_APP__.getState().streakCalendar.todayDateKey;
      const [y, m, d] = today.split('-').map(Number);
      const dt2 = new Date(Date.UTC(y, m - 1, d - 2));
      const d2Key = dt2.getUTCFullYear() + '-' + String(dt2.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt2.getUTCDate()).padStart(2, '0');
      return { d2Key, sameMonth: dt2.getUTCMonth() + 1 === m };
    })()`);
    if (!calCheckMeta.sameMonth) {
      await browser.evaluate(`document.querySelector('[data-testid="cal-prev-month-btn"]').click()`);
      await sleep(40);
    }
    const calUi = await browser.evaluate(`(() => {
      const d2Cell = document.querySelector('[data-testid="cal-day-${calCheckMeta.d2Key}"]');
      return {
        streakText: document.querySelector('[data-testid="streak-current-days"]')?.textContent?.trim(),
        d2Status: d2Cell?.dataset?.dayStatus || null,
        skippedSummary: document.querySelector('[data-testid="skipped-days-summary"]')?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(calUi.streakText, '🔥 2日');
    assert.equal(calUi.d2Status, 'skipped', 'Skipped day must be visibly marked data-day-status="skipped" in parent calendar');
    assert.match(calUi.skippedSummary, /スキップした日/);

    // Close Rewards Hub -> reopen -> verify Parent Gate automatically re-locked!
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    await sleep(40);
    await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="parent-gate-panel"]');
    const relockedCheck = await browser.evaluate(`({
      hasGatePanel: Boolean(document.querySelector('[data-testid="parent-gate-panel"]')),
      hasUnlockedBanner: Boolean(document.querySelector('[data-testid="parent-gate-unlocked"]')),
    })`);
    assert.equal(relockedCheck.hasGatePanel, true, 'Parent Gate must automatically re-lock after closing Rewards Hub');
    assert.equal(relockedCheck.hasUnlockedBanner, false);
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    await sleep(40);

    // Verify clicking Reading/Writing tabs from interleaved enters standalone reading_only / writing_only
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_session_order', { sessionOrder: 'reading_first' })`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().preferences.sessionOrder`),
      'interleaved',
      'Legacy reading_first command must normalize to interleaved'
    );
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().preferences.sessionOrder`),
      'reading_only',
      'Clicking Reading tab from interleaved step 0 must switch to standalone reading_only'
    );
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().preferences.sessionOrder`),
      'reading_only',
      'Standalone reading_only must persist across page reload'
    );
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const afterStandaloneWrite = await browser.evaluate(`window.__KANJI_APP__.getState().preferences.sessionOrder`);
    assert.equal(afterStandaloneWrite, 'writing_only', 'Clicking Writing tab from reading_only must switch to standalone writing_only');
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().preferences.sessionOrder`),
      'writing_only',
      'Standalone writing_only must persist across page reload'
    );
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    const afterStandaloneRead = await browser.evaluate(`window.__KANJI_APP__.getState().preferences.sessionOrder`);
    assert.equal(afterStandaloneRead, 'reading_only', 'Clicking Reading tab from writing_only must switch to standalone reading_only');

    // Assert zero runtime console/page errors across the entire E2E journey
    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



test('FB-001: Auto-advance countdown timer inside attempt-feedback (pause/resume, design switch, feedback overlay, auto-advance, persistence & writing)', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-fb001-e2e-'));
  const fbStore = new FeedbackStore(tmpDir);
  const fbDispatcher = new FeedbackDispatcher({
    store: fbStore,
    workspaceDir: tmpDir,
    getAppBaseUrl: () => baseUrl,
    env: {},
  });
  const { server } = createAppServer({
    dataDir: tmpDir,
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    buildId: 'fb001-test-build',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  try {
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 1. Incorrect reading must NOT show auto-advance bar
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'ちがう';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');
    const wrongHasBar = await browser.evaluate(`Boolean(document.querySelector('[data-testid="auto-advance-bar"]'))`);
    assert.equal(wrongHasBar, false, 'Incorrect feedback must not show auto-advance bar');

    // 2. Give-Up must NOT show auto-advance bar
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await sleep(60);
    const giveUpHasBar = await browser.evaluate(`Boolean(document.querySelector('[data-testid="auto-advance-bar"]'))`);
    assert.equal(giveUpHasBar, false, 'Give-Up feedback must not show auto-advance bar');

    // Reset to fresh g1-01 standalone Reading for consecutive Reading-card auto-advance journey
    await browser.evaluate(`(() => {
      window.localStorage.clear();
    })()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 3. Submit correct reading on g1-01 ("がっこう") -> bar renders inside attempt-feedback with >=44px targets & AA contrast
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'がっこう';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');

    const initialAudit = await browser.evaluate(`(() => {
      function parseRgb(str) {
        const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
      }
      function lum([r, g, b]) {
        const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      }
      function contrast(fg, bg) {
        const l1 = lum(parseRgb(fg));
        const l2 = lum(parseRgb(bg));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      }
      const fb = document.querySelector('[data-testid="attempt-feedback"]');
      const bar = fb.querySelector('[data-testid="auto-advance-bar"]');
      const info = bar.querySelector('.auto-advance-info');
      const copy = bar.querySelector('.auto-advance-copy');
      const actions = bar.querySelector('.auto-advance-actions');
      const announcer = document.querySelector('[data-testid="auto-advance-announcer"]');
      const appRoot = document.getElementById('app');
      const runBtn = bar.querySelector('[data-testid="auto-advance-toggle-run-btn"]');
      const prefBtn = bar.querySelector('[data-testid="auto-advance-pref-btn"]');
      const runRect = runBtn.getBoundingClientRect();
      const prefRect = prefBtn.getBoundingClientRect();
      const runCs = getComputedStyle(runBtn);
      const copyCs = getComputedStyle(copy);
      const fbCs = getComputedStyle(fb);
      return {
        insideFeedback: Boolean(bar),
        feedbackRole: fb.getAttribute('role'),
        feedbackAriaLive: fb.getAttribute('aria-live'),
        feedbackAriaAtomic: fb.getAttribute('aria-atomic'),
        infoAriaLive: info.getAttribute('aria-live'),
        copyAriaLive: copy.getAttribute('aria-live'),
        actionsAriaLive: actions.getAttribute('aria-live'),
        prefAriaLabel: prefBtn.getAttribute('aria-label') || '',
        prefText: prefBtn.textContent.trim(),
        runAriaLabel: runBtn.getAttribute('aria-label') || '',
        runText: runBtn.textContent.trim(),
        announcerExists: Boolean(announcer),
        announcerInsideFeedback: Boolean(announcer && fb.contains(announcer)),
        announcerInsideAppRoot: Boolean(announcer && appRoot && appRoot.contains(announcer)),
        status: bar.dataset.autoAdvanceStatus,
        labelJa: bar.querySelector('[data-testid="auto-advance-label"]')?.textContent?.trim(),
        countdownJa: bar.querySelector('[data-testid="auto-advance-countdown"]')?.textContent?.trim(),
        progressMax: bar.querySelector('[data-testid="auto-advance-progress"]')?.getAttribute('aria-valuemax'),
        progressNow: bar.querySelector('[data-testid="auto-advance-progress"]')?.getAttribute('aria-valuenow'),
        fillTransform: bar.querySelector('[data-testid="auto-advance-fill"]')?.style?.transform,
        durationSeconds: window.__KANJI_APP__.getAutoAdvance().durationSeconds,
        runSize: { w: Math.round(runRect.width), h: Math.round(runRect.height) },
        prefSize: { w: Math.round(prefRect.width), h: Math.round(prefRect.height) },
        copyContrast: Math.round(contrast(copyCs.color, fbCs.backgroundColor) * 100) / 100,
        runContrast: Math.round(contrast(runCs.color, runCs.backgroundColor) * 100) / 100,
        itemId: window.__KANJI_APP__.getState().card.itemId,
      };
    })()`);
    assert.equal(initialAudit.insideFeedback, true);
    assert.equal(initialAudit.feedbackRole, 'status');
    assert.equal(initialAudit.feedbackAriaLive, 'polite');
    assert.equal(initialAudit.feedbackAriaAtomic, 'false');
    assert.equal(initialAudit.infoAriaLive, 'off');
    assert.equal(initialAudit.copyAriaLive, 'off');
    assert.equal(initialAudit.actionsAriaLive, 'off');
    assert.ok(initialAudit.prefAriaLabel.includes(initialAudit.prefText), `WCAG 2.5.3 Label in Name mismatch: "${initialAudit.prefText}" not in "${initialAudit.prefAriaLabel}"`);
    assert.ok(initialAudit.runAriaLabel.includes('いちじていし'), `WCAG 2.5.3 Label in Name mismatch on runBtn: "${initialAudit.runAriaLabel}"`);
    assert.equal(initialAudit.announcerExists, true);
    assert.equal(initialAudit.announcerInsideFeedback, false, 'auto-advance-announcer must NOT be nested inside attempt-feedback');
    assert.equal(initialAudit.announcerInsideAppRoot, false, 'auto-advance-announcer must live persistently outside #app root');
    assert.equal(initialAudit.status, 'running');
    assert.equal(initialAudit.labelJa, 'つぎの文まで');
    assert.equal(initialAudit.countdownJa, '2びょう');
    assert.equal(initialAudit.progressMax, '2');
    assert.equal(initialAudit.progressNow, '2');
    assert.equal(initialAudit.fillTransform, 'scaleX(1)');
    assert.equal(initialAudit.durationSeconds, 2);
    assert.ok(initialAudit.runSize.w >= 44 && initialAudit.runSize.h >= 44, `Pause btn < 44px: ${JSON.stringify(initialAudit.runSize)}`);
    assert.ok(initialAudit.prefSize.w >= 44 && initialAudit.prefSize.h >= 44, `Pref btn < 44px: ${JSON.stringify(initialAudit.prefSize)}`);
    assert.ok(initialAudit.copyContrast >= 4.5, `Countdown text contrast < 4.5: ${initialAudit.copyContrast}`);
    assert.ok(initialAudit.runContrast >= 4.5, `Pause button contrast < 4.5: ${initialAudit.runContrast}`);

    // 4. Switch design candidate (A: kokugo-notebook, C: bento-garden) -> pauses cleanly and keeps WCAG AA contrast
    for (const key of ['A', 'C']) {
      await browser.evaluate(`document.querySelector('[data-testid="design-switch-${key}"]').click()`);
      await sleep(50);
      const themeAudit = await browser.evaluate(`(() => {
        function parseRgb(str) {
          const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
        }
        function lum([r, g, b]) {
          const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        }
        const fb = document.querySelector('[data-testid="attempt-feedback"]');
        const bar = document.querySelector('[data-testid="auto-advance-bar"]');
        const runBtn = bar.querySelector('[data-testid="auto-advance-toggle-run-btn"]');
        const fbBg = lum(parseRgb(getComputedStyle(fb).backgroundColor));
        const copyFg = lum(parseRgb(getComputedStyle(bar.querySelector('.auto-advance-copy')).color));
        const runBg = lum(parseRgb(getComputedStyle(runBtn).backgroundColor));
        const runFg = lum(parseRgb(getComputedStyle(runBtn).color));
        return {
          status: bar.dataset.autoAdvanceStatus,
          countdownJa: bar.querySelector('[data-testid="auto-advance-countdown"]')?.textContent?.trim(),
          copyContrast: (Math.max(fbBg, copyFg) + 0.05) / (Math.min(fbBg, copyFg) + 0.05),
          runContrast: (Math.max(runBg, runFg) + 0.05) / (Math.min(runBg, runFg) + 0.05),
        };
      })()`);
      assert.equal(themeAudit.status, 'paused', `Design switch ${key} must pause auto-advance`);
      assert.equal(themeAudit.countdownJa, 'いちじていし（2びょう）', `Theme ${key} paused countdown must show 2びょう`);
      assert.ok(themeAudit.copyContrast >= 4.5, `Theme ${key} copy contrast < 4.5: ${themeAudit.copyContrast}`);
      assert.ok(themeAudit.runContrast >= 4.5, `Theme ${key} button contrast < 4.5: ${themeAudit.runContrast}`);
      if (key === 'A') {
        const announcerAfterSwitch = await browser.evaluate(
          `document.querySelector('[data-testid="auto-advance-announcer"]')?.textContent || ''`
        );
        assert.match(announcerAfterSwitch, /いちじていし/, 'Pause announcement must survive design-switch render()');
      }
    }
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-B"]').click()`);
    await sleep(50);

    // 4b. Clicking already-active design candidate B while running must NOT pause auto-advance
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.match(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-announcer"]')?.textContent || ''`),
      /さいかい/,
      'Resuming must announce resumed state'
    );
    await browser.evaluate(`document.querySelector('[data-testid="design-switch-B"]').click()`);
    await sleep(40);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'running',
      'Clicking already-active design pill must not pause auto-advance'
    );

    // 4c. Manual Pause updates announcer cleanly; post-correct English Hint pauses timer & preserves announcement
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.match(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-announcer"]')?.textContent || ''`),
      /いちじていし/
    );
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await sleep(40);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Clicking English Hint on correct reading card must pause auto-advance'
    );
    assert.match(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-announcer"]')?.textContent || ''`),
      /いちじていし/,
      'Hint pause announcement must survive render()'
    );

    // 5. Resume -> verify feedback overlay pauses timer immediately -> close leaves it paused
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'running'
    );
    await browser.evaluate(`document.querySelector('[data-testid="feedback-trigger-btn"]').click()`);
    await browser.waitForSelector('[data-testid="feedback-selection-layer"]');
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Opening feedback selection mode must pause auto-advance'
    );
    await browser.evaluate(`document.querySelector('[data-testid="feedback-cancel-pick-btn"]').click()`);
    await sleep(60);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Closing feedback selection mode must keep auto-advance paused'
    );

    // 5c. Learning Bank drawer & Rewards Hub drawer pause auto-advance cleanly
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'running'
    );
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Opening Learning Bank drawer must pause auto-advance'
    );
    await browser.evaluate(`document.querySelector('[data-testid="close-learning-bank-btn"]').click()`);
    await sleep(40);
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'running'
    );
    await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="rewards-hub-drawer"]');
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Opening Rewards Hub drawer must pause auto-advance'
    );
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    await sleep(40);

    // 5d. pagehide + bfcache pageshow(persisted:true) pauses timer and keeps bar intact
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    const bfcacheAudit = await browser.evaluate(`(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      const bar = document.querySelector('[data-testid="auto-advance-bar"]');
      return {
        hasBar: Boolean(bar),
        status: bar?.dataset?.autoAdvanceStatus || null,
        hasResumeBtn: Boolean(bar?.querySelector('[data-testid="auto-advance-toggle-run-btn"]')),
        hasPrefBtn: Boolean(bar?.querySelector('[data-testid="auto-advance-pref-btn"]')),
      };
    })()`);
    assert.equal(bfcacheAudit.hasBar, true, 'bfcache restore must preserve auto-advance bar');
    assert.equal(bfcacheAudit.status, 'paused', 'pagehide/pageshow must leave timer paused');
    assert.equal(bfcacheAudit.hasResumeBtn, true);
    assert.equal(bfcacheAudit.hasPrefBtn, true);

    // 5e. Pressing Enter while focused on Pause/Resume or Auto: ON/OFF must NOT trigger next_item
    const enterFocusAudit = await browser.evaluate(`(() => {
      const startItem = window.__KANJI_APP__.getState().card.itemId;
      const runBtn = document.querySelector('[data-testid="auto-advance-toggle-run-btn"]');
      runBtn.focus();
      runBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const afterRunEnter = window.__KANJI_APP__.getState().card.itemId;
      const prefBtn = document.querySelector('[data-testid="auto-advance-pref-btn"]');
      prefBtn.focus();
      prefBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const afterPrefEnter = window.__KANJI_APP__.getState().card.itemId;
      return { startItem, afterRunEnter, afterPrefEnter };
    })()`);
    assert.equal(enterFocusAudit.afterRunEnter, enterFocusAudit.startItem);
    assert.equal(enterFocusAudit.afterPrefEnter, enterFocusAudit.startItem);

    // 5f. Mobile viewport (390x844) layout check: zero horizontal overflow on .auto-advance-bar
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(60);
    const mobileOverflowAudit = await browser.evaluate(`(() => {
      const fb = document.querySelector('[data-testid="attempt-feedback"]').getBoundingClientRect();
      const bar = document.querySelector('[data-testid="auto-advance-bar"]');
      const barRect = bar.getBoundingClientRect();
      return {
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        barScrollOverflow: bar.scrollWidth - bar.clientWidth,
        barExceedsFeedback: barRect.right > fb.right + 1,
      };
    })()`);
    assert.ok(mobileOverflowAudit.docOverflow <= 1, `Mobile doc overflow: ${mobileOverflowAudit.docOverflow}`);
    assert.ok(mobileOverflowAudit.barScrollOverflow <= 1, `Mobile bar overflow: ${mobileOverflowAudit.barScrollOverflow}`);
    assert.equal(mobileOverflowAudit.barExceedsFeedback, false, 'Mobile bar must stay inside attempt-feedback');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(40);

    // 6. Resume and let real 2s countdown auto-advance g1-01 -> g1-02 (next sentence)
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    const secondItemId = await browser.evaluate(`window.__KANJI_APP__.getState().sessionProgress.stepsOverview[1].itemId`);
    const startWait = Date.now();
    let advanced = false;
    while (Date.now() - startWait < 4000) {
      const stateInfo = await browser.evaluate(`({
        itemId: window.__KANJI_APP__.getState().card?.itemId || null,
        status: window.__KANJI_APP__.getState().card?.attempt?.status || null,
        hasBar: Boolean(document.querySelector('[data-testid="auto-advance-bar"]')),
      })`);
      if (stateInfo.itemId === secondItemId && stateInfo.status === 'pending' && !stateInfo.hasBar) {
        advanced = true;
        break;
      }
      await sleep(120);
    }
    const elapsedAdvanceMs = Date.now() - startWait;
    assert.equal(advanced, true, `Auto-advance timer must move from g1-01 to ${secondItemId} within 4s (actual ${elapsedAdvanceMs}ms)`);

    // 7. Answer second card correctly, then manually click Next -> verify no double-advance after 2.8s
    const secondReading = await browser.evaluate(`window.__KANJI_APP__.getState().card.readingExercise.expectedReading`);
    const thirdItemId = await browser.evaluate(`window.__KANJI_APP__.getState().sessionProgress.stepsOverview[2].itemId`);
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = ${JSON.stringify(secondReading)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await sleep(2800);
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`),
      thirdItemId,
      'Manual Next click must cancel timer so no double-advance occurs'
    );

    // 8. Turn Auto-Advance OFF -> persists across reload -> stays disabled on correct answer -> re-enable cleanly
    const thirdReading = await browser.evaluate(`window.__KANJI_APP__.getState().card.readingExercise.expectedReading`);
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = ${JSON.stringify(thirdReading)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-pref-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'disabled'
    );
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="reading-card"]');
    const reloadedReading = await browser.evaluate(`window.__KANJI_APP__.getState().card.readingExercise.expectedReading`);
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = ${JSON.stringify(reloadedReading)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');
    const persistedOff = await browser.evaluate(`({
      status: document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus,
      runHidden: document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').hidden,
    })`);
    assert.equal(persistedOff.status, 'disabled', 'Auto-advance OFF preference must persist across reload');
    assert.equal(persistedOff.runHidden, true, 'Pause/Resume button must be hidden when auto-advance is OFF');

    // Re-enable -> switches immediately to running
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-pref-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'running'
    );

    // 9. Writing Mode: exact KanjiVG strokes -> auto-advance bar says つぎの漢字まで -> Teacher Guide toggle pauses timer
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const writeAudit = await browser.evaluate(`(async () => {
      const { parseSvgPathToPoints } = await import('/src/domain/strokeMatcher.js');
      const boxes = window.__KANJI_APP__.getState().card.writingExercise.boxes;
      const boxStrokes = boxes.map((b) =>
        b.strokeData.strokes.map((s) => parseSvgPathToPoints(s.d))
      );
      window.__KANJI_APP__.dispatchCommand('submit_writing', { boxStrokes, selfApproved: false });
      const bar = document.querySelector('[data-testid="auto-advance-bar"]');
      const labelBefore = bar?.querySelector('[data-testid="auto-advance-label"]')?.textContent?.trim() || '';
      const statusBefore = bar?.dataset?.autoAdvanceStatus || '';
      const guideBtn = document.querySelector('[data-testid="trace-ghost-toggle"]');
      guideBtn?.click();
      const statusAfterGuide = bar?.dataset?.autoAdvanceStatus || '';
      return { labelBefore, statusBefore, hasGuideBtn: Boolean(guideBtn), statusAfterGuide };
    })()`);
    assert.match(writeAudit.labelBefore, /^つぎの漢字(?:かんじ)?まで$/);
    assert.equal(writeAudit.statusBefore, 'running');
    assert.equal(writeAudit.hasGuideBtn, true);
    assert.equal(writeAudit.statusAfterGuide, 'paused', 'Toggling Teacher Guide on correct writing card must pause auto-advance');

    // 9b. Post-correct canvas drawing pauses auto-advance cleanly
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'running'
    );
    await browser.evaluate(`(() => {
      const c = document.querySelector('canvas[data-canvas-index="0"]');
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 20, clientY: r.top + 20, pointerId: 42, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 60, clientY: r.top + 20, pointerId: 42, pointerType: 'pen', isPrimary: true }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 60, clientY: r.top + 20, pointerId: 42, pointerType: 'pen', isPrimary: true }));
    })()`);
    await sleep(40);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Drawing on canvas after correct writing attempt must pause auto-advance'
    );

    // 9c. Post-correct Undo and Clear buttons also pause auto-advance cleanly
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    await browser.evaluate(`document.querySelector('[data-action="undo-box"][data-box-index="0"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Undo on correct writing card must pause auto-advance'
    );
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    await browser.evaluate(`document.querySelector('[data-action="clear-box"][data-box-index="0"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus`),
      'paused',
      'Clear on correct writing card must pause auto-advance'
    );

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



test('FB-002: Consolidated Check / Next button across Reading & Writing states, designs, viewports, keyboard & auto-advance', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-fb002-e2e-'));
  const fbStore = new FeedbackStore(tmpDir);
  const fbDispatcher = new FeedbackDispatcher({
    store: fbStore,
    workspaceDir: tmpDir,
    getAppBaseUrl: () => baseUrl,
    env: {},
  });
  const { server } = createAppServer({
    dataDir: tmpDir,
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    buildId: 'fb002-test-build',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  const pressEnter = async () => {
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      text: '\r',
    });
    await browser.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await sleep(60);
  };

  try {
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // 1. Reading pending: single Check button in .reading-input-row, no next-item-btn, 1 action-group in .action-bar
    const pendingReading = await browser.evaluate(`(() => {
      const rowBtns = [...document.querySelectorAll('.reading-input-row button')];
      const actionGroups = [...document.querySelectorAll('[data-testid="reading-card"] .action-bar .action-group')];
      return {
        rowBtnCount: rowBtns.length,
        rowBtnTestId: rowBtns[0]?.dataset?.testid || null,
        rowBtnType: rowBtns[0]?.getAttribute('type'),
        rowBtnDisabled: rowBtns[0]?.disabled,
        nextCount: document.querySelectorAll('[data-testid="next-item-btn"]').length,
        actionGroupCount: actionGroups.length,
      };
    })()`);
    assert.deepEqual(pendingReading, {
      rowBtnCount: 1,
      rowBtnTestId: 'reading-submit-btn',
      rowBtnType: 'submit',
      rowBtnDisabled: true,
      nextCount: 0,
      actionGroupCount: 1,
    });

    // 2. Reading incorrect: button remains Check (enabled for retry), no next-item-btn
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'ちがう';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');
    const incorrectReading = await browser.evaluate(`(() => ({
      status: window.__KANJI_APP__.getState().card.attempt.status,
      hasSubmitBtn: Boolean(document.querySelector('[data-testid="reading-submit-btn"]')),
      submitDisabled: document.querySelector('[data-testid="reading-submit-btn"]')?.disabled,
      nextCount: document.querySelectorAll('[data-testid="next-item-btn"]').length,
      inputDisabled: document.querySelector('[data-testid="reading-text-input"]').disabled,
    }))()`);
    assert.deepEqual(incorrectReading, {
      status: 'incorrect',
      hasSubmitBtn: true,
      submitDisabled: false,
      nextCount: 0,
      inputDisabled: false,
    });

    // 3. Reading correct: single button transforms to green Next Sentence →, auto-advance intact,
    //    programmatic form submit ignored, WCAG AA contrast & >=44x44px across all 3 designs & viewports
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'がっこう';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');

    const correctReading = await browser.evaluate(`(() => {
      const rowBtns = [...document.querySelectorAll('.reading-input-row button')];
      const nextBtn = document.querySelector('[data-testid="next-item-btn"]');
      const itemBefore = window.__KANJI_APP__.getState().card.itemId;
      document.querySelector('[data-action="reading-form"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      const itemAfterFormSubmit = window.__KANJI_APP__.getState().card.itemId;
      return {
        rowBtnCount: rowBtns.length,
        allNextCount: document.querySelectorAll('[data-testid="next-item-btn"]').length,
        hasSubmitBtn: Boolean(document.querySelector('[data-testid="reading-submit-btn"]')),
        actionBarNextCount: document.querySelectorAll('.action-bar [data-testid="next-item-btn"]').length,
        nextBtnType: nextBtn?.getAttribute('type'),
        nextBtnText: nextBtn?.textContent?.trim(),
        nextBtnHasSuccess: Boolean(nextBtn?.classList.contains('btn-success')),
        nextBtnDisabled: nextBtn?.disabled,
        nextBtnFocused: document.activeElement === nextBtn,
        inputDisabled: document.querySelector('[data-testid="reading-text-input"]').disabled,
        autoAdvanceStatus: document.querySelector('[data-testid="auto-advance-bar"]').dataset.autoAdvanceStatus,
        itemBefore,
        itemAfterFormSubmit,
      };
    })()`);
    assert.deepEqual(correctReading, {
      rowBtnCount: 1,
      allNextCount: 1,
      hasSubmitBtn: false,
      actionBarNextCount: 0,
      nextBtnType: 'button',
      nextBtnText: 'つぎの ぶんへ →',
      nextBtnHasSuccess: true,
      nextBtnDisabled: false,
      nextBtnFocused: true,
      inputDisabled: true,
      autoAdvanceStatus: 'running',
      itemBefore: 'g1-01',
      itemAfterFormSubmit: 'g1-01',
    });

    // Pause/Resume inside auto-advance bar leaves consolidated button untouched
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    assert.equal(
      await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]')?.textContent?.trim()`),
      'つぎの ぶんへ →'
    );

    // Check touch targets, WCAG AA contrast, and zero horizontal overflow across all 3 designs & 4 viewports
    for (const key of ['A', 'B', 'C']) {
      await browser.evaluate(`document.querySelector('[data-testid="design-switch-${key}"]').click()`);
      await sleep(40);
      for (const vp of [
        { width: 1280, height: 920, mobile: false },
        { width: 1024, height: 768, mobile: false },
        { width: 390, height: 844, mobile: true },
        { width: 280, height: 620, mobile: true },
      ]) {
        await browser.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 2,
          mobile: vp.mobile,
        });
        await sleep(30);
        const vpAudit = await browser.evaluate(`(() => {
          function parseRgb(str) {
            const m = str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
            return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
          }
          function lum([r, g, b]) {
            const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          }
          const btn = document.querySelector('[data-testid="next-item-btn"]');
          const r = btn.getBoundingClientRect();
          const cs = getComputedStyle(btn);
          const fg = lum(parseRgb(cs.color));
          const bg = lum(parseRgb(cs.backgroundColor));
          return {
            w: Math.round(r.width),
            h: Math.round(r.height),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            btnRight: Math.round(r.right),
            vpWidth: window.innerWidth,
            contrast: Math.round(((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)) * 100) / 100,
          };
        })()`);
        assert.ok(vpAudit.w >= 44 && vpAudit.h >= 44, `FB-002 (${key} ${vp.width}px): button < 44px: ${JSON.stringify(vpAudit)}`);
        assert.ok(vpAudit.contrast >= 4.5, `FB-002 (${key} ${vp.width}px): contrast < 4.5: ${vpAudit.contrast}`);
        assert.ok(vpAudit.overflow <= 1, `FB-002 (${key} ${vp.width}px): doc overflow ${vpAudit.overflow}px`);
        assert.ok(vpAudit.btnRight <= vpAudit.vpWidth + 1, `FB-002 (${key} ${vp.width}px): button clips past viewport right`);
      }
    }

    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(30);

    // 4. Resume auto-advance, click consolidated Next Sentence → manually -> cancels timer (no double-advance!)
    await browser.evaluate(`document.querySelector('[data-testid="auto-advance-toggle-run-btn"]').click()`);
    const secondItemId = await browser.evaluate(`window.__KANJI_APP__.getState().sessionProgress.stepsOverview[1].itemId`);
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await sleep(40);
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`), secondItemId);
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getAutoAdvance().status`), 'idle');
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="reading-submit-btn"]'))`), true);
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid="next-item-btn"]').length`), 0);

    // 5. Reading Give Up -> transforms to Next Sentence → without auto-advance, Enter advances cleanly
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await sleep(40);
    const gaveUpReading = await browser.evaluate(`(() => ({
      hasSubmitBtn: Boolean(document.querySelector('[data-testid="reading-submit-btn"]')),
      nextText: document.querySelector('[data-testid="next-item-btn"]')?.textContent?.trim(),
      hasAutoBar: Boolean(document.querySelector('[data-testid="auto-advance-bar"]')),
      activeIsBtn: document.activeElement === document.querySelector('[data-testid="next-item-btn"]'),
    }))()`);
    assert.deepEqual(gaveUpReading, {
      hasSubmitBtn: false,
      nextText: 'つぎの ぶんへ →',
      hasAutoBar: false,
      activeIsBtn: false,
    });
    await pressEnter();
    const thirdItemId = await browser.evaluate(`window.__KANJI_APP__.getState().sessionProgress.stepsOverview[2].itemId`);
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`), thirdItemId);

    // 6. 4-Choice Hint correct choice -> transforms single button to Next Sentence →; pressing Enter while focused on button advances ONCE
    await browser.evaluate(`document.querySelector('[data-testid="choice-hint-btn"]').click()`);
    await sleep(40);
    const thirdExpected = await browser.evaluate(`window.__KANJI_APP__.getState().card.readingExercise.expectedReading`);
    await browser.evaluate(`document.querySelector('[data-testid="reading-choice-' + ${JSON.stringify(thirdExpected)} + '"]').click()`);
    await sleep(40);
    assert.equal(await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]')?.textContent?.trim()`), 'つぎの ぶんへ →');
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid="reading-submit-btn"]').length`), 0);
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').focus()`);
    await pressEnter();
    const fourthItemId = await browser.evaluate(`window.__KANJI_APP__.getState().sessionProgress.stepsOverview[3].itemId`);
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`), fourthItemId);

    // 7. Writing Mode consolidation: pending -> incorrect -> correct -> gave_up -> session complete
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    const writingPending = await browser.evaluate(`(() => ({
      hasCheckBtn: Boolean(document.querySelector('[data-testid="check-writing-btn"]')),
      nextCount: document.querySelectorAll('[data-testid="next-item-btn"]').length,
      actionGroupCount: document.querySelectorAll('[data-testid="writing-canvas-pane"] .action-bar .action-group').length,
    }))()`);
    assert.deepEqual(writingPending, { hasCheckBtn: true, nextCount: 0, actionGroupCount: 1 });

    // Wrong strokes -> Check My Kanji stays + self-approve appears, no Next Word →
    await browser.evaluate(`(() => {
      document.querySelectorAll('canvas[data-canvas-index]').forEach((c, idx) => {
        const r = c.getBoundingClientRect();
        c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: r.left + 20, clientY: r.top + 20, pointerId: 30 + idx, pointerType: 'pen', isPrimary: true }));
        c.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 70, clientY: r.top + 20, pointerId: 30 + idx, pointerType: 'pen', isPrimary: true }));
        c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r.left + 70, clientY: r.top + 20, pointerId: 30 + idx, pointerType: 'pen', isPrimary: true }));
      });
      document.querySelector('[data-testid="check-writing-btn"]').click();
    })()`);
    await sleep(40);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="check-writing-btn"]'))`), true);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="self-approve-btn"]'))`), false);
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid="next-item-btn"]').length`), 0);

    // Draw accurate strokes on retry -> consolidates into single green Next Word → with auto-advance bar
    await browser.evaluate(`(() => {
      const boxes = window.__KANJI_APP__.getState().card.writingExercise.boxes;
      const svgNs = 'http://www.w3.org/2000/svg';
      const svgTmp = document.createElementNS(svgNs, 'svg');
      svgTmp.style.position = 'fixed';
      svgTmp.style.left = '-9999px';
      document.body.appendChild(svgTmp);
      boxes.forEach((box, idx) => {
        document.querySelector('[data-action="clear-box"][data-box-index="' + idx + '"]').click();
        const c = document.querySelector('[data-testid="kanji-canvas-' + idx + '"]');
        const r = c.getBoundingClientRect();
        box.strokeData.strokes.forEach((st) => {
          const p = document.createElementNS(svgNs, 'path');
          p.setAttribute('d', st.d);
          svgTmp.appendChild(p);
          const len = p.getTotalLength();
          const pts = [];
          for (let k = 0; k <= 8; k++) {
            const pt = p.getPointAtLength((len * k) / 8);
            pts.push({ x: (pt.x / 109) * 100, y: (pt.y / 109) * 100 });
          }
          const mk = (type, pt) => new PointerEvent(type, {
            bubbles: true, cancelable: true, pointerId: 40 + idx, pointerType: 'pen', isPrimary: true, pressure: 0.65, button: 0,
            clientX: r.left + (pt.x / 100) * r.width, clientY: r.top + (pt.y / 100) * r.height,
          });
          c.dispatchEvent(mk('pointerdown', pts[0]));
          for (let i = 1; i < pts.length; i++) c.dispatchEvent(mk('pointermove', pts[i]));
          c.dispatchEvent(mk('pointerup', pts[pts.length - 1]));
          p.remove();
        });
      });
      svgTmp.remove();
      document.querySelector('[data-testid="check-writing-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');
    const writingCorrect = await browser.evaluate(`(() => {
      const btn = document.querySelector('[data-testid="next-item-btn"]');
      const r = btn.getBoundingClientRect();
      return {
        hasCheckBtn: Boolean(document.querySelector('[data-testid="check-writing-btn"]')),
        hasSelfApproveBtn: Boolean(document.querySelector('[data-testid="self-approve-btn"]')),
        nextCount: document.querySelectorAll('[data-testid="next-item-btn"]').length,
        nextText: btn?.textContent?.trim(),
        nextHasSuccess: Boolean(btn?.classList.contains('btn-success')),
        hintHidden: Boolean(document.querySelector('[data-testid="check-boxes-hint"]')?.hidden),
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    })()`);
    assert.equal(writingCorrect.hasCheckBtn, false);
    assert.equal(writingCorrect.hasSelfApproveBtn, false);
    assert.equal(writingCorrect.nextCount, 1);
    assert.equal(writingCorrect.nextText, 'つぎの ことばへ →');
    assert.equal(writingCorrect.nextHasSuccess, true);
    assert.equal(writingCorrect.hintHidden, true);
    assert.ok(writingCorrect.w >= 44 && writingCorrect.h >= 44);

    // Advance -> Give Up on next writing card -> Next Word → with stroke order demo, no auto-advance
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await browser.waitForSelector('canvas[data-canvas-index="0"]');
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getAutoAdvance().status`), 'idle');
    await browser.evaluate(`document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click()`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    const writingGiveUp = await browser.evaluate(`(() => ({
      hasCheckBtn: Boolean(document.querySelector('[data-testid="check-writing-btn"]')),
      nextText: document.querySelector('[data-testid="next-item-btn"]')?.textContent?.trim(),
      hasAutoBar: Boolean(document.querySelector('[data-testid="auto-advance-bar"]')),
    }))()`);
    assert.deepEqual(writingGiveUp, { hasCheckBtn: false, nextText: 'つぎの ことばへ →', hasAutoBar: false });

    // Advance through remaining items via consolidated button -> Session Complete renders cleanly
    const remaining = await browser.evaluate(`(() => {
      const sp = window.__KANJI_APP__.getState().sessionProgress;
      return sp.totalItems - sp.currentIndex;
    })()`);
    for (let i = 0; i < remaining; i += 1) {
      await browser.evaluate(`(() => {
        if (!document.querySelector('[data-testid="next-item-btn"]')) {
          document.querySelector('[data-testid="giveup-btn"]').click(); document.querySelector('[data-testid="giveup-btn"]').click();
        }
      })()`);
      await sleep(20);
      await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
      await sleep(20);
    }
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid="next-item-btn"]').length`), 0);

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});



test('FB-003: reading incorrect feedback dynamically reflects active English and 4-Choice hints in DOM and across reload', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-fb003-e2e-'));
  const fbStore = new FeedbackStore(tmpDir);
  const fbDispatcher = new FeedbackDispatcher({
    store: fbStore,
    workspaceDir: tmpDir,
    getAppBaseUrl: () => baseUrl,
    env: {},
  });
  const { server } = createAppServer({
    dataDir: tmpDir,
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    buildId: 'fb003-test-build',
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  const readFeedbackBanner = async () =>
    browser.evaluate(`(() => {
      const fb = document.querySelector('[data-testid="attempt-feedback"]');
      if (!fb) return null;
      return {
        itemId: window.__KANJI_APP__.getState().card.itemId,
        design: window.__KANJI_APP__.getState().designCandidate.slug,
        hintVisible: window.__KANJI_APP__.getState().card.hint.visible,
        choiceHintVisible: window.__KANJI_APP__.getState().card.readingExercise.choiceHintVisible,
        ja: fb.querySelector('.feedback-ja')?.textContent?.trim() || '',
        hasFeedbackEn: Boolean(fb.querySelector('.feedback-en')),
      };
    })()`);

  try {
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await sleep(40);

    // Advance to g1-04 (山川) matching exact FB-003 context
    for (let i = 0; i < 10; i += 1) {
      const currentId = await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`);
      if (currentId === 'g1-04') break;
      await browser.evaluate(`document.querySelector('[data-testid="skip-btn"]').click()`);
      await sleep(30);
    }
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`), 'g1-04');
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().designCandidate.slug`),
      'pencil-workbench'
    );

    // 1. Exact FB-003 flow: activate 4-Choice Hint first, then click a wrong choice -> omits 4-Choice Hint
    await browser.evaluate(`document.querySelector('[data-testid="choice-hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-choices"]');
    await browser.evaluate(`(() => {
      const expected = window.__KANJI_APP__.getState().card.readingExercise.expectedReading;
      const wrongBtn = [...document.querySelectorAll('[data-action="choose-reading"]')]
        .find((b) => b.dataset.reading !== expected);
      wrongBtn.click();
    })()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');

    const choiceOnlyBanner = await readFeedbackBanner();
    assert.deepEqual(choiceOnlyBanner, {
      itemId: 'g1-04',
      design: 'pencil-workbench',
      hintVisible: false,
      choiceHintVisible: true,
      ja: 'おしい！もういちど考かんがえるか、英語えいごヒントを見てみよう。',
      hasFeedbackEn: false,
    });

    // Reloading persists the accurate 4-choice-only banner
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="attempt-feedback"]');
    assert.deepEqual(await readFeedbackBanner(), choiceOnlyBanner);

    // 2. Activating English Hint after wrong 4-Choice attempt updates banner live to omit BOTH hints
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    const bothAfterChoiceBanner = await readFeedbackBanner();
    assert.deepEqual(bothAfterChoiceBanner, {
      itemId: 'g1-04',
      design: 'pencil-workbench',
      hintVisible: true,
      choiceHintVisible: true,
      ja: 'おしい！もういちど考かんがえるか、「こたえをみる」でよみかたを見てみよう。',
      hasFeedbackEn: false,
    });

    // 3. Fresh card: wrong typed attempt with neither hint -> suggests both; English Hint -> omits English; 4-Choice -> omits both
    await browser.evaluate(`document.querySelector('[data-testid="skip-btn"]').click()`);
    await sleep(40);
    const nextItemId = await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`);
    assert.notEqual(nextItemId, 'g1-04');

    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'ちがう';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');
    assert.deepEqual(await readFeedbackBanner(), {
      itemId: nextItemId,
      design: 'pencil-workbench',
      hintVisible: false,
      choiceHintVisible: false,
      ja: 'おしい！もういちど考かんがえるか、英語えいごヒント・4つのヒントを見てみよう。',
      hasFeedbackEn: false,
    });

    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    assert.deepEqual(await readFeedbackBanner(), {
      itemId: nextItemId,
      design: 'pencil-workbench',
      hintVisible: true,
      choiceHintVisible: false,
      ja: 'おしい！もういちど考かんがえるか、4つのヒントを見てみよう。',
      hasFeedbackEn: false,
    });

    await browser.evaluate(`document.querySelector('[data-testid="choice-hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-choices"]');
    assert.deepEqual(await readFeedbackBanner(), {
      itemId: nextItemId,
      design: 'pencil-workbench',
      hintVisible: true,
      choiceHintVisible: true,
      ja: 'おしい！もういちど考かんがえるか、「こたえをみる」でよみかたを見てみよう。',
      hasFeedbackEn: false,
    });

    // 4. Fresh card: English Hint activated BEFORE wrong typed submit -> omits English Hint immediately
    await browser.evaluate(`document.querySelector('[data-testid="skip-btn"]').click()`);
    await sleep(40);
    const thirdItemId = await browser.evaluate(`window.__KANJI_APP__.getState().card.itemId`);
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'ちがう';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="attempt-feedback"]');
    assert.deepEqual(await readFeedbackBanner(), {
      itemId: thirdItemId,
      design: 'pencil-workbench',
      hintVisible: true,
      choiceHintVisible: false,
      ja: 'おしい！もういちど考かんがえるか、4つのヒントを見てみよう。',
      hasFeedbackEn: false,
    });

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('Track 2 Kid-First Mode & L01 Layout: ?builder=1 gate, masked Listen, 2-tap Give Up, 2-try teacher guide, Pencil-Only touch alert, clickable Practice List & Mobile above-fold fit', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-track2-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  try {
    // 1. Default `/` (Kid Mode, NO ?builder=1) hides all developer/studio controls & shows audio controls
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await sleep(150);

    const kidModeAudit = await browser.evaluate(`(() => ({
      isBuilder: window.__KANJI_APP__.isBuilderMode(),
      hasDesignSwitchA: Boolean(document.querySelector('[data-testid="design-switch-A"]')),
      hasStudioLink: Boolean(document.querySelector('[data-testid="open-prototypes-link"]')),
      hasFeedbackBtn: Boolean(document.querySelector('[data-testid="feedback-trigger-btn"]')),
      hasFuriganaBadge: Boolean(document.querySelector('[data-testid="furigana-rule-badge"]')),
      hasListenBtn: Boolean(document.querySelector('[data-testid="listen-sentence-btn"]')),
      listenMaskedBefore: document.querySelector('[data-testid="listen-sentence-btn"]')?.dataset?.audioMasked,
      hasSoundBtn: Boolean(document.querySelector('[data-testid="sound-toggle-btn"]')),
    }))()`);
    assert.deepEqual(kidModeAudit, {
      isBuilder: false,
      hasDesignSwitchA: false,
      hasStudioLink: false,
      hasFeedbackBtn: false,
      hasFuriganaBadge: false,
      hasListenBtn: true,
      listenMaskedBefore: 'true',
      hasSoundBtn: true,
    });

    // 2. Reading KID-08: typing "school" nudges without penalizing bank; "gakkou!" succeeds & unmasks Listen
    const readingForgiveAudit = await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = 'school';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      const afterEnglish = {
        status: window.__KANJI_APP__.getState().card.attempt.status,
        bankCount: window.__KANJI_APP__.getState().learningBank.allGrades.activeCount,
        feedbackJa: document.querySelector('[data-testid="attempt-feedback"] .feedback-ja')?.textContent || '',
      };

      const input2 = document.querySelector('[data-testid="reading-text-input"]');
      input2.value = 'gakkou!';
      input2.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
      const afterPunct = {
        status: window.__KANJI_APP__.getState().card.attempt.status,
        listenMaskedAfter: document.querySelector('[data-testid="listen-sentence-btn"]')?.dataset?.audioMasked,
      };
      return { afterEnglish, afterPunct };
    })()`);
    assert.equal(readingForgiveAudit.afterEnglish.status, 'pending');
    assert.equal(readingForgiveAudit.afterEnglish.bankCount, 0);
    assert.match(readingForgiveAudit.afterEnglish.feedbackJa, /いみだよ/);
    assert.equal(readingForgiveAudit.afterPunct.status, 'correct');
    assert.equal(readingForgiveAudit.afterPunct.listenMaskedAfter, 'false');

    // 3. Writing KID-02, KID-03, KID-14, KID-17: Pencil-Only touch alert, 2-tap Give Up, 1-at-a-time stroke tabs, Trace Check
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    await sleep(150);

    const writingKidAudit = await browser.evaluate(`(() => {
      // Enable Apple Pencil Only -> dispatch touch -> verify inline alert & Allow Finger recovery
      document.querySelector('[data-testid="pencil-only-toggle"]').click();
      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]');
      const rect = c0.getBoundingClientRect();
      c0.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, cancelable: true, pointerId: 99, pointerType: 'touch',
        clientX: rect.left + 40, clientY: rect.top + 40, button: 0,
      }));
      const alertVisible = !document.querySelector('[data-testid="pencil-only-touch-alert"]')?.hidden;
      document.querySelector('[data-testid="allow-finger-btn"]').click();
      const pencilOnlyAfterAllow = window.__KANJI_APP__.getState().preferences.pencilOnly;

      // 2-tap Give Up guard: 1st tap arms only, 2nd tap reveals 1-at-a-time Stroke Guide tabs
      document.querySelector('[data-testid="giveup-btn"]').click();
      const armedAfter1 = document.querySelector('[data-testid="giveup-btn"]')?.dataset?.giveupArmed;
      const statusAfter1 = window.__KANJI_APP__.getState().card.attempt.status;
      document.querySelector('[data-testid="giveup-btn"]').click();
      const statusAfter2 = window.__KANJI_APP__.getState().card.attempt.status;
      const tabCount = document.querySelectorAll('[data-action="select-stroke-char"]').length;
      const hasCheckTraceBtn = Boolean(document.querySelector('[data-testid="check-trace-btn"]'));
      return { alertVisible, pencilOnlyAfterAllow, armedAfter1, statusAfter1, statusAfter2, tabCount, hasCheckTraceBtn };
    })()`);
    assert.deepEqual(writingKidAudit, {
      alertVisible: true,
      pencilOnlyAfterAllow: false,
      armedAfter1: 'true',
      statusAfter1: 'pending',
      statusAfter2: 'gave_up',
      tabCount: 2,
      hasCheckTraceBtn: true,
    });

    // 4. KID-09: Clickable Practice List item launches reinforcement directly for that item
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    const bankClickAudit = await browser.evaluate(`(() => {
      const cardBtn = document.querySelector('[data-action="practice-bank-item"]');
      const isButton = cardBtn?.tagName === 'BUTTON';
      const targetId = cardBtn?.dataset?.itemId || null;
      cardBtn?.click();
      const st = window.__KANJI_APP__.getState();
      return { isButton, targetId, source: st.sessionProgress.source, activeItemId: st.card?.itemId };
    })()`);
    assert.equal(bankClickAudit.isButton, true);
    assert.equal(bankClickAudit.source, 'reinforcement');
    assert.equal(bankClickAudit.activeItemId, bankClickAudit.targetId);

    // 5. KID-06: Mobile 390x844 compact chrome keeps Reading input & Writing Box 1 cleanly visible above the 844px fold!
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await sleep(150);
    const mobileReadingRects = await browser.evaluate(`(() => {
      const input = document.querySelector('[data-testid="reading-text-input"]').getBoundingClientRect();
      const card = document.querySelector('[data-testid="reading-card"]').getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        cardTop: Math.round(card.top),
        inputBottom: Math.round(input.bottom),
      };
    })()`);
    assert.equal(mobileReadingRects.overflowX, false, 'Mobile Reading must have zero horizontal overflow');
    assert.ok(mobileReadingRects.cardTop < 260, `Mobile chrome too tall: cardTop=${mobileReadingRects.cardTop}px`);
    assert.ok(mobileReadingRects.inputBottom <= 844, `Mobile Reading input pushed below 844px fold: bottom=${mobileReadingRects.inputBottom}px`);

    await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    await sleep(150);
    const mobileWritingRects = await browser.evaluate(`(() => {
      const box0 = document.querySelector('[data-testid="kanji-canvas-0"]').getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        box0Top: Math.round(box0.top),
      };
    })()`);
    assert.equal(mobileWritingRects.overflowX, false, 'Mobile Writing must have zero horizontal overflow');
    assert.ok(mobileWritingRects.box0Top < 760, `Mobile Writing Box 1 should start above fold, got top=${mobileWritingRects.box0Top}px`);

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-004: Reading mode incrementally reduces coins & breakdown chip on repeated errors (with hint & across reload)', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb004-'));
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
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    await browser.evaluate(`window.localStorage.clear()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-text-input"]');

    // Advance to g1-04 (山川) in Reading mode
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="mode-btn-reading"]').click();
      while (window.__KANJI_APP__.getState().card?.itemId !== 'g1-04') {
        document.querySelector('[data-testid="skip-btn"]').click();
      }
    })()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');

    const submitReading = async (value) => {
      await browser.evaluate(`(() => {
        const input = document.querySelector('[data-testid="reading-text-input"]');
        input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('[data-testid="reading-submit-btn"]').click();
      })()`);
    };

    // 2 wrong attempts -> hint -> correct ("やまかわ") => +4 コイン!
    await submitReading('ちがういち');
    await submitReading('ちがうに');
    await browser.evaluate(`document.querySelector('[data-testid="hint-btn"]').click()`);
    await submitReading('やまかわ');
    await browser.waitForSelector('[data-testid="coin-award-badge"]');

    const after2Errors = await browser.evaluate(`({
      itemId: window.__KANJI_APP__.getState().card.itemId,
      failedAttempts: window.__KANJI_APP__.getState().card.attempt.readingFailedAttempts,
      badgeText: document.querySelector('[data-testid="coin-award-badge"]')?.textContent?.trim(),
      badgeDelta: document.querySelector('[data-testid="coin-award-badge"] .coin-delta-pill')?.textContent?.trim(),
      chipText: document.querySelector('[data-testid="coin-award-badge"] .coin-breakdown-chip')?.textContent?.trim(),
      topbarCoins: document.querySelector('[data-testid="topbar-coin-count"]')?.textContent?.trim(),
    })`);
    assert.equal(after2Errors.itemId, 'g1-04');
    assert.equal(after2Errors.failedAttempts, 2);
    assert.equal(after2Errors.badgeDelta, '🪙 +4 コイン!');
    assert.equal(after2Errors.chipText, 'がんばり（2かいまちがい） +4');
    assert.equal(after2Errors.topbarCoins, '4');
    assert.equal(after2Errors.badgeText.includes('がんばりコイン'), false);
    assert.equal((after2Errors.badgeText.match(/コイン/g) || []).length, 1);

    // Advance to next card -> readingFailedAttempts resets to 0
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    assert.equal(
      await browser.evaluate(`window.__KANJI_APP__.getState().card.attempt.readingFailedAttempts`),
      0
    );

    // 3 wrong attempts -> reload page -> confirm persisted readingFailedAttempts=3 -> solve => +3 コイン! (total 7)
    await submitReading('まちがい1');
    await submitReading('まちがい2');
    await submitReading('まちがい3');
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    const afterReload = await browser.evaluate(`({
      failedAttempts: window.__KANJI_APP__.getState().card.attempt.readingFailedAttempts,
      coins: window.__KANJI_APP__.getState().rewards.coins,
      expectedReading: window.__KANJI_APP__.getState().card.readingExercise.expectedReading,
    })`);
    assert.equal(afterReload.failedAttempts, 3);
    assert.equal(afterReload.coins, 4);

    await submitReading(afterReload.expectedReading);
    await browser.waitForSelector('[data-testid="coin-award-badge"]');
    const after3Errors = await browser.evaluate(`({
      badgeText: document.querySelector('[data-testid="coin-award-badge"]')?.textContent?.trim(),
      badgeDelta: document.querySelector('[data-testid="coin-award-badge"] .coin-delta-pill')?.textContent?.trim(),
      chipText: document.querySelector('[data-testid="coin-award-badge"] .coin-breakdown-chip')?.textContent?.trim(),
      topbarCoins: document.querySelector('[data-testid="topbar-coin-count"]')?.textContent?.trim(),
    })`);
    assert.equal(after3Errors.badgeDelta, '🪙 +3 コイン!');
    assert.equal(after3Errors.chipText, 'がんばり（3かいまちがい） +3');
    assert.equal(after3Errors.topbarCoins, '7');
    assert.equal(after3Errors.badgeText.includes('がんばりコイン'), false);
    assert.equal((after3Errors.badgeText.match(/コイン/g) || []).length, 1);

    // Rewards Hub coin-rules-strip documents the reading retry rule
    await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="rewards-wallet-hero"]');
    const rulesStripText = await browser.evaluate(
      `document.querySelector('.coin-rules-strip')?.textContent || ''`
    );
    assert.match(rulesStripText, /がんばり \+5/);
    assert.equal(rulesStripText.includes('がんばりコイン'), false);
    assert.match(rulesStripText, /読み2回目〜 -1ずつ \(最低\+1\)/);

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-006: morpheme-tiles label and chips align cleanly without staggered wrapping across viewports', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb006-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  async function measureMorphemeTiles() {
    return browser.evaluate(`(() => {
      const toRect = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return {
          left: b.left,
          top: b.top,
          right: b.right,
          bottom: b.bottom,
          width: b.width,
          height: b.height,
          centerY: b.top + b.height / 2,
        };
      };
      const row = document.querySelector('[data-testid="morpheme-tiles"]');
      const pane = document.querySelector('[data-testid="writing-prompt-pane"], [data-testid="reading-card"]');
      const label = row?.querySelector('.morpheme-label');
      const chips = Array.from(row?.querySelectorAll('.morpheme-chip') || []);
      return {
        design: document.body.dataset.design,
        itemId: window.__KANJI_APP__?.getState()?.card?.itemId,
        mode: window.__KANJI_APP__?.getState()?.card?.mode,
        attemptStatus: window.__KANJI_APP__?.getState()?.card?.attempt?.status,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        paneRect: toRect(pane),
        rowRect: toRect(row),
        labelRect: toRect(label),
        chips: chips.map((chip) => ({
          text: chip.textContent.trim().replace(/\\s+/g, ' '),
          clipped: chip.scrollWidth > chip.clientWidth + 1,
          rect: toRect(chip),
          innerCenters: Array.from(chip.children).map((child) => ({
            cls: child.className,
            centerY: toRect(child).centerY,
          })),
        })),
      };
    })()`);
  }

  async function navigateAndSolveWriting({ width, height, grade, itemId, mobile = false }) {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="current-grade-indicator"]');
    await browser.evaluate(`(async () => {
      window.localStorage.clear();
      const app = window.__KANJI_APP__;
      app.dispatchCommand('select_grade', { grade: ${grade} });
      app.dispatchCommand('set_mode', { mode: 'writing' });
      let guard = 0;
      while (app.getState().card?.itemId !== ${JSON.stringify(itemId)} && guard++ < 40) {
        app.dispatchCommand('skip_item', {});
      }
      const { parseSvgPathToPoints } = await import('/src/domain/strokeMatcher.js');
      const boxes = app.getState().card.writingExercise.boxes;
      const boxStrokes = boxes.map((b) =>
        b.strokeData.strokes.map((s) => parseSvgPathToPoints(s.d))
      );
      app.dispatchCommand('submit_writing', { boxStrokes, selfApproved: false });
    })()`);
    await browser.waitForSelector('[data-testid="morpheme-tiles"]');
    await sleep(100);
  }

  try {
    // 1. Exact FB-006 repro: 1407x1083 pencil-workbench writing g1-07 (森林) correct
    await navigateAndSolveWriting({ width: 1407, height: 1083, grade: 1, itemId: 'g1-07' });
    const g107Desktop = await measureMorphemeTiles();
    assert.equal(g107Desktop.design, 'pencil-workbench');
    assert.equal(g107Desktop.itemId, 'g1-07');
    assert.equal(g107Desktop.attemptStatus, 'correct');
    assert.equal(g107Desktop.overflowX, false);
    assert.equal(g107Desktop.chips.length, 2);
    assert.ok(g107Desktop.labelRect, 'morpheme-label must exist');
    const assertCleanMorphemeRow = (snap, ctx) => {
      const inlineAligned =
        Math.abs(snap.labelRect.centerY - snap.chips[0].rect.centerY) <= 2 &&
        Math.abs(snap.chips[0].rect.top - snap.chips[1].rect.top) <= 1;
      const wrappedFlushLeft =
        Math.abs(snap.labelRect.left - snap.chips[0].rect.left) <= 1 &&
        snap.chips[0].rect.top >= snap.labelRect.bottom - 1 &&
        Math.abs(snap.chips[0].rect.top - snap.chips[1].rect.top) <= 1;
      assert.ok(
        inlineAligned || wrappedFlushLeft,
        `${ctx}: label and chips must stay aligned on one row or wrap flush-left (label=${JSON.stringify(snap.labelRect)}, chip0=${JSON.stringify(snap.chips[0].rect)}, chip1=${JSON.stringify(snap.chips[1].rect)})`
      );
    };
    assertCleanMorphemeRow(g107Desktop, 'g1-07 desktop');
    assert.ok(
      Math.abs(g107Desktop.chips[0].rect.height - g107Desktop.chips[1].rect.height) <= 1,
      'Chips on the same row must have identical height'
    );
    assert.ok(
      g107Desktop.rowRect.height <= 64,
      `Wrapped g1-07 morpheme-tiles height should be compact (got ${g107Desktop.rowRect.height})`
    );
    for (const chip of g107Desktop.chips) {
      assert.equal(chip.clipped, false, `Chip must not clip: ${chip.text}`);
      assert.ok(chip.rect.right <= g107Desktop.rowRect.right + 1, `Chip must stay inside row bounds: ${chip.text}`);
      for (const inner of chip.innerCenters) {
        assert.ok(
          Math.abs(inner.centerY - chip.rect.centerY) <= 2,
          `Inner element ${inner.cls} must be vertically centered in chip ${chip.text}`
        );
      }
    }

    // 2. Reading mode g1-07 at 1407x1083: label + compact chips stay on a single horizontal row
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'reading' })`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      let guard = 0;
      while (app.getState().card?.itemId !== 'g1-07' && guard++ < 40) {
        app.dispatchCommand('skip_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="morpheme-tiles"]');
    const g107Reading = await measureMorphemeTiles();
    assert.equal(g107Reading.overflowX, false);
    assert.equal(g107Reading.chips.length, 2);
    assert.ok(
      Math.abs(g107Reading.labelRect.centerY - g107Reading.chips[0].rect.centerY) <= 2,
      'Reading mode label and chips must align vertically on one row'
    );
    assert.ok(
      Math.abs(g107Reading.chips[0].rect.top - g107Reading.chips[1].rect.top) <= 1,
      'Reading mode chips must share one row'
    );

    // 3. 3-morpheme item g3-01 (図書館) at 1407x1083: flush-left axis across label, row 1, and row 2
    await navigateAndSolveWriting({ width: 1407, height: 1083, grade: 3, itemId: 'g3-01' });
    const g301Desktop = await measureMorphemeTiles();
    assert.equal(g301Desktop.overflowX, false);
    assert.equal(g301Desktop.chips.length, 3);
    assertCleanMorphemeRow(g301Desktop, 'g3-01 desktop');
    const g301Inline = Math.abs(g301Desktop.labelRect.centerY - g301Desktop.chips[0].rect.centerY) <= 2;
    assert.ok(
      g301Inline
        ? Math.abs(g301Desktop.chips[0].rect.top - g301Desktop.chips[2].rect.top) <= 1 ||
            Math.abs(g301Desktop.labelRect.left - g301Desktop.chips[2].rect.left) <= 1
        : Math.abs(g301Desktop.labelRect.left - g301Desktop.chips[2].rect.left) <= 1,
      'Third chip must stay aligned cleanly on row 1 or flush-left on row 2'
    );
    assert.ok(g301Desktop.chips.every((c) => !c.clipped && c.rect.right <= g301Desktop.rowRect.right + 1));

    // 4. iPad landscape (1024x768) & mobile (390x844) writing g1-07: both chips share row below label
    for (const vp of [
      { width: 1024, height: 768, mobile: false, label: 'iPad landscape' },
      { width: 390, height: 844, mobile: true, label: 'mobile 390' },
    ]) {
      await navigateAndSolveWriting({ width: vp.width, height: vp.height, grade: 1, itemId: 'g1-07', mobile: vp.mobile });
      const res = await measureMorphemeTiles();
      assert.equal(res.overflowX, false, `${vp.label} must not overflow horizontally`);
      assert.equal(res.chips.length, 2);
      assertCleanMorphemeRow(res, vp.label);
      assert.ok(
        res.chips.every((c) => !c.clipped && c.rect.right <= res.rowRect.right + 1),
        `${vp.label}: chips must not clip or overflow row`
      );
    }

    // 5. Ultra-narrow mobile (320x640) longest meaning item g5-02 (歴史): wraps inside chip, zero overflow
    await navigateAndSolveWriting({ width: 320, height: 640, grade: 5, itemId: 'g5-02', mobile: true });
    const g502Narrow = await measureMorphemeTiles();
    assert.equal(g502Narrow.overflowX, false);
    assert.equal(g502Narrow.chips.length, 2);
    const g502Inline =
      Math.abs(g502Narrow.labelRect.centerY - g502Narrow.chips[0].rect.centerY) <= 2 &&
      Math.abs(g502Narrow.chips[0].rect.top - g502Narrow.chips[1].rect.top) <= 1;
    const g502Wrapped =
      Math.abs(g502Narrow.labelRect.left - g502Narrow.chips[0].rect.left) <= 1 &&
      Math.abs(g502Narrow.labelRect.left - g502Narrow.chips[1].rect.left) <= 1;
    assert.ok(g502Inline || g502Wrapped, 'g5-02 narrow 320px must stay cleanly inline or flush-left stacked');
    assert.ok(g502Narrow.chips.every((c) => !c.clipped && c.rect.right <= g502Narrow.rowRect.right + 1));

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-007: section transition notice is consolidated into the session progress strip across modes, reloads, and viewports', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb007-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  async function measureTransitionStrip() {
    return browser.evaluate(`(() => {
      const toRect = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return {
          left: b.left,
          top: b.top,
          right: b.right,
          bottom: b.bottom,
          width: b.width,
          height: b.height,
        };
      };
      const strip = document.querySelector('[data-testid="session-strip"]');
      const notice = strip?.querySelector('[data-testid="session-transition-notice"]');
      const jaEl = notice?.querySelector('strong');
      const enEl = notice?.querySelector('.session-transition-en');
      const progress = strip?.querySelector('[role="progressbar"]');
      const pane = document.querySelector('[data-testid="writing-prompt-pane"], [data-testid="reading-card"]');
      const primaryBtn = document.querySelector('[data-testid="check-writing-btn"], [data-testid="next-item-btn"]');
      const stripStyle = strip ? getComputedStyle(strip) : null;
      return {
        design: document.body.dataset.design,
        itemId: window.__KANJI_APP__?.getState()?.card?.itemId,
        mode: window.__KANJI_APP__?.getState()?.card?.mode,
        attemptStatus: window.__KANJI_APP__?.getState()?.card?.attempt?.status,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        legacyBannerCount: document.querySelectorAll('[data-testid="section-transition-banner"], .section-transition-banner').length,
        paneContainsLegacyBanner: Boolean(pane?.querySelector('[data-testid="section-transition-banner"], .section-transition-banner')),
        paneContainsNotice: Boolean(pane?.querySelector('[data-testid="session-transition-notice"]')),
        stripDisplay: stripStyle?.display || null,
        stripHasClass: Boolean(strip?.classList.contains('has-section-transition')),
        stripRect: toRect(strip),
        noticeExists: Boolean(notice),
        noticeRect: toRect(notice),
        noticeRole: notice?.getAttribute('role') || null,
        noticeAriaLive: notice?.getAttribute('aria-live') || null,
        noticeAriaAtomic: notice?.getAttribute('aria-atomic') || null,
        noticeFromMode: notice?.getAttribute('data-from-mode') || null,
        noticeToMode: notice?.getAttribute('data-to-mode') || null,
        noticeText: notice?.textContent?.trim().replace(/\\s+/g, ' ') || '',
        jaColor: jaEl ? getComputedStyle(jaEl).color : null,
        enColor: enEl ? getComputedStyle(enEl).color : null,
        jaRect: toRect(jaEl),
        enRect: toRect(enEl),
        progressLabel: progress?.getAttribute('aria-label') || null,
        progressValueNow: progress?.getAttribute('aria-valuenow') || null,
        progressRect: toRect(progress),
        paneRect: toRect(pane),
        primaryBtnRect: toRect(primaryBtn),
      };
    })()`);
  }

  function parseRgb(rgbStr) {
    const m = String(rgbStr || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }

  function contrastRatio(fgRgb, bgHex) {
    const bg = [
      parseInt(bgHex.slice(1, 3), 16),
      parseInt(bgHex.slice(3, 5), 16),
      parseInt(bgHex.slice(5, 7), 16),
    ];
    const lum = (rgb) => {
      const c = rgb.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const [hi, lo] = [lum(fgRgb), lum(bg)].sort((a, b) => b - a);
    return (hi + 0.05) / (lo + 0.05);
  }

  async function seedLegacyTransitionState(direction) {
    const isReadingToWriting = direction === 'reading_to_writing';
    const legacyState = createInitialAppState({ grade: 1, sessionOrder: 'interleaved' });
    const legacySteps = isReadingToWriting
      ? [
          { itemId: 'g1-01', mode: 'reading' },
          { itemId: 'g1-02', mode: 'reading' },
          { itemId: 'g1-03', mode: 'reading' },
          { itemId: 'g1-04', mode: 'reading' },
          { itemId: 'g1-05', mode: 'reading' },
          { itemId: 'g1-06', mode: 'reading' },
          { itemId: 'g1-07', mode: 'writing' },
          { itemId: 'g1-08', mode: 'writing' },
          { itemId: 'g1-09', mode: 'writing' },
          { itemId: 'g1-10', mode: 'writing' },
          { itemId: 'g1-11', mode: 'writing' },
          { itemId: 'g1-12', mode: 'writing' },
        ]
      : [
          { itemId: 'g1-07', mode: 'writing' },
          { itemId: 'g1-08', mode: 'writing' },
          { itemId: 'g1-09', mode: 'writing' },
          { itemId: 'g1-10', mode: 'writing' },
          { itemId: 'g1-11', mode: 'writing' },
          { itemId: 'g1-12', mode: 'writing' },
          { itemId: 'g1-01', mode: 'reading' },
          { itemId: 'g1-02', mode: 'reading' },
          { itemId: 'g1-03', mode: 'reading' },
          { itemId: 'g1-04', mode: 'reading' },
          { itemId: 'g1-05', mode: 'reading' },
          { itemId: 'g1-06', mode: 'reading' },
        ];
    legacyState.activeView = 'study';
    legacyState.mode = isReadingToWriting ? 'writing' : 'reading';
    legacyState.sessionOrder = isReadingToWriting ? 'reading_first' : 'writing_first';
    legacyState.session = {
      ...legacyState.session,
      sessionOrder: isReadingToWriting ? 'reading_first' : 'writing_first',
      queueSteps: legacySteps,
      queueItemIds: legacySteps.map((s) => s.itemId),
      currentIndex: 6,
      completedCount: 6,
      answeredCount: 0,
      skipCount: 6,
      sectionTransitionBanner: {
        fromMode: isReadingToWriting ? 'reading' : 'writing',
        toMode: isReadingToWriting ? 'writing' : 'reading',
        messageJa: isReadingToWriting
          ? '読みセクション クリア！つぎは 書きチャレンジだよ！'
          : '書きセクション クリア！つぎは 読みチャレンジだよ！',
        messageEn: isReadingToWriting
          ? 'Reading section complete! Now time for the Writing section!'
          : 'Writing section complete! Now time for the Reading section!',
      },
    };
    await browser.evaluate(
      `window.localStorage.setItem('jyouyou_kanji_learner.state.v1', ${JSON.stringify(JSON.stringify(legacyState))})`
    );
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="session-transition-notice"]');
    await sleep(100);
  }

  try {
    // 1. Exact FB-007 repro (hydrated legacy mid-session transition banner): 1407x1083 pencil-workbench -> g1-07 (森林) correct
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1407,
      height: 1083,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="current-grade-indicator"]');

    // Under FB-014 alternating mode, legacy reading_first / writing_first normalize to interleaved and emit NO transition banners
    const alternatingCheck = await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('set_session_order', { sessionOrder: 'reading_first' });
      const rOrder = app.getState().preferences.sessionOrder;
      app.dispatchCommand('skip_item', {});
      const rBanner = app.getState().sessionProgress?.sectionTransitionBanner || null;
      app.dispatchCommand('set_session_order', { sessionOrder: 'writing_first' });
      const wOrder = app.getState().preferences.sessionOrder;
      app.dispatchCommand('skip_item', {});
      const wBanner = app.getState().sessionProgress?.sectionTransitionBanner || null;
      return { rOrder, rBanner, wOrder, wBanner };
    })()`);
    assert.equal(alternatingCheck.rOrder, 'interleaved');
    assert.equal(alternatingCheck.rBanner, null);
    assert.equal(alternatingCheck.wOrder, 'interleaved');
    assert.equal(alternatingCheck.wBanner, null);

    await seedLegacyTransitionState('reading_to_writing');

    await browser.evaluate(`(async () => {
      const { parseSvgPathToPoints } = await import('/src/domain/strokeMatcher.js');
      const app = window.__KANJI_APP__;
      const boxes = app.getState().card.writingExercise.boxes;
      const boxStrokes = boxes.map((b) =>
        b.strokeData.strokes.map((s) => parseSvgPathToPoints(s.d))
      );
      app.dispatchCommand('submit_writing', { boxStrokes, selfApproved: false });
    })()`);
    await sleep(120);

    const g107Desktop = await measureTransitionStrip();
    assert.equal(g107Desktop.design, 'pencil-workbench');
    assert.equal(g107Desktop.itemId, 'g1-07');
    assert.equal(g107Desktop.mode, 'writing');
    assert.equal(g107Desktop.attemptStatus, 'correct');
    assert.equal(g107Desktop.overflowX, false);
    assert.equal(g107Desktop.legacyBannerCount, 0, 'Standalone section-transition-banner must be removed');
    assert.equal(g107Desktop.paneContainsLegacyBanner, false);
    assert.equal(g107Desktop.paneContainsNotice, false, 'Transition notice must live in session-strip, not prompt pane');
    assert.equal(g107Desktop.stripHasClass, true);
    assert.equal(g107Desktop.noticeExists, true);
    assert.equal(g107Desktop.noticeRole, 'status');
    assert.equal(g107Desktop.noticeAriaLive, 'polite');
    assert.equal(g107Desktop.noticeAriaAtomic, 'true');
    assert.equal(g107Desktop.noticeFromMode, 'reading');
    assert.equal(g107Desktop.noticeToMode, 'writing');
    assert.match(g107Desktop.noticeText, /読みセクション クリア！つぎは 書きチャレンジだよ！/);
    assert.equal(g107Desktop.enColor, null, 'Redundant English transition line must be omitted');
    assert.equal(g107Desktop.progressLabel, 'もんだいの すすみぐあい');
    assert.equal(g107Desktop.progressValueNow, '50');
    assert.ok(
      g107Desktop.stripRect.bottom <= g107Desktop.paneRect.top + 1,
      'Consolidated session-strip must sit strictly above writing-prompt-pane'
    );
    assert.ok(
      g107Desktop.noticeRect.right <= g107Desktop.stripRect.right + 1 &&
        g107Desktop.noticeRect.bottom <= g107Desktop.stripRect.bottom + 1,
      'Transition notice must remain bounded inside session-strip'
    );
    const jaRgb = parseRgb(g107Desktop.jaColor);
    for (const bgHex of ['#ECFDF5', '#FEF3C7']) {
      assert.ok(contrastRatio(jaRgb, bgHex) >= 4.5, `JA text contrast on ${bgHex} must be >= 4.5`);
    }

    // 2. Reload keeps transition notice inside session-strip
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="session-transition-notice"]');
    const afterReload = await measureTransitionStrip();
    assert.equal(afterReload.itemId, 'g1-07');
    assert.equal(afterReload.legacyBannerCount, 0);
    assert.equal(afterReload.noticeExists, true);
    assert.equal(afterReload.paneContainsNotice, false);

    // 3. iPad Landscape (1024x768) keeps primary action button above the fold during transition
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(120);
    const ipadTransition = await measureTransitionStrip();
    assert.equal(ipadTransition.overflowX, false);
    assert.equal(ipadTransition.noticeExists, true);
    assert.equal(ipadTransition.legacyBannerCount, 0);
    assert.ok(
      ipadTransition.primaryBtnRect && ipadTransition.primaryBtnRect.bottom <= 768,
      `Primary canvas button must remain above 768px fold on iPad Landscape during transition (bottom=${ipadTransition.primaryBtnRect?.bottom})`
    );

    // 4. Other design candidates render cleanly without overflow or standalone banner
    for (const designSlug of ['kokugo-notebook', 'bento-garden']) {
      await browser.evaluate(
        `window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: ${JSON.stringify(designSlug)} })`
      );
      await browser.waitForSelector(`body[data-design="${designSlug}"]`);
      await sleep(80);
      const other = await measureTransitionStrip();
      assert.equal(other.overflowX, false, `${designSlug} must not overflow horizontally`);
      assert.equal(other.legacyBannerCount, 0);
      assert.equal(other.noticeExists, true);
      assert.equal(other.paneContainsNotice, false);
    }

    // 5. Mobile (390x844) & ultra-narrow (320x640) keep transition strip visible and non-overflowing
    for (const vp of [
      { width: 390, height: 844, label: 'mobile 390' },
      { width: 320, height: 640, label: 'narrow 320' },
    ]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(120);
      const mobileTransition = await measureTransitionStrip();
      assert.equal(mobileTransition.overflowX, false, `${vp.label} must not overflow horizontally`);
      assert.notEqual(mobileTransition.stripDisplay, 'none', `${vp.label} must display transition strip`);
      assert.equal(mobileTransition.noticeExists, true);
      assert.ok(
        mobileTransition.noticeRect.right <= mobileTransition.stripRect.right + 1,
        `${vp.label}: notice must fit inside session-strip`
      );
    }

    // 6. Advancing past transition card clears notice and restores mobile KID-06 compact collapse
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('next_item', {})`);
    await sleep(120);
    const nextCardMobile = await measureTransitionStrip();
    assert.equal(nextCardMobile.stripHasClass, false);
    assert.equal(nextCardMobile.noticeExists, false);
    assert.equal(nextCardMobile.stripDisplay, 'none', 'Non-transition card must keep mobile session-strip hidden');

    // 7. Reverse legacy hydrated transition (W->R) consolidates into session-strip, not reading-card
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1407,
      height: 1083,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await seedLegacyTransitionState('writing_to_reading');
    const reverseTransition = await measureTransitionStrip();
    assert.equal(reverseTransition.mode, 'reading');
    assert.equal(reverseTransition.legacyBannerCount, 0);
    assert.equal(reverseTransition.paneContainsNotice, false);
    assert.equal(reverseTransition.noticeExists, true);
    assert.equal(reverseTransition.noticeFromMode, 'writing');
    assert.equal(reverseTransition.noticeToMode, 'reading');
    assert.ok(reverseTransition.stripRect.bottom <= reverseTransition.paneRect.top + 1);
    assert.match(reverseTransition.noticeText, /書きセクション クリア！つぎは 読みチャレンジだよ！/);
    assert.equal(reverseTransition.enColor, null, 'Redundant English transition line must be omitted');

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-008: coin wallet animates with unclipped +N delta badge on every earn, skips hydration/spend, survives consecutive earns, and honors prefers-reduced-motion', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb008-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  function parseRgb(rgbStr) {
    const m = String(rgbStr || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    assert.ok(m, `Expected rgb/rgba color, got: ${rgbStr}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function contrastRatio(fgRgb, bgRgb) {
    const lum = ([r, g, b]) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const l1 = Math.max(lum(fgRgb), lum(bgRgb));
    const l2 = Math.min(lum(fgRgb), lum(bgRgb));
    return (l1 + 0.05) / (l2 + 0.05);
  }

  async function inspectWalletAnimation() {
    return browser.evaluate(`(() => {
      const btn = document.querySelector('[data-testid="rewards-hub-toggle"]');
      const icon = btn?.querySelector('.coin-wallet-icon');
      const count = btn?.querySelector('[data-testid="topbar-coin-count"]');
      const floatEl = btn?.querySelector('[data-testid="coin-earn-float"]');
      const btnRect = btn?.getBoundingClientRect();
      const floatRect = floatEl?.getBoundingClientRect();
      const btnStyle = btn ? getComputedStyle(btn) : null;
      const iconStyle = icon ? getComputedStyle(icon) : null;
      const countStyle = count ? getComputedStyle(count) : null;
      const floatStyle = floatEl ? getComputedStyle(floatEl) : null;
      const clippingAncestors = [];
      let cur = btn;
      while (cur && cur !== document.documentElement) {
        const st = getComputedStyle(cur);
        if (st.overflowX === 'hidden' || st.overflowY === 'hidden' || st.overflowX === 'clip' || st.overflowY === 'clip') {
          clippingAncestors.push({ tag: cur.tagName, cls: cur.className, overflowX: st.overflowX, overflowY: st.overflowY });
        }
        cur = cur.parentElement;
      }
      return {
        exists: Boolean(btn),
        design: document.body.dataset.design,
        coinText: count?.textContent?.trim() || '',
        isEarning: Boolean(btn?.classList.contains('is-coin-earning')),
        earnActiveAttr: btn?.dataset.coinEarnActive || null,
        earnDeltaAttr: btn?.dataset.coinEarnDelta || null,
        earnSeqAttr: btn?.dataset.coinEarnSeq || null,
        floatText: floatEl?.textContent?.trim() || null,
        floatAriaHidden: floatEl?.getAttribute('aria-hidden') || null,
        floatPointerEvents: floatStyle?.pointerEvents || null,
        floatOpacity: floatStyle?.opacity || null,
        floatBg: floatStyle?.backgroundColor || null,
        floatColor: floatStyle?.color || null,
        floatAnimationName: floatStyle?.animationName || null,
        btnAnimationName: btnStyle?.animationName || null,
        btnBoxShadow: btnStyle?.boxShadow || null,
        btnBg: btnStyle?.backgroundColor || null,
        btnColor: btnStyle?.color || null,
        btnOffsetWidth: btn?.offsetWidth || 0,
        btnOffsetHeight: btn?.offsetHeight || 0,
        iconAnimationName: iconStyle?.animationName || null,
        countAnimationName: countStyle?.animationName || null,
        btnRect: btnRect ? { left: btnRect.left, top: btnRect.top, right: btnRect.right, bottom: btnRect.bottom, width: btnRect.width, height: btnRect.height } : null,
        floatRect: floatRect ? { left: floatRect.left, top: floatRect.top, right: floatRect.right, bottom: floatRect.bottom, width: floatRect.width, height: floatRect.height } : null,
        clippingAncestors,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        innerWidth: window.innerWidth,
        snapshot: window.__KANJI_APP__?.getCoinEarnAnimation?.() || null,
      };
    })()`);
  }

  try {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1407,
      height: 1083,
      deviceScaleFactor: 2,
      mobile: false,
    });

    // Seed saved learner state with 40 coins BEFORE first load to prove hydration does NOT animate
    const seededState = createInitialAppState({
      grade: 1,
      sessionOrder: 'interleaved',
      designCandidate: 'pencil-workbench',
      rewards: {
        coins: 40,
        lifetimeCoins: 40,
        spentCoins: 0,
        catalog: undefined,
        redemptions: [],
        lastCoinEvent: {
          delta: 10,
          reason: 'reading_clean_correct',
          breakdown: [{ labelJa: 'はなまるせいかい', labelEn: 'Clean Correct', amount: 10 }],
          timestamp: '2026-12-30T00:00:00.000Z',
        },
      },
    });

    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="rewards-hub-toggle"]');
    await browser.evaluate(
      `window.localStorage.setItem('jyouyou_kanji_learner.state.v1', ${JSON.stringify(JSON.stringify(seededState))})`
    );
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="rewards-hub-toggle"]');
    await sleep(100);

    // 1. Initial hydration with saved coins = 40 must NOT animate
    const onHydration = await inspectWalletAnimation();
    assert.equal(onHydration.coinText, '40');
    assert.equal(onHydration.isEarning, false);
    assert.equal(onHydration.floatText, null);
    assert.equal(onHydration.earnSeqAttr, null);
    assert.ok(onHydration.btnOffsetWidth >= 44 && onHydration.btnOffsetHeight >= 44);
    assert.deepEqual(onHydration.clippingAncestors, []);

    // 2. Reading clean correct (+10) triggers animation + floating +10 badge
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      const expected = app.getState().card.readingExercise.expectedReading;
      app.dispatchCommand('submit_reading', { answer: expected });
    })()`);
    await sleep(120);
    const afterReadEarn = await inspectWalletAnimation();
    assert.equal(afterReadEarn.coinText, '50');
    assert.equal(afterReadEarn.isEarning, true);
    assert.equal(afterReadEarn.earnActiveAttr, 'true');
    assert.equal(afterReadEarn.earnDeltaAttr, '10');
    assert.equal(afterReadEarn.earnSeqAttr, '1');
    assert.equal(afterReadEarn.floatText, '+10');
    assert.equal(afterReadEarn.floatAriaHidden, 'true');
    assert.equal(afterReadEarn.floatPointerEvents, 'none');
    assert.equal(afterReadEarn.btnAnimationName, 'coinWalletPop');
    assert.equal(afterReadEarn.iconAnimationName, 'coinIconBounce');
    assert.equal(afterReadEarn.countAnimationName, 'coinCountPop');
    assert.equal(afterReadEarn.floatAnimationName, 'coinFloatDelta');
    assert.ok(afterReadEarn.btnOffsetWidth >= 44 && afterReadEarn.btnOffsetHeight >= 44);
    assert.equal(afterReadEarn.overflowX, false);
    assert.ok(
      afterReadEarn.floatRect.top >= 0 &&
        afterReadEarn.floatRect.left >= 0 &&
        afterReadEarn.floatRect.right <= afterReadEarn.innerWidth,
      `Floating +10 badge must stay unclipped in viewport: ${JSON.stringify(afterReadEarn.floatRect)}`
    );
    assert.ok(
      contrastRatio(parseRgb(afterReadEarn.floatColor), parseRgb(afterReadEarn.floatBg)) >= 4.5,
      'Floating +N badge must meet WCAG 2.1 AA contrast >= 4.5:1'
    );

    // 3. Non-earning re-render (switching design candidate) preserves in-flight animation without bumping seq
    await browser.evaluate(
      `window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: 'kokugo-notebook' })`
    );
    await sleep(80);
    const midRerender = await inspectWalletAnimation();
    assert.equal(midRerender.design, 'kokugo-notebook');
    assert.equal(midRerender.isEarning, true);
    assert.equal(midRerender.earnSeqAttr, '1');
    assert.equal(midRerender.floatText, '+10');

    // 4. After timer expires, class and floating badge clear cleanly
    await sleep(1150);
    const afterExpiry = await inspectWalletAnimation();
    assert.equal(afterExpiry.isEarning, false);
    assert.equal(afterExpiry.floatText, null);
    assert.equal(afterExpiry.earnActiveAttr, null);
    assert.equal(afterExpiry.coinText, '50');

    // 5. Switch back to pencil-workbench and verify exact FB-008 context: Writing g1-07 (森林) correct
    await browser.evaluate(`(async () => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('set_design_candidate', { designCandidate: 'pencil-workbench' });
      app.dispatchCommand('select_grade', { grade: 1 });
      app.dispatchCommand('set_mode', { mode: 'writing' });
      let guard = 0;
      while (app.getState().card?.itemId !== 'g1-07' && guard++ < 40) {
        app.dispatchCommand('skip_item', {});
      }
      const { parseSvgPathToPoints } = await import('/src/domain/strokeMatcher.js');
      const boxes = app.getState().card.writingExercise.boxes;
      const boxStrokes = boxes.map((b) =>
        b.strokeData.strokes.map((s) => parseSvgPathToPoints(s.d))
      );
      app.dispatchCommand('submit_writing', { boxStrokes, selfApproved: false });
    })()`);
    await sleep(120);
    const afterWriteG107 = await inspectWalletAnimation();
    assert.equal(afterWriteG107.design, 'pencil-workbench');
    assert.equal(afterWriteG107.isEarning, true);
    assert.equal(afterWriteG107.earnDeltaAttr, '10');
    assert.equal(afterWriteG107.earnSeqAttr, '2');
    assert.equal(afterWriteG107.floatText, '+10');
    assert.equal(afterWriteG107.coinText, '60');

    // 6. Mobile & narrow viewports keep wallet touch target >= 44px and floating badge unclipped
    for (const vp of [
      { width: 390, height: 844, label: 'mobile 390' },
      { width: 320, height: 640, label: 'narrow 320' },
    ]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(80);
      const mob = await inspectWalletAnimation();
      assert.equal(mob.overflowX, false, `${vp.label} must not overflow horizontally`);
      assert.equal(mob.isEarning, true, `${vp.label} must preserve active coin earn visual`);
      assert.ok(mob.btnOffsetWidth >= 44 && mob.btnOffsetHeight >= 44, `${vp.label} wallet target must be >= 44x44px`);
      assert.ok(
        mob.floatRect.top >= 0 && mob.floatRect.left >= 0 && mob.floatRect.right <= mob.innerWidth,
        `${vp.label}: floating badge must stay inside viewport (${JSON.stringify(mob.floatRect)})`
      );
    }

    // 7. Back-to-back consecutive earns: earn +10 on final card then immediately finish session (+10 bonus)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('set_mode', { mode: 'reading' });
      while (app.getState().sessionProgress.currentIndex < app.getState().sessionProgress.totalItems - 1) {
        app.dispatchCommand('skip_item', {});
      }
      const expected = app.getState().card.readingExercise.expectedReading;
      app.dispatchCommand('submit_reading', { answer: expected });
    })()`);
    await sleep(100);
    const beforeBonus = await inspectWalletAnimation();
    assert.equal(beforeBonus.isEarning, true);
    assert.equal(beforeBonus.earnDeltaAttr, '10');
    const seqBeforeBonus = Number(beforeBonus.earnSeqAttr);

    // Advance immediately (< 200ms) -> triggers session completion bonus (+10 short session)
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('next_item', {})`);
    await sleep(100);
    const afterBonus = await inspectWalletAnimation();
    assert.equal(afterBonus.isEarning, true);
    assert.equal(Number(afterBonus.earnSeqAttr), seqBeforeBonus + 1);
    assert.equal(afterBonus.earnDeltaAttr, '10');
    assert.equal(afterBonus.floatText, '+10');
    assert.equal(afterBonus.coinText, '80');

    // 8. Effort coin earn (2 wrong reading attempts + hint -> +4 coins) shows exact +4 float
    await sleep(1150);
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { source: 'curriculum', grade: 1, mode: 'reading' });
      app.dispatchCommand('submit_reading', { answer: 'ちがういち' });
      app.dispatchCommand('submit_reading', { answer: 'ちがうに' });
      app.dispatchCommand('activate_hint', {});
      const expected = app.getState().card.readingExercise.expectedReading;
      app.dispatchCommand('submit_reading', { answer: expected });
    })()`);
    await sleep(100);
    const effortEarn = await inspectWalletAnimation();
    assert.equal(effortEarn.isEarning, true);
    assert.equal(effortEarn.earnDeltaAttr, '4');
    assert.equal(effortEarn.floatText, '+4');
    assert.equal(effortEarn.coinText, '84');

    // 9. Spending coins (redeem_reward) must cancel active earn animation and NOT trigger a new one
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('redeem_reward', { rewardId: 'bedtime-story' })`);
    await sleep(80);
    const afterSpend = await inspectWalletAnimation();
    assert.equal(afterSpend.coinText, '44');
    assert.equal(afterSpend.isEarning, false);
    assert.equal(afterSpend.floatText, null);

    // 10. prefers-reduced-motion: reduce disables keyframe animations while preserving readable static feedback
    await browser.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('next_item', {});
      const expected = app.getState().card.readingExercise.expectedReading;
      app.dispatchCommand('submit_reading', { answer: expected });
    })()`);
    await sleep(100);
    const reduced = await inspectWalletAnimation();
    assert.equal(reduced.isEarning, true);
    assert.equal(reduced.floatText, '+10');
    assert.equal(reduced.btnAnimationName, 'none');
    assert.equal(reduced.iconAnimationName, 'none');
    assert.equal(reduced.countAnimationName, 'none');
    assert.equal(reduced.floatAnimationName, 'none');
    assert.equal(reduced.floatOpacity, '1');
    assert.notEqual(reduced.btnBoxShadow, 'none');
    assert.ok(
      contrastRatio(parseRgb(reduced.btnColor), parseRgb(reduced.btnBg)) >= 4.5,
      'Reduced-motion highlighted coin button must maintain WCAG 2.1 AA contrast >= 4.5:1'
    );

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-009: grade tabs live behind Parent Gate in Parent Hub and are removed from main kid curriculum bar', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb009-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  try {
    // 1. Default kid mode (`/`): NO grade tabs anywhere on main screen, read-only current grade indicator shown
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="current-grade-indicator"]');
    await sleep(100);

    const mainScreenAudit = await browser.evaluate(`(() => {
      const currBar = document.querySelector('.curriculum-bar');
      const indicator = document.querySelector('[data-testid="current-grade-indicator"]');
      const parentBtn = document.querySelector('[data-testid="parent-hub-grade-toggle"]');
      const mobileBtn = document.querySelector('[data-testid="mobile-grade-trigger"]');
      const parentBtnRect = parentBtn?.getBoundingClientRect();
      return {
        gradeTabsCount: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
        currBarHasGradeTabs: Boolean(currBar?.querySelector('.grade-tabs, [data-action="select-grade"]')),
        indicatorTag: indicator?.tagName?.toLowerCase(),
        indicatorRole: indicator?.getAttribute('role') || null,
        indicatorText: indicator?.textContent?.trim().replace(/\\s+/g, ' '),
        parentBtnVisible: Boolean(parentBtn && parentBtnRect.width >= 44 && parentBtnRect.height >= 44),
        parentBtnAriaLabel: parentBtn?.getAttribute('aria-label') || '',
        mobileBtnAriaLabel: mobileBtn?.getAttribute('aria-label') || '',
        tablistCount: document.querySelectorAll('[role="tablist"]').length,
      };
    })()`);
    assert.equal(mainScreenAudit.gradeTabsCount, 0, 'Main kid screen must NOT expose grade-tab-* buttons');
    assert.equal(mainScreenAudit.currBarHasGradeTabs, false, '.curriculum-bar must NOT contain grade switcher controls');
    assert.equal(mainScreenAudit.indicatorTag, 'div', 'Current grade indicator must be non-interactive');
    assert.equal(mainScreenAudit.indicatorRole, 'status', 'Current grade indicator must expose role="status"');
    assert.match(mainScreenAudit.indicatorText, /小1\s+1\/12/, 'Desktop pill must show unified session card position (小1 1/12)');
    assert.equal(mainScreenAudit.parentBtnVisible, true, 'Parent entry button must meet >= 44x44px touch target');
    assert.match(mainScreenAudit.parentBtnAriaLabel, /おとな/, 'WCAG 2.5.3: parent toggle aria-label must contain visible おとな label');
    assert.match(mainScreenAudit.mobileBtnAriaLabel, /小1/, 'WCAG 2.5.3: mobile trigger aria-label must contain visible 小1 label');
    assert.equal(mainScreenAudit.tablistCount, 1, 'Only Mode tablist should appear on main screen');

    // Also verify builder mode (`/?builder=1`) keeps grade tabs out of .curriculum-bar across all 3 designs
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="current-grade-indicator"]');
    for (const key of ['B', 'A', 'C']) {
      await browser.evaluate(`document.querySelector('[data-testid="design-switch-${key}"]').click()`);
      await sleep(80);
      const builderCheck = await browser.evaluate(`(() => {
        const currBar = document.querySelector('.curriculum-bar');
        const controls = [...currBar.querySelectorAll('.current-grade-pill, .parent-settings-btn, .mode-btn')];
        const rowSpan = Math.max(...controls.map((el) => el.getBoundingClientRect().bottom)) -
          Math.min(...controls.map((el) => el.getBoundingClientRect().top));
        return {
          gradeTabsCount: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
          rowSpan: Math.round(rowSpan * 100) / 100,
          clipped: controls.filter((el) => el.scrollWidth > el.clientWidth + 1).length,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        };
      })()`);
      assert.equal(builderCheck.gradeTabsCount, 0, `Builder design ${key}: no grade-tab-* on main screen`);
      assert.ok(builderCheck.rowSpan <= 60, `Builder design ${key}: .curriculum-bar must stay 1 row (got ${builderCheck.rowSpan}px)`);
      assert.equal(builderCheck.clipped, 0, `Builder design ${key}: .curriculum-bar controls must not clip`);
      assert.equal(builderCheck.overflowX, false, `Builder design ${key}: no horizontal overflow`);
    }

    // 2. Open Parent Hub via parent-hub-grade-toggle -> starts LOCKED, hides G1-G6 selector, focuses Close
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="parent-hub-grade-toggle"]');
    await browser.evaluate(`document.querySelector('[data-testid="parent-hub-grade-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="parent-grade-locked-note"]');

    const lockedCheck = await browser.evaluate(`({
      hasGatePanel: Boolean(document.querySelector('[data-testid="parent-gate-panel"]')),
      hasLockedNote: Boolean(document.querySelector('[data-testid="parent-grade-locked-note"]')),
      gradeTabCount: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
      summaryText: document.querySelector('[data-testid="parent-current-grade-summary"]')?.textContent?.trim() || '',
      hubTabCount: document.querySelectorAll('.hub-tab-btn').length,
      focusedOnOpen: document.activeElement?.dataset?.testid || null,
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    })`);
    assert.equal(lockedCheck.hasGatePanel, true);
    assert.equal(lockedCheck.hasLockedNote, true);
    assert.equal(lockedCheck.gradeTabCount, 0, 'Locked Parent Hub must NOT expose grade-tab-* buttons');
    assert.match(lockedCheck.summaryText, /小1/);
    assert.equal(lockedCheck.hubTabCount, 3);
    assert.equal(lockedCheck.focusedOnOpen, 'close-rewards-hub-btn');
    assert.equal(lockedCheck.overflowX, false);

    // Wrong math answer stays locked, shows error banner, and keeps focus on parent-gate-input
    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="parent-gate-input"]');
      inp.value = '1';
      document.querySelector('[data-testid="parent-gate-unlock-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="parent-gate-error"]');
    const afterWrong = await browser.evaluate(`({
      count: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
      focused: document.activeElement?.dataset?.testid || null,
    })`);
    assert.equal(afterWrong.count, 0, 'Wrong Parent Gate answer must keep grade selector hidden');
    assert.equal(afterWrong.focused, 'parent-gate-input', 'Wrong answer must keep focus on parent-gate-input');

    // 3. Solve math check -> reveals all 6 G1-G6 grade buttons with >= 44x44px touch targets and focuses active grade button
    await openParentGradeTabUnlocked(browser);
    const unlockedAudit = await browser.evaluate(`(() => {
      const tabs = [...document.querySelectorAll('[data-testid^="grade-tab-"]')].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          testId: el.dataset.testid,
          pressed: el.getAttribute('aria-pressed'),
          width: Math.round(r.width * 100) / 100,
          height: Math.round(r.height * 100) / 100,
          text: el.textContent.trim().replace(/\\s+/g, ' '),
        };
      });
      const drawer = document.querySelector('[data-testid="rewards-hub-drawer"]');
      return {
        count: tabs.length,
        tabs,
        focused: document.activeElement?.dataset?.testid || null,
        drawerOverflowX: drawer.scrollWidth > drawer.clientWidth + 1,
      };
    })()`);
    assert.equal(unlockedAudit.count, 6);
    assert.equal(unlockedAudit.tabs[0].pressed, 'true');
    assert.equal(unlockedAudit.focused, 'grade-tab-1', 'Unlocking on Grade tab must focus active grade button');
    assert.equal(unlockedAudit.drawerOverflowX, false);
    for (const tab of unlockedAudit.tabs) {
      assert.ok(tab.width >= 44 && tab.height >= 44, `${tab.testId} must be >= 44x44px (got ${tab.width}x${tab.height})`);
    }

    // 4. Switch to Grade 3 -> updates toast, summary, main screen indicator, keeps focus on grade-tab-3, and persists across reload
    await browser.evaluate(`document.querySelector('[data-testid="grade-tab-3"]').click()`);
    await sleep(80);
    const afterSwitch = await browser.evaluate(`({
      toast: document.querySelector('[data-testid="reward-status-toast"]')?.textContent?.trim() || '',
      summary: document.querySelector('[data-testid="parent-current-grade-summary"]')?.textContent?.trim() || '',
      indicator: document.querySelector('[data-testid="current-grade-indicator"]')?.textContent?.trim() || '',
      grade3Pressed: document.querySelector('[data-testid="grade-tab-3"]')?.getAttribute('aria-pressed'),
      focused: document.activeElement?.dataset?.testid || null,
      stateGrade: window.__KANJI_APP__.getState().preferences.grade,
    })`);
    assert.match(afterSwitch.toast, /小3/);
    assert.match(afterSwitch.summary, /小3/);
    assert.match(afterSwitch.indicator, /小3/);
    assert.equal(afterSwitch.grade3Pressed, 'true');
    assert.equal(afterSwitch.focused, 'grade-tab-3', 'Selecting grade must keep focus on clicked grade button');
    assert.equal(afterSwitch.stateGrade, 3);

    // Clicking Lock immediately hides grade tabs again and focuses parent-gate-input
    await browser.evaluate(`document.querySelector('[data-testid="parent-gate-lock-btn"]').click()`);
    await browser.waitForSelector('[data-testid="parent-grade-locked-note"]');
    const afterLock = await browser.evaluate(`({
      count: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
      focused: document.activeElement?.dataset?.testid || null,
    })`);
    assert.equal(afterLock.count, 0);
    assert.equal(afterLock.focused, 'parent-gate-input');

    // Unlock again, switch to Rewards tab then back to Grade tab -> preserves contextual tab focus & unlocked state
    await openParentGradeTabUnlocked(browser);
    await browser.evaluate(`document.querySelector('[data-testid="hub-tab-rewards"]').click()`);
    await browser.waitForSelector('[data-testid="parent-gate-unlocked"]');
    assert.equal(
      await browser.evaluate(`document.activeElement?.dataset?.testid || null`),
      'hub-tab-rewards',
      'Switching to Rewards tab must keep focus on hub-tab-rewards'
    );
    await browser.evaluate(`document.querySelector('[data-testid="hub-tab-grade"]').click()`);
    await browser.waitForSelector('[data-testid="grade-tab-3"]');
    assert.equal(
      await browser.evaluate(`document.activeElement?.dataset?.testid || null`),
      'hub-tab-grade',
      'Switching back to Grade tab must keep focus on hub-tab-grade'
    );

    // Close Parent Hub -> restores focus to parent-hub-grade-toggle & automatically re-locks gate
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    await sleep(60);
    const afterClose = await browser.evaluate(`({
      focusedTestId: document.activeElement?.dataset?.testid || null,
      drawerOpen: Boolean(document.querySelector('[data-testid="rewards-hub-drawer"]')),
    })`);
    assert.equal(afterClose.drawerOpen, false);
    assert.equal(afterClose.focusedTestId, 'parent-hub-grade-toggle');

    // Open on desktop, resize to mobile 390px, and close -> focus falls back to visible mobile-grade-trigger
    await browser.evaluate(`document.querySelector('[data-testid="parent-hub-grade-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="parent-grade-locked-note"]');
    assert.equal(await browser.evaluate(`document.querySelectorAll('[data-testid^="grade-tab-"]').length`), 0);
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(80);
    await closeParentHubIfOpen(browser);
    assert.equal(
      await browser.evaluate(`document.activeElement?.dataset?.testid || null`),
      'mobile-grade-trigger',
      'Closing after desktop->mobile resize must restore focus to visible mobile-grade-trigger'
    );

    // Persists Grade 3 across full page reload
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="current-grade-indicator"]');
    const afterReload = await browser.evaluate(`({
      grade: window.__KANJI_APP__.getState().preferences.grade,
      indicator: document.querySelector('[data-testid="current-grade-indicator"]')?.textContent?.trim() || '',
      gradeTabsCount: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
    })`);
    assert.equal(afterReload.grade, 3);
    assert.match(afterReload.indicator, /小3/);
    assert.equal(afterReload.gradeTabsCount, 0);

    // Seed worst-case 3-digit coins, 2-digit streak (12 days), and 12 Practice List items for narrow-mobile 320px/390px stress check
    await browser.evaluate(`(() => {
      const key = 'jyouyou_kanji_learner.state.v1';
      const raw = JSON.parse(window.localStorage.getItem(key) || '{}');
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, '0');
      const studyHistory = {};
      for (let i = 0; i < 12; i += 1) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const dk = dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
        studyHistory[dk] = { date: dk, itemsAnswered: 5, sessionsCompleted: 1, coinsEarned: 50, readingDone: 3, writingDone: 2 };
      }
      raw.rewards = { ...(raw.rewards || {}), coins: 999, lifetimeCoins: 999, spentCoins: 0 };
      raw.studyHistory = studyHistory;
      window.localStorage.setItem(key, JSON.stringify(raw));
    })()`);
    await browser.send('Page.reload', { ignoreCache: true });
    await browser.waitForSelector('[data-testid="topbar-coin-count"]');
    await browser.evaluate(`(() => {
      for (let i = 0; i < 10; i += 1) {
        window.__KANJI_APP__.dispatchCommand('skip_item', {});
      }
    })()`);

    // 5. Mobile (390x844), ultra-narrow (320x640), & iPad Portrait (768x1024):
    //    mobile-grade-trigger opens locked Parent Hub Grade tab cleanly, topbar never overflows/wraps,
    //    all touch targets >= 44x44px, and session-order controls remain reachable via mobile-order-toggle!
    for (const vp of [
      { width: 390, height: 844, label: 'mobile 390', mobile: true },
      { width: 320, height: 640, label: 'narrow 320', mobile: true },
      { width: 768, height: 1024, label: 'iPad portrait 768', mobile: false },
    ]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 2,
        mobile: vp.mobile,
      });
      await sleep(100);
      const beforeOpen = await browser.evaluate(`(() => {
        const topbar = document.querySelector('[data-testid="app-topbar"]');
        const trigger = document.querySelector('[data-testid="mobile-grade-trigger"]');
        const currGroup = document.querySelector('.curriculum-grade-group');
        const orderToggle = document.querySelector('[data-testid="mobile-order-toggle"]');
        const orderBar = document.querySelector('[data-testid="session-order-bar"]');
        const topbarBtns = [...topbar.querySelectorAll('button')].filter((el) => getComputedStyle(el).display !== 'none').map((el) => {
          const r = el.getBoundingClientRect();
          return { testId: el.dataset.testid || null, w: Math.round(r.width), h: Math.round(r.height) };
        });
        const tRect = trigger?.getBoundingClientRect();
        return {
          triggerText: trigger?.textContent?.trim().replace(/\\s+/g, ' ') || '',
          triggerAriaLabel: trigger?.getAttribute('aria-label') || '',
          triggerVisible: Boolean(trigger && getComputedStyle(trigger).display !== 'none'),
          triggerW: tRect ? Math.round(tRect.width) : 0,
          triggerH: tRect ? Math.round(tRect.height) : 0,
          currGroupHidden: Boolean(currGroup && getComputedStyle(currGroup).display === 'none'),
          orderToggleVisible: Boolean(orderToggle && getComputedStyle(orderToggle).display !== 'none'),
          orderBarHiddenInitially: Boolean(orderBar && getComputedStyle(orderBar).display === 'none'),
          topbarOverflowX: topbar.scrollWidth > topbar.clientWidth + 1,
          topbarBtns,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        };
      })()`);
      assert.equal(beforeOpen.triggerVisible, true, `${vp.label}: mobile-grade-trigger must be visible`);
      assert.ok(beforeOpen.triggerW >= 44 && beforeOpen.triggerH >= 44, `${vp.label}: mobile-grade-trigger must be >= 44x44px (got ${beforeOpen.triggerW}x${beforeOpen.triggerH})`);
      assert.match(beforeOpen.triggerText, /小3/, `${vp.label}: mobile trigger shows current grade`);
      assert.match(beforeOpen.triggerAriaLabel, /小3/, `${vp.label}: mobile trigger aria-label includes visible 小3`);
      assert.equal(beforeOpen.currGroupHidden, true, `${vp.label}: curriculum-grade-group collapses cleanly`);
      assert.equal(beforeOpen.orderToggleVisible, true, `${vp.label}: mobile-order-toggle must be visible`);
      assert.match(
        await browser.evaluate(`document.querySelector('[data-testid="mobile-order-toggle"]')?.textContent?.replace(/\\s+/g, ' ').trim() || ''`),
        /^⇄ セット入替(?:いれかえ)? ▾$/,
        `${vp.label}: mobile-order-toggle must drop sequencing label`
      );
      assert.equal(beforeOpen.orderBarHiddenInitially, true, `${vp.label}: session-order-bar collapses initially`);
      assert.equal(beforeOpen.topbarOverflowX, false, `${vp.label}: .kid-topbar must not overflow horizontally`);
      assert.equal(beforeOpen.overflowX, false, `${vp.label}: main screen must not overflow horizontally`);
      for (const tb of beforeOpen.topbarBtns) {
        assert.ok(tb.w >= 44 && tb.h >= 44, `${vp.label}: topbar button ${tb.testId} must be >= 44x44px (got ${tb.w}x${tb.h})`);
        assert.ok(tb.h <= 50, `${vp.label}: topbar button ${tb.testId} must stay single-line (height=${tb.h}px)`);
      }

      // Open mobile session-order disclosure -> verify sequencing pickers are gone & flip-split-btn/badge remain reachable
      await browser.evaluate(`document.querySelector('[data-testid="mobile-order-toggle"]').click()`);
      await sleep(60);
      const orderOpenAudit = await browser.evaluate(`(() => {
        const orderBar = document.querySelector('[data-testid="session-order-bar"]');
        const flipBtn = document.querySelector('[data-testid="flip-split-btn"]');
        const badge = document.querySelector('[data-testid="disjoint-split-badge"]');
        const flRect = flipBtn?.getBoundingClientRect();
        const badgeRect = badge?.getBoundingClientRect();
        const barRect = orderBar?.getBoundingClientRect();
        return {
          barVisible: Boolean(orderBar && getComputedStyle(orderBar).display !== 'none'),
          orderPickerCount: orderBar ? orderBar.querySelectorAll('[data-testid^="order-btn-"]').length : -1,
          orderLabelCount: orderBar ? orderBar.querySelectorAll('.order-bar-label').length : -1,
          flipOk: Boolean(flRect && flRect.width >= 44 && flRect.height >= 44),
          badgeInBounds: Boolean(badgeRect && barRect && badgeRect.right <= barRect.right + 1),
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        };
      })()`);
      assert.equal(orderOpenAudit.barVisible, true, `${vp.label}: session-order-bar must open on toggle`);
      assert.equal(orderOpenAudit.orderPickerCount, 0, `${vp.label}: sequencing picker buttons must be removed`);
      assert.equal(orderOpenAudit.orderLabelCount, 0, `${vp.label}: order-bar-label must be removed`);
      assert.equal(orderOpenAudit.flipOk, true, `${vp.label}: flip-split-btn must be >= 44x44px`);
      assert.equal(orderOpenAudit.badgeInBounds, true, `${vp.label}: disjoint-split-badge must fit inside open bar`);
      assert.equal(orderOpenAudit.overflowX, false, `${vp.label}: open session-order-bar must not overflow`);
      await browser.evaluate(`document.querySelector('[data-testid="mobile-order-toggle"]').click()`);
      await sleep(40);

      // Open Parent Hub via mobile-grade-trigger -> locked, unclipped hub tabs, >= 44x44px grade tabs, focus restore on close
      await browser.evaluate(`document.querySelector('[data-testid="mobile-grade-trigger"]').click()`);
      await browser.waitForSelector('[data-testid="parent-grade-locked-note"]');
      const lockedMobileDrawer = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-testid="rewards-hub-drawer"]');
        const hubTabs = [...drawer.querySelectorAll('.hub-tab-btn')].map((el) => {
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height), clipped: el.scrollWidth > el.clientWidth + 1 };
        });
        return {
          gradeTabsCount: document.querySelectorAll('[data-testid^="grade-tab-"]').length,
          drawerOverflowX: drawer.scrollWidth > drawer.clientWidth + 1,
          hubTabs,
        };
      })()`);
      assert.equal(lockedMobileDrawer.gradeTabsCount, 0);
      assert.equal(lockedMobileDrawer.drawerOverflowX, false, `${vp.label}: Parent Hub drawer must not overflow`);
      for (const ht of lockedMobileDrawer.hubTabs) {
        assert.ok(ht.h >= 44 && ht.w >= 44, `${vp.label}: hub tab must be >= 44x44px (got ${ht.w}x${ht.h})`);
        assert.equal(ht.clipped, false, `${vp.label}: hub tab must not clip text`);
      }

      await openParentGradeTabUnlocked(browser);
      const unlockedMobileDrawer = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-testid="rewards-hub-drawer"]');
        const tabs = [...drawer.querySelectorAll('[data-testid^="grade-tab-"]')].map((el) => {
          const r = el.getBoundingClientRect();
          return { testId: el.dataset.testid, w: Math.round(r.width), h: Math.round(r.height) };
        });
        return {
          tabs,
          drawerOverflowX: drawer.scrollWidth > drawer.clientWidth + 1,
        };
      })()`);
      assert.equal(unlockedMobileDrawer.tabs.length, 6);
      for (const gt of unlockedMobileDrawer.tabs) {
        assert.ok(gt.w >= 44 && gt.h >= 44, `${vp.label}: ${gt.testId} must be >= 44x44px (got ${gt.w}x${gt.h})`);
      }
      assert.equal(unlockedMobileDrawer.drawerOverflowX, false, `${vp.label}: unlocked grade tabs must not overflow`);
      await closeParentHubIfOpen(browser);
      assert.equal(
        await browser.evaluate(`document.activeElement?.dataset?.testid || null`),
        'mobile-grade-trigger',
        `${vp.label}: closing Parent Hub must restore focus to mobile-grade-trigger`
      );
    }

    // Confirm tapping flip-split-btn on 390px swaps Set A/B while keeping sessionOrder interleaved
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.evaluate(`document.querySelector('[data-testid="mobile-order-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="flip-split-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="flip-split-btn"]').click()`);
    await sleep(60);
    const mobileFlipResult = await browser.evaluate(`({
      sessionOrder: window.__KANJI_APP__.getState().preferences.sessionOrder,
      splitFlipped: window.__KANJI_APP__.getState().preferences.splitFlipped,
    })`);
    assert.equal(mobileFlipResult.sessionOrder, 'interleaved');
    assert.equal(
      mobileFlipResult.splitFlipped,
      true,
      'Mobile session-order toggle must allow swapping Set A/B'
    );

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-010: session complete card displays animated authentic hanamaru stamp, replays on tap, adapts across themes/companions/mobile, and honors prefers-reduced-motion', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb010-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  function parseRgb(rgbStr) {
    const m = String(rgbStr || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    assert.ok(m, `Expected rgb/rgba color, got: ${rgbStr}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function contrastRatio(fgRgb, bgRgb) {
    const lum = ([r, g, b]) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const l1 = Math.max(lum(fgRgb), lum(bgRgb));
    const l2 = Math.min(lum(fgRgb), lum(bgRgb));
    return (l1 + 0.05) / (l2 + 0.05);
  }

  async function inspectHanamaru() {
    return browser.evaluate(`(() => {
      const card = document.querySelector('[data-testid="session-complete-card"]');
      const stamp = document.querySelector('[data-testid="hanamaru-stamp"]');
      const label = document.querySelector('[data-testid="hanamaru-label"]');
      const svg = stamp?.querySelector('.hanamaru-stamp-svg');
      const spiral = stamp?.querySelector('.hanamaru-spiral');
      const petals = stamp?.querySelector('.hanamaru-petal-ring');
      const wash = stamp?.querySelector('.hanamaru-wash');
      const rect = stamp?.getBoundingClientRect();
      const labelStyle = label ? getComputedStyle(label) : null;
      const svgStyle = svg ? getComputedStyle(svg) : null;
      const spiralStyle = spiral ? getComputedStyle(spiral) : null;
      const petalsStyle = petals ? getComputedStyle(petals) : null;
      const washStyle = wash ? getComputedStyle(wash) : null;
      return {
        hasCard: Boolean(card),
        tier: card?.dataset?.completionTier || null,
        hasNudgeIcon: Boolean(card?.querySelector('.complete-nudge-icon')),
        hasStamp: Boolean(stamp),
        variant: stamp?.dataset?.hanamaruVariant || null,
        isAnimating: Boolean(stamp?.classList.contains('is-hanamaru-animating')),
        animatingAttr: stamp?.dataset?.hanamaruAnimating || null,
        seq: stamp?.dataset?.hanamaruSeq || null,
        elapsedVar: stamp?.style?.getPropertyValue('--hanamaru-elapsed') || '',
        ariaLabel: stamp?.getAttribute('aria-label') || '',
        labelText: label?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        width: rect ? Math.round(rect.width) : 0,
        height: rect ? Math.round(rect.height) : 0,
        hasSpiral: Boolean(spiral),
        hasPetals: Boolean(petals),
        spiralPathLength: spiral?.getAttribute('pathLength') || null,
        petalsPathLength: petals?.getAttribute('pathLength') || null,
        hasEmblem: Boolean(stamp?.querySelector('.hanamaru-center-emblem')),
        labelColor: labelStyle?.color || null,
        labelBg: labelStyle?.backgroundColor || null,
        labelOpacity: labelStyle?.opacity || null,
        labelAnimationName: labelStyle?.animationName || null,
        svgAnimationName: svgStyle?.animationName || null,
        spiralAnimationName: spiralStyle?.animationName || null,
        spiralStrokeDashoffset: spiralStyle?.strokeDashoffset || null,
        petalsAnimationName: petalsStyle?.animationName || null,
        petalsStrokeDashoffset: petalsStyle?.strokeDashoffset || null,
        washOpacity: washStyle?.opacity || null,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        snapshot: window.__KANJI_APP__.getHanamaruAnimation(),
      };
    })()`);
  }

  try {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1400,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    // Match exact FB-010 context: pencil-workbench, grade 1, mode writing
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="rewards-hub-toggle"]');
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('set_design_candidate', { designCandidate: 'pencil-workbench' });
      app.dispatchCommand('set_mode', { mode: 'writing' });
    })()`);
    await browser.waitForSelector('[data-testid="writing-canvas-pane"]');

    // Complete all 12 items (using give-up to reach effort tier session complete card)
    const remaining = await browser.evaluate(`(() => {
      const sp = window.__KANJI_APP__.getState().sessionProgress;
      return sp.totalItems - sp.currentIndex;
    })()`);
    for (let i = 0; i < remaining; i += 1) {
      await browser.evaluate(`(() => {
        const app = window.__KANJI_APP__;
        if (!app.getState().card.attempt.canAdvance) {
          app.dispatchCommand('give_up', {});
        }
        app.dispatchCommand('next_item', {});
      })()`);
    }
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    await sleep(60);

    const initial = await inspectHanamaru();
    assert.equal(initial.hasCard, true);
    assert.equal(initial.tier, 'effort');
    assert.equal(initial.hasStamp, true);
    assert.equal(initial.variant, 'hanamaru');
    assert.equal(initial.isAnimating, true);
    assert.equal(initial.animatingAttr, 'true');
    assert.equal(initial.seq, '1');
    assert.equal(initial.snapshot.seq, 1);
    assert.match(initial.labelText, /はなまる/);
    assert.equal(/hanamaru/i.test(initial.labelText), false);
    assert.match(initial.ariaLabel, /はなまる/);
    assert.equal(initial.hasSpiral, true);
    assert.equal(initial.hasPetals, true);
    assert.equal(initial.spiralPathLength, '100');
    assert.equal(initial.petalsPathLength, '100');
    assert.equal(initial.spiralAnimationName, 'hanamaruDrawPath');
    assert.equal(initial.petalsAnimationName, 'hanamaruDrawPath');
    assert.equal(initial.svgAnimationName, 'hanamaruStampPop');
    assert.equal(initial.labelAnimationName, 'hanamaruLabelReveal');
    assert.ok(initial.width >= 44 && initial.height >= 44, `Hanamaru stamp button must be >= 44x44px (got ${initial.width}x${initial.height})`);
    assert.equal(initial.overflowX, false);
    assert.ok(
      contrastRatio(parseRgb(initial.labelColor), parseRgb(initial.labelBg)) >= 4.5,
      'Hanamaru label text must meet WCAG 2.1 AA contrast >= 4.5:1'
    );

    // Non-completing full re-render mid-flight preserves seq=1 with negative --hanamaru-elapsed
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_hand_preference', { handPreference: 'left' })`);
    await sleep(40);
    const afterMidFlightRerender = await inspectHanamaru();
    assert.equal(afterMidFlightRerender.isAnimating, true);
    assert.equal(afterMidFlightRerender.seq, '1');
    assert.match(afterMidFlightRerender.elapsedVar, /^-\d+ms$/);

    // Wait for animation expiry -> resting complete hanamaru stays visible with no restart on re-render
    await sleep(1500);
    const afterExpiry = await inspectHanamaru();
    assert.equal(afterExpiry.isAnimating, false);
    assert.equal(afterExpiry.washOpacity, '1');
    assert.equal(afterExpiry.labelOpacity, '1');
    assert.equal(afterExpiry.spiralStrokeDashoffset, '0px');
    assert.equal(afterExpiry.petalsStrokeDashoffset, '0px');

    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_hand_preference', { handPreference: 'right' })`);
    await sleep(40);
    const afterExpiredRerender = await inspectHanamaru();
    assert.equal(afterExpiredRerender.isAnimating, false);
    assert.equal(afterExpiredRerender.snapshot.seq, 1);

    // Tap/click hanamaru stamp -> replays animation cleanly (seq=2)
    await browser.evaluate(`document.querySelector('[data-testid="hanamaru-stamp"]').click()`);
    await sleep(60);
    const replayed = await inspectHanamaru();
    assert.equal(replayed.isAnimating, true);
    assert.equal(replayed.seq, '2');
    assert.equal(replayed.snapshot.seq, 2);
    assert.equal(replayed.elapsedVar, '');
    assert.equal(replayed.spiralAnimationName, 'hanamaruDrawPath');

    // Check WCAG AA contrast across all 3 design candidates & companion variants
    for (const slug of ['kokugo-notebook', 'bento-garden', 'pencil-workbench']) {
      await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: '${slug}' })`);
      await sleep(40);
      const check = await inspectHanamaru();
      assert.equal(check.overflowX, false, `${slug}: must not overflow horizontally`);
      assert.ok(
        contrastRatio(parseRgb(check.labelColor), parseRgb(check.labelBg)) >= 4.5,
        `${slug}: hanamaru label contrast must be >= 4.5:1`
      );
    }

    for (const [mode, expectedVariant] of [
      ['cat', 'cat_paw'],
      ['corgi', 'corgi_paw'],
    ]) {
      await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_companion_mode', { companionMode: '${mode}' })`);
      await sleep(40);
      const comp = await inspectHanamaru();
      assert.equal(comp.variant, expectedVariant);
      assert.equal(comp.hasEmblem, true);
      assert.equal(comp.hasPetals, true);
      assert.match(comp.labelText, /はなまる/);
      assert.equal(/hanamaru/i.test(comp.labelText), false);
      assert.ok(
        contrastRatio(parseRgb(comp.labelColor), parseRgb(comp.labelBg)) >= 4.5,
        `${expectedVariant}: hanamaru label contrast must be >= 4.5:1`
      );
    }

    // Mobile 390x844 viewport check
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_companion_mode', { companionMode: 'none' })`);
    await sleep(60);
    const mobileCheck = await inspectHanamaru();
    assert.equal(mobileCheck.overflowX, false, 'Mobile 390x844 complete card must not overflow horizontally');
    assert.ok(mobileCheck.width >= 44 && mobileCheck.height >= 44, `Mobile hanamaru button must be >= 44x44px (got ${mobileCheck.width}x${mobileCheck.height})`);

    // skipped_all tier keeps 🌱 nudge icon and omits hanamaru stamp
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { source: 'curriculum', mode: 'reading' });
      const total = app.getState().sessionProgress.totalItems;
      for (let i = 0; i < total; i += 1) {
        app.dispatchCommand('skip_item', {});
      }
    })()`);
    await sleep(60);
    const skippedCheck = await inspectHanamaru();
    assert.equal(skippedCheck.tier, 'skipped_all');
    assert.equal(skippedCheck.hasNudgeIcon, true);
    assert.equal(skippedCheck.hasStamp, false);

    // prefers-reduced-motion: reduce shows complete static hanamaru with animationName='none'
    await browser.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { source: 'curriculum', mode: 'reading' });
      const total = app.getState().sessionProgress.totalItems;
      for (let i = 0; i < total; i += 1) {
        const expected = app.getState().card.readingExercise.expectedReading;
        app.dispatchCommand('submit_reading', { answer: expected });
        if (!app.getState().sessionProgress.finished) {
          app.dispatchCommand('next_item', {});
        }
      }
    })()`);
    await sleep(80);
    const reduced = await inspectHanamaru();
    assert.equal(reduced.tier, 'hanamaru');
    assert.equal(reduced.hasStamp, true);
    assert.equal(reduced.svgAnimationName, 'none');
    assert.equal(reduced.spiralAnimationName, 'none');
    assert.equal(reduced.petalsAnimationName, 'none');
    assert.equal(reduced.labelAnimationName, 'none');
    assert.equal(reduced.washOpacity, '1');
    assert.equal(reduced.labelOpacity, '1');
    assert.equal(reduced.spiralStrokeDashoffset, '0px');
    assert.equal(reduced.petalsStrokeDashoffset, '0px');

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FB-011: Rendered app UI uses Japanese across reading, companion, writing, session complete, drawers, Parent Hub, and feedback overlay', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb011-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  const FORBIDDEN_EN =
    '\\b(Session Complete|Nice Effort|Ready to Try|Tap to pet|Finished \\d|You aced|Treat time|Coins Earned|Learning Streak|Clean Recalls|Hints Used|Give-Ups|Skipped|Practice List|Parent Hub|Parent Mode|Parent Approval|Parent Only|Unlock|Redeem|Select Grade|Available Coins|Redemption History|Previous month|Next month|Next Sentence|Next Word|Check My Kanji|Give Up|Hide Teacher Guide|Show Teacher Guide|Teacher style|Replay|Speed|Auto: ON|Auto: OFF|Pause|Resume|Close|Cancel|Submit & Auto-Implement|Select a Region|hanamaru|Chubby Cat|Red (?:and|&) White Corgi)\\b';

  async function assertNoEnglishUi(label) {
    const res = await browser.evaluate(`(() => {
      const rx = new RegExp(${JSON.stringify(FORBIDDEN_EN)}, 'i');
      const root = document.getElementById('app');
      const fbRoot = document.getElementById('feedback-root');
      const text = [root?.innerText || '', fbRoot?.innerText || ''].join(' ');
      const match = text.match(rx);
      const attrs = [...document.querySelectorAll('#app [aria-label], #app [title], #app [placeholder], #feedback-root [aria-label], #feedback-root [title], #feedback-root [placeholder]')]
        .flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder')])
        .filter(Boolean);
      const badAttr = attrs.find((a) => rx.test(a)) || null;
      return {
        title: document.title,
        lang: document.documentElement.lang,
        match: match ? match[0] : null,
        badAttr,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()`);
    assert.equal(res.lang, 'ja', `${label}: <html lang> must be ja`);
    assert.equal(/[A-Za-z]{4,}/.test(res.title), false, `${label}: <title> must be Japanese, got "${res.title}"`);
    assert.equal(res.match, null, `${label}: Found leftover English UI text "${res.match}"`);
    assert.equal(res.badAttr, null, `${label}: Found leftover English attribute "${res.badAttr}"`);
    assert.equal(res.overflowX, false, `${label}: must not overflow horizontally`);
  }

  try {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await assertNoEnglishUi('initial reading');

    // Reading hint panels chrome (えいごヒント & 4たくヒント)
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="hint-btn"]').click();
      document.querySelector('[data-testid="choice-hint-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="english-hint-panel"]');
    await browser.waitForSelector('[data-testid="choice-hint-panel"]');
    const hintChrome = await browser.evaluate(`(() => ({
      hintBtn: document.querySelector('[data-testid="hint-btn"]')?.textContent?.trim() || '',
      choiceBtn: document.querySelector('[data-testid="choice-hint-btn"]')?.textContent?.trim() || '',
      hintHeader: document.querySelector('.hint-panel-header')?.textContent?.trim() || '',
      hintTarget: document.querySelector('[data-testid="english-hint-target"]')?.textContent?.trim() || '',
      hintNote: document.querySelector('.hint-bank-note')?.textContent?.trim() || '',
      choiceHeader: document.querySelector('.choice-hint-header')?.textContent?.trim() || '',
    }))()`);
    assert.match(hintChrome.hintBtn, /えいごヒント ひょうじ中/);
    assert.match(hintChrome.choiceBtn, /4たくヒント ひょうじ中/);
    assert.match(hintChrome.hintHeader, /えいごヒント/);
    assert.match(hintChrome.hintHeader, /いみ：/);
    assert.match(hintChrome.hintTarget, /もんだいのことば：/);
    assert.match(hintChrome.hintNote, /れんしゅうリスト/);
    assert.match(hintChrome.choiceHeader, /4つのヒント/);

    // Reset fresh, test Cat & Corgi companion modes + correct answer with auto-advance bar
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('reset_progress', {})`);
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');
    await browser.evaluate(`document.querySelector('[data-testid="companion-btn-corgi"]').click()`);
    await browser.waitForSelector('[data-testid="companion-buddy"]');
    await assertNoEnglishUi('reading + corgi companion');

    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="companion-btn-cat"]').click();
      const expected = window.__KANJI_APP__.getState().card.readingExercise.expectedReading;
      const input = document.querySelector('[data-testid="reading-text-input"]');
      input.value = expected;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="reading-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="auto-advance-bar"]');
    await assertNoEnglishUi('reading correct + cat companion + auto-advance');

    // Complete full 12-item chained session with Cat companion -> verify exact FB-011 session-complete-card!
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      let guard = 0;
      while (!app.getState().sessionProgress?.finished && guard++ < 20) {
        if (app.getState().card?.attempt?.canAdvance) {
          app.dispatchCommand('next_item', {});
        } else {
          app.dispatchCommand('give_up', {});
          app.dispatchCommand('next_item', {});
        }
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    const completeAudit = await browser.evaluate(`(() => ({
      heading: document.querySelector('[data-testid="session-complete-card"] h2')?.textContent?.trim() || '',
      summary: document.querySelector('[data-testid="session-complete-summary"]')?.textContent?.trim() || '',
      companionSpeech: document.querySelector('[data-testid="companion-speech"]')?.textContent?.trim() || '',
      hasSpeechEn: Boolean(document.querySelector('[data-testid="companion-speech-en"]')),
      hasHanamaruEn: Boolean(document.querySelector('.hanamaru-label-en')),
      statsText: document.querySelector('.complete-stats')?.textContent?.replace(/\\s+/g, ' ').trim() || '',
    }))()`);
    assert.match(completeAudit.heading, /おつかれさま|よく がんばったね/);
    assert.equal(completeAudit.hasSpeechEn, false);
    assert.equal(completeAudit.hasHanamaruEn, false);
    assert.match(completeAudit.summary, /1年生のもんだい/);
    assert.match(completeAudit.summary, /12もん/);
    assert.match(completeAudit.summary, /6もん/);
    assert.match(completeAudit.summary, /0字/);
    assert.match(completeAudit.companionSpeech, /なでてみて♪/);
    assert.match(completeAudit.statsText, /もらったコイン/);
    assert.match(completeAudit.statsText, /れんぞく学習/);
    await assertNoEnglishUi('session complete card (effort)');

    // Also verify skipped_all completion card in Japanese
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { grade: 1, sessionOrder: 'reading_only', source: 'curriculum' });
      while (!app.getState().sessionProgress?.finished) {
        app.dispatchCommand('skip_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"][data-completion-tier="skipped_all"]');
    await assertNoEnglishUi('session complete card (skipped_all)');

    // Clean hanamaru completion card (seed >= 100 coins for rewards redemption too)
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { grade: 1, sessionOrder: 'reading_only', source: 'curriculum' });
      while (!app.getState().sessionProgress?.finished) {
        const expected = app.getState().card.readingExercise.expectedReading;
        app.dispatchCommand('submit_reading', { answer: expected });
        app.dispatchCommand('next_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"][data-completion-tier="hanamaru"]');
    await assertNoEnglishUi('session complete card (hanamaru)');

    // Practice List drawer
    await browser.evaluate(`document.querySelector('[data-testid="learning-bank-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    await assertNoEnglishUi('learning bank drawer');
    await browser.evaluate(`document.querySelector('[data-testid="close-learning-bank-btn"]').click()`);

    // Parent Hub all 3 tabs (locked & unlocked, including redeemed history on rewards tab)
    for (const tab of ['rewards', 'calendar', 'grade']) {
      await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
      await browser.waitForSelector('[data-testid="rewards-hub-drawer"]');
      await browser.evaluate(`document.querySelector('[data-testid="hub-tab-${tab}"]').click()`);
      await sleep(40);
      await assertNoEnglishUi(`parent hub ${tab} locked`);
      if (tab === 'rewards' || tab === 'grade') {
        await browser.evaluate(`(() => {
          const q = document.querySelector('[data-testid="parent-gate-question"]').textContent;
          const m = q.match(/(\\d+)\\s*×\\s*(\\d+)/);
          const inp = document.querySelector('[data-testid="parent-gate-input"]');
          inp.value = String(Number(m[1]) * Number(m[2]));
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-testid="parent-gate-unlock-btn"]').click();
        })()`);
        await browser.waitForSelector('[data-testid="parent-gate-unlocked"]');
        if (tab === 'rewards') {
          await assertNoEnglishUi('parent hub rewards unlocked');
          await browser.evaluate(`document.querySelector('[data-testid="redeem-reward-btn-tv-15"]').click()`);
          await browser.waitForSelector('[data-testid="redemption-history-list"]');
          await assertNoEnglishUi('parent hub rewards unlocked with redemption history');
        } else {
          await assertNoEnglishUi('parent hub grade unlocked');
        }
      }
      await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    }

    // Writing mode + stroke order demo
    await browser.evaluate(`(() => {
      window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'writing' });
      window.__KANJI_APP__.dispatchCommand('give_up', {});
    })()`);
    await browser.waitForSelector('[data-testid="stroke-order-demo"]');
    await assertNoEnglishUi('writing mode + stroke order demo');

    // Builder mode + feedback overlay picker, composer modal (with Japanese design name), and populated queue
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await browser.waitForSelector('[data-testid="feedback-trigger-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="feedback-trigger-btn"]').click()`);
    await browser.waitForSelector('[data-testid="feedback-picker-bar"]');
    await assertNoEnglishUi('feedback picker bar');

    // Click an element inside #app to open composer modal
    await browser.evaluate(`(() => {
      const target = document.querySelector('[data-testid="reading-card"], [data-testid="writing-prompt-pane"]');
      const r = target.getBoundingClientRect();
      const layer = document.querySelector('[data-testid="feedback-selection-layer"]');
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + 30);
      layer.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: cx, clientY: cy, pointerId: 11, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 11, pointerType: 'mouse' }));
      layer.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 11, pointerType: 'mouse' }));
    })()`);
    await browser.waitForSelector('[data-testid="feedback-composer-modal"]');
    const composerChips = await browser.evaluate(
      `document.querySelector('.fb-region-chips')?.textContent || ''`
    );
    assert.match(composerChips, /デュアル・ペンシル工房/, 'Composer context chip must display Japanese design name');
    assert.equal(composerChips.includes('pencil-workbench'), false);
    await assertNoEnglishUi('feedback composer modal');

    // Submit a Japanese feedback item and inspect populated queue card
    await browser.evaluate(`(() => {
      const title = document.querySelector('[data-testid="feedback-title-input"]');
      const desc = document.querySelector('[data-testid="feedback-description-input"]');
      title.value = 'もじのおおきさ';
      title.dispatchEvent(new Event('input', { bubbles: true }));
      desc.value = 'もじを もうすこし おおきく してください。';
      desc.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="feedback-submit-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="feedback-item-FB-001"]');
    await assertNoEnglishUi('feedback populated queue drawer');

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-012: toned-down stats, two-decision complete card, gate-free student reward selection, and gated Parent Hub coin redemption', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb012-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  function parseRgb(str) {
    const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  }

  function contrastRatio(fgRgb, bgRgb) {
    const lum = (rgb) => {
      const [r, g, b] = rgb.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const l1 = Math.max(lum(fgRgb), lum(bgRgb));
    const l2 = Math.min(lum(fgRgb), lum(bgRgb));
    return (l1 + 0.05) / (l2 + 0.05);
  }

  const FORBIDDEN_EN =
    '\\b(Parent Hub|Parent Mode|Parent Gate|Parent Approval|Parent Only|Unlock|Redeem|Available Coins|Select Grade|OK|Cancel|Close|Review|Reward)\\b';

  try {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1407,
      height: 1083,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="reading-card"]');

    // Finish Grade 1 reading_only with 1 give_up (so previousReview is available + coins earned cleanly)
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('set_design_candidate', { designCandidate: 'pencil-workbench' });
      app.dispatchCommand('start_session', { grade: 1, sessionOrder: 'reading_only', source: 'curriculum' });
      app.dispatchCommand('give_up', {});
      app.dispatchCommand('next_item', {});
      while (!app.getState().sessionProgress?.finished) {
        const exp = app.getState().card.readingExercise.expectedReading;
        app.dispatchCommand('submit_reading', { answer: exp });
        app.dispatchCommand('next_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');

    // 1. Toned-down stats, hanamaru preserved, two-decision grid focused, accurate coin range badge, secondary actions demoted
    const completeState = await browser.evaluate(`(() => {
      const card = document.querySelector('[data-testid="session-complete-card"]');
      const details = document.querySelector('[data-testid="complete-stats-details"]');
      const toggle = document.querySelector('[data-testid="complete-stats-toggle"]');
      const reviewCard = document.querySelector('[data-testid="complete-decision-review"]');
      const rewardCard = document.querySelector('[data-testid="complete-decision-reward"]');
      const reviewBadge = reviewCard.querySelector('.complete-decision-badge');
      const reviewBtn = document.querySelector('[data-testid="start-previous-review-from-complete"]');
      const rewardBtn = document.querySelector('[data-testid="open-rewards-from-complete"]');
      const flipBtn = document.querySelector('[data-testid="flip-and-replay-btn"]');
      const restartBtn = document.querySelector('[data-testid="restart-session-btn"]');
      const toggleRect = toggle.getBoundingClientRect();
      const reviewRect = reviewBtn.getBoundingClientRect();
      const rewardRect = rewardBtn.getBoundingClientRect();
      const flipRect = flipBtn.getBoundingClientRect();
      const restartRect = restartBtn.getBoundingClientRect();
      const coinsSpan = document.querySelector('[data-testid="session-complete-coins"]');
      return {
        hasHanamaru: Boolean(card.querySelector('[data-testid="hanamaru-stamp"]')),
        hasOldStatPills: card.querySelectorAll('.stat-pill').length,
        detailsInitiallyOpen: Boolean(details?.open),
        toggleText: toggle?.textContent?.trim() || '',
        toggleH: Math.round(toggleRect.height),
        toggleColors: [getComputedStyle(toggle).color, getComputedStyle(card).backgroundColor],
        reviewBadgeText: reviewBadge?.textContent?.trim() || '',
        reviewBadgeColors: [getComputedStyle(reviewBadge).color, getComputedStyle(reviewBadge).backgroundColor],
        reviewCardTitle: reviewCard?.querySelector('.complete-decision-title')?.textContent?.trim() || '',
        rewardCardTitle: rewardCard?.querySelector('.complete-decision-title')?.textContent?.trim() || '',
        reviewBtnLabel: reviewBtn?.textContent?.trim() || '',
        rewardBtnLabel: rewardBtn?.textContent?.trim() || '',
        reviewBtnSize: { w: Math.round(reviewRect.width), h: Math.round(reviewRect.height) },
        rewardBtnSize: { w: Math.round(rewardRect.width), h: Math.round(rewardRect.height) },
        flipBtnSize: { w: Math.round(flipRect.width), h: Math.round(flipRect.height) },
        restartBtnSize: { w: Math.round(restartRect.width), h: Math.round(restartRect.height) },
        flipColors: [getComputedStyle(flipBtn).color, getComputedStyle(flipBtn).backgroundColor],
        secondaryHasFlip: Boolean(document.querySelector('[data-testid="complete-secondary-actions"] [data-testid="flip-and-replay-btn"]')),
        secondaryHasRestart: Boolean(document.querySelector('[data-testid="complete-secondary-actions"] [data-testid="restart-session-btn"]')),
        coinsFontSize: parseFloat(getComputedStyle(coinsSpan).fontSize),
        coinsColor: getComputedStyle(coinsSpan).color,
        cardBg: getComputedStyle(card).backgroundColor,
        rewardBtnBg: getComputedStyle(rewardBtn).backgroundColor,
        rewardBtnColor: getComputedStyle(rewardBtn).color,
        restartCount: document.querySelectorAll('[data-testid="restart-session-btn"]').length,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        coinsBefore: window.__KANJI_APP__.getState().rewards.coins,
        hasForbiddenEn: new RegExp(${JSON.stringify(FORBIDDEN_EN)}, 'i').test(card.innerText),
      };
    })()`);

    assert.equal(completeState.hasHanamaru, true, 'FB-010 hanamaru stamp must be preserved');
    assert.equal(completeState.hasOldStatPills, 0, 'Loud 6-tile KPI stat-pills must be removed');
    assert.equal(completeState.detailsInitiallyOpen, false, 'Granular stats must start collapsed');
    assert.match(completeState.toggleText, /くわしい きろく/);
    assert.ok(completeState.toggleH >= 44, `Stats toggle must be >= 44px tall (got ${completeState.toggleH})`);
    assert.match(completeState.reviewBadgeText, /\+1〜10 コインが もらえるよ/);
    assert.match(completeState.reviewCardTitle, /ふくしゅう/);
    assert.match(completeState.rewardCardTitle, /ごほうび/);
    assert.match(completeState.reviewBtnLabel, /まえの れんしゅう \(1\)/);
    assert.match(completeState.rewardBtnLabel, /ごほうびを えらぶ/);
    assert.ok(completeState.reviewBtnSize.w >= 44 && completeState.reviewBtnSize.h >= 44);
    assert.ok(completeState.rewardBtnSize.w >= 44 && completeState.rewardBtnSize.h >= 44);
    assert.ok(completeState.flipBtnSize.w >= 44 && completeState.flipBtnSize.h >= 44);
    assert.ok(completeState.restartBtnSize.w >= 44 && completeState.restartBtnSize.h >= 44);
    assert.equal(completeState.secondaryHasFlip, true);
    assert.equal(completeState.secondaryHasRestart, true);
    assert.equal(completeState.restartCount, 1);
    assert.ok(completeState.coinsFontSize <= 14, `Toned-down stats text must stay compact (got ${completeState.coinsFontSize}px)`);
    assert.ok(contrastRatio(parseRgb(completeState.coinsColor), parseRgb(completeState.cardBg)) >= 4.5);
    assert.ok(contrastRatio(parseRgb(completeState.rewardBtnColor), parseRgb(completeState.rewardBtnBg)) >= 4.5);
    assert.ok(contrastRatio(parseRgb(completeState.toggleColors[0]), parseRgb(completeState.toggleColors[1])) >= 4.5);
    assert.ok(contrastRatio(parseRgb(completeState.reviewBadgeColors[0]), parseRgb(completeState.reviewBadgeColors[1])) >= 4.5);
    assert.ok(contrastRatio(parseRgb(completeState.flipColors[0]), parseRgb(completeState.flipColors[1])) >= 4.5);
    assert.equal(completeState.overflowX, false);
    assert.equal(completeState.hasForbiddenEn, false);

    // Expand details and confirm granular counts remain readable
    await browser.evaluate(`document.querySelector('[data-testid="complete-stats-toggle"]').click()`);
    const expandedDetailsText = await browser.evaluate(
      `document.querySelector('[data-testid="complete-stats-details"]')?.textContent?.replace(/\\s+/g, ' ').trim() || ''`
    );
    assert.match(expandedDetailsText, /バッチリせいかい/);
    assert.match(expandedDetailsText, /こたえをみた/);

    // 2. Open student reward selection view -> NO parent gate, NO redeem button, talk-to-parents guidance!
    await browser.evaluate(`document.querySelector('[data-testid="open-rewards-from-complete"]').click()`);
    await browser.waitForSelector('[data-testid="student-rewards-drawer"]');

    const drawerAudit = await browser.evaluate(`(() => {
      const drawer = document.querySelector('[data-testid="student-rewards-drawer"]');
      const backdrop = document.querySelector('[data-testid="student-rewards-backdrop"]');
      const option = document.querySelector('[data-testid="student-reward-option-tv-15"]');
      const closeBtn = document.querySelector('[data-testid="close-student-rewards-btn"]');
      const guidanceEl = document.querySelector('[data-testid="talk-to-parents-guidance"]');
      const optRect = option.getBoundingClientRect();
      const closeRect = closeBtn.getBoundingClientRect();
      const nonBackdropChildren = [...document.getElementById('app').children].filter((el) => el !== backdrop);
      const allBackgroundInert = nonBackdropChildren.length > 0 && nonBackdropChildren.every((el) => el.inert && el.getAttribute('aria-hidden') === 'true');
      return {
        hasParentGate: Boolean(drawer.querySelector('[data-testid="parent-gate-panel"], [data-testid="parent-gate-question"], [data-testid="parent-gate-input"], [data-testid="parent-gate-unlock-btn"]')),
        hasRedeemBtn: Boolean(drawer.querySelector('[data-action="redeem-reward"], [data-testid^="redeem-reward-btn-"]')),
        hasAddForm: Boolean(drawer.querySelector('[data-testid="add-parent-reward-form"]')),
        hasOldHiddenLabel: drawer.innerText.includes('🔒 おとな'),
        guidance: guidanceEl?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        guidanceRole: guidanceEl?.getAttribute('role') || null,
        guidanceLive: guidanceEl?.getAttribute('aria-live') || null,
        hasReviewNote: Boolean(drawer.querySelector('[data-testid="student-review-summary-note"]')),
        optionSize: { w: Math.round(optRect.width), h: Math.round(optRect.height) },
        optionColors: [getComputedStyle(option).color, getComputedStyle(option).backgroundColor],
        closeSize: { w: Math.round(closeRect.width), h: Math.round(closeRect.height) },
        focusedId: document.activeElement?.getAttribute('data-testid') || null,
        bodyDrawerOpen: document.body.classList.contains('drawer-open'),
        allBackgroundInert,
        hasForbiddenEn: new RegExp(${JSON.stringify(FORBIDDEN_EN)}, 'i').test(drawer.innerText),
      };
    })()`);

    assert.equal(drawerAudit.hasParentGate, false, 'Student reward selection must NOT show parent gate');
    assert.equal(drawerAudit.hasRedeemBtn, false, 'Student reward selection must NOT expose redeem/coin-consume buttons');
    assert.equal(drawerAudit.hasAddForm, false);
    assert.equal(drawerAudit.hasOldHiddenLabel, false);
    assert.match(drawerAudit.guidance, /おうちの ひとと おはなししよう/);
    assert.match(drawerAudit.guidance, /上の「🪙コイン」ボタン（おとなかくにん）/);
    assert.equal(drawerAudit.guidanceRole, 'status');
    assert.equal(drawerAudit.guidanceLive, 'polite');
    assert.equal(drawerAudit.hasReviewNote, true);
    assert.ok(drawerAudit.optionSize.w >= 44 && drawerAudit.optionSize.h >= 44);
    assert.ok(drawerAudit.closeSize.w >= 44 && drawerAudit.closeSize.h >= 44);
    assert.ok(contrastRatio(parseRgb(drawerAudit.optionColors[0]), parseRgb(drawerAudit.optionColors[1])) >= 4.5);
    assert.equal(drawerAudit.focusedId, 'close-student-rewards-btn');
    assert.equal(drawerAudit.bodyDrawerOpen, true);
    assert.equal(drawerAudit.allBackgroundInert, true);
    assert.equal(drawerAudit.hasForbiddenEn, false);

    // Shift+Tab AND forward Tab wrap stay strictly trapped inside student-rewards-drawer
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    const afterShiftTab = await browser.evaluate(`({
      inDrawer: document.querySelector('[data-testid="student-rewards-drawer"]').contains(document.activeElement),
      activeId: document.activeElement?.getAttribute('data-testid') || null,
    })`);
    assert.equal(afterShiftTab.inDrawer, true, 'Shift+Tab must stay trapped inside student-rewards-drawer');
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const afterForwardTab = await browser.evaluate(`({
      inDrawer: document.querySelector('[data-testid="student-rewards-drawer"]').contains(document.activeElement),
      activeId: document.activeElement?.getAttribute('data-testid') || null,
    })`);
    assert.equal(afterForwardTab.inDrawer, true, 'Forward Tab must wrap inside student-rewards-drawer');
    assert.equal(afterForwardTab.activeId, 'close-student-rewards-btn');

    // Capture live-region node reference before selecting -> verify in-place update + toggle-off on repeat click!
    const afterSelect = await browser.evaluate(`(() => {
      const guidanceBefore = document.querySelector('[data-testid="talk-to-parents-guidance"]');
      const opt = document.querySelector('[data-testid="student-reward-option-tv-15"]');
      opt.focus();
      opt.click();
      const guidanceAfter = document.querySelector('[data-testid="talk-to-parents-guidance"]');
      const selectedResult = {
        sameLiveNode: guidanceBefore === guidanceAfter,
        pressed: opt.getAttribute('aria-pressed'),
        focusedId: document.activeElement?.getAttribute('data-testid') || null,
        guidance: guidanceAfter?.textContent?.replace(/\\s+/g, ' ').trim() || '',
        guidanceContrast: [getComputedStyle(guidanceAfter).color, getComputedStyle(guidanceAfter).backgroundColor],
        coinsAfter: window.__KANJI_APP__.getState().rewards.coins,
        redemptionsCount: window.__KANJI_APP__.getState().rewards.redemptions.length,
      };
      // Repeat click toggles off cleanly
      opt.click();
      selectedResult.pressedAfterToggleOff = opt.getAttribute('aria-pressed');
      selectedResult.guidanceAfterToggleOff = guidanceAfter?.textContent?.replace(/\\s+/g, ' ').trim() || '';
      // Re-select so tv-15 remains highlighted
      opt.click();
      return selectedResult;
    })()`);
    assert.equal(afterSelect.sameLiveNode, true, 'Live region node must persist across selection updates');
    assert.equal(afterSelect.pressed, 'true');
    assert.equal(afterSelect.focusedId, 'student-reward-option-tv-15');
    assert.match(afterSelect.guidance, /テレビ 15ふん/);
    assert.match(afterSelect.guidance, /おうちの ひとに おはなしして/);
    assert.match(afterSelect.guidance, /上の「🪙コイン」ボタン（おとなかくにん）で コイン（50）を つかうよ/);
    assert.ok(contrastRatio(parseRgb(afterSelect.guidanceContrast[0]), parseRgb(afterSelect.guidanceContrast[1])) >= 4.5);
    assert.equal(afterSelect.coinsAfter, completeState.coinsBefore, 'Selecting a reward must NOT consume coins');
    assert.equal(afterSelect.redemptionsCount, 0);
    assert.equal(afterSelect.pressedAfterToggleOff, 'false', 'Repeat click must toggle aria-pressed back to false');
    assert.match(afterSelect.guidanceAfterToggleOff, /おうちの ひとと おはなししよう/);

    // Escape closes student rewards drawer and restores focus to open-rewards-from-complete
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(40);
    const afterEsc = await browser.evaluate(`({
      drawerOpen: Boolean(document.querySelector('[data-testid="student-rewards-drawer"]')),
      bodyDrawerOpen: document.body.classList.contains('drawer-open'),
      focusedId: document.activeElement?.getAttribute('data-testid') || null,
    })`);
    assert.equal(afterEsc.drawerOpen, false);
    assert.equal(afterEsc.bodyDrawerOpen, false);
    assert.equal(afterEsc.focusedId, 'open-rewards-from-complete');

    // Backdrop click closes student rewards drawer cleanly
    await browser.evaluate(`document.querySelector('[data-testid="open-rewards-from-complete"]').click()`);
    await browser.waitForSelector('[data-testid="student-rewards-backdrop"]');
    await browser.evaluate(`(() => {
      const bd = document.querySelector('[data-testid="student-rewards-backdrop"]');
      bd.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    })()`);
    await sleep(40);
    assert.equal(await browser.evaluate(`Boolean(document.querySelector('[data-testid="student-rewards-drawer"]'))`), false);

    // 3. Always-visible coin wallet button opens Parent Hub directly to gated Rewards tab for consuming coins!
    await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="parent-gate-panel"]');
    const lockedRedeem = await browser.evaluate(
      `document.querySelector('[data-testid="redeem-reward-btn-tv-15"]')?.disabled`
    );
    assert.equal(lockedRedeem, true, 'Parent Hub coin redemption must remain gated');

    const prompt = await browser.evaluate(`document.querySelector('[data-testid="parent-gate-question"]').textContent`);
    const match = prompt.match(/(\d+)\s*×\s*(\d+)/);
    const answer = Number(match[1]) * Number(match[2]);
    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="parent-gate-input"]');
      inp.value = '${answer}';
      document.querySelector('[data-testid="parent-gate-unlock-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="parent-gate-unlocked"]');
    await browser.evaluate(`document.querySelector('[data-testid="redeem-reward-btn-tv-15"]').click()`);
    await sleep(40);
    const afterParentRedeem = await browser.evaluate(`({
      coins: window.__KANJI_APP__.getState().rewards.coins,
      redemptions: window.__KANJI_APP__.getState().rewards.redemptions.length,
    })`);
    assert.equal(afterParentRedeem.coins, completeState.coinsBefore - 50);
    assert.equal(afterParentRedeem.redemptions, 1);

    // Also redeem bedtime-story (40 coins) so remaining balance is guaranteed < 100 for unaffordable CTA check
    if (afterParentRedeem.coins >= 100) {
      await browser.evaluate(`document.querySelector('[data-testid="redeem-reward-btn-bedtime-story"]').click()`);
      await sleep(40);
    }
    const postRedeemCoins = await browser.evaluate(`window.__KANJI_APP__.getState().rewards.coins`);
    assert.ok(postRedeemCoins < 100, `Expected remaining coins < 100 to test unaffordable reward CTA (got ${postRedeemCoins})`);

    // Close Parent Hub -> auto-relocks
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    await sleep(40);

    // 3b. Open student rewards drawer when coins < tv-30 cost -> pick tv-30 -> CTA launches previous review cleanly!
    await browser.evaluate(`document.querySelector('[data-testid="open-rewards-from-complete"]').click()`);
    await browser.waitForSelector('[data-testid="student-rewards-drawer"]');
    await browser.evaluate(`document.querySelector('[data-testid="student-reward-option-tv-30"]').click()`);
    await browser.waitForSelector('[data-testid="student-rewards-review-cta"]');
    await browser.evaluate(`document.querySelector('[data-testid="student-rewards-review-cta"]').click()`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const launchedReview = await browser.evaluate(`({
      drawerOpen: Boolean(document.querySelector('[data-testid="student-rewards-drawer"]')),
      source: window.__KANJI_APP__.getState().sessionProgress.source,
    })`);
    assert.equal(launchedReview.drawerOpen, false);
    assert.equal(launchedReview.source, 'previous_review');

    // 3c. Writing-mode selectstart exemption for student-rewards-drawer + bank reinforcement launch from complete-decision-review
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { grade: 1, sessionOrder: 'writing_only', source: 'curriculum' });
      while (!app.getState().sessionProgress?.finished) {
        app.dispatchCommand('give_up', {});
        app.dispatchCommand('next_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    // Complete another clean writing session while Learning Bank remains active -> tests Decision 1 bank button!
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_session', { grade: 1, sessionOrder: 'reading_only', source: 'curriculum' });
      while (!app.getState().sessionProgress?.finished) {
        const exp = app.getState().card.readingExercise.expectedReading;
        app.dispatchCommand('submit_reading', { answer: exp });
        app.dispatchCommand('next_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="review-writing-bank-from-complete"]');
    // Open student drawer in writing mode via complete card after flipping mode to writing
    await browser.evaluate(`(() => {
      document.body.dataset.mode = 'writing';
      document.querySelector('[data-testid="open-rewards-from-complete"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="student-rewards-drawer"]');
    const writingExempt = await browser.evaluate(`(() => {
      const bodyEl = document.querySelector('[data-testid="talk-to-parents-guidance"]');
      const evt = new Event('selectstart', { bubbles: true, cancelable: true });
      bodyEl.dispatchEvent(evt);
      return {
        prevented: evt.defaultPrevented,
        userSelect: getComputedStyle(bodyEl).userSelect,
      };
    })()`);
    assert.equal(writingExempt.prevented, false, 'student-rewards-drawer must exempt selectstart in writing mode');
    assert.notEqual(writingExempt.userSelect, 'none');
    await browser.evaluate(`document.querySelector('[data-testid="close-student-rewards-btn"]').click()`);
    await browser.waitForSelector('[data-testid="review-writing-bank-from-complete"]');
    await browser.evaluate(`document.querySelector('[data-testid="review-writing-bank-from-complete"]').click()`);
    await browser.waitForSelector('[data-testid="writing-canvas-pane"]');
    assert.equal(await browser.evaluate(`window.__KANJI_APP__.getState().sessionProgress.source`), 'reinforcement');

    // 4. Verify 0-error completion card keeps unique restart-session-btn in Decision 1 + mobile/all-3-design layout (including student drawer!)
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('reset_progress', {});
      app.dispatchCommand('start_session', { grade: 1, sessionOrder: 'reading_only', source: 'curriculum' });
      while (!app.getState().sessionProgress?.finished) {
        const exp = app.getState().card.readingExercise.expectedReading;
        app.dispatchCommand('submit_reading', { answer: exp });
        app.dispatchCommand('next_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    const cleanAudit = await browser.evaluate(`({
      reviewBadge: document.querySelector('[data-testid="complete-decision-review"] .complete-decision-badge')?.textContent?.trim() || '',
      hasRestartInDecision1: Boolean(document.querySelector('[data-testid="complete-decision-review"] [data-testid="restart-session-btn"]')),
      restartCount: document.querySelectorAll('[data-testid="restart-session-btn"]').length,
    })`);
    assert.match(cleanAudit.reviewBadge, /まちがえ ゼロ/);
    assert.equal(cleanAudit.hasRestartInDecision1, true);
    assert.equal(cleanAudit.restartCount, 1);

    // Check all 3 designs at 390x844 mobile viewport (zero overflow + contrast + wallet button visible)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    for (const slug of ['kokugo-notebook', 'pencil-workbench', 'bento-garden']) {
      await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: '${slug}' })`);
      await sleep(50);
      const mobileAudit = await browser.evaluate(`(() => {
        const reviewCard = document.querySelector('[data-testid="complete-decision-review"]');
        const rewardCard = document.querySelector('[data-testid="complete-decision-reward"]');
        const reviewDesc = reviewCard.querySelector('.complete-decision-desc');
        const coinsSpan = document.querySelector('[data-testid="session-complete-coins"]');
        const card = document.querySelector('[data-testid="session-complete-card"]');
        const walletToggle = document.querySelector('[data-testid="rewards-hub-toggle"]');
        const walletRect = walletToggle.getBoundingClientRect();
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          reviewDescColors: [getComputedStyle(reviewDesc).color, getComputedStyle(reviewCard).backgroundColor],
          coinsColors: [getComputedStyle(coinsSpan).color, getComputedStyle(card).backgroundColor],
          stackedVertically: rewardCard.getBoundingClientRect().top >= reviewCard.getBoundingClientRect().bottom - 1,
          walletVisible: walletRect.width > 0 && walletRect.height > 0 && getComputedStyle(walletToggle).display !== 'none',
        };
      })()`);
      assert.equal(mobileAudit.overflowX, false, `${slug} mobile complete card must not overflow`);
      assert.equal(mobileAudit.stackedVertically, true, `${slug} mobile decision cards must stack vertically`);
      assert.equal(mobileAudit.walletVisible, true, `${slug} mobile coin wallet button must remain visible`);
      assert.ok(contrastRatio(parseRgb(mobileAudit.reviewDescColors[0]), parseRgb(mobileAudit.reviewDescColors[1])) >= 4.5, `${slug} review desc contrast`);
      assert.ok(contrastRatio(parseRgb(mobileAudit.coinsColors[0]), parseRgb(mobileAudit.coinsColors[1])) >= 4.5, `${slug} toned-down coins contrast`);

      // Also verify student-rewards-drawer on 390x844 mobile across all 3 designs
      await browser.evaluate(`document.querySelector('[data-testid="open-rewards-from-complete"]').click()`);
      await browser.waitForSelector('[data-testid="student-rewards-drawer"]');
      const mobileDrawer = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-testid="student-rewards-drawer"]');
        const opt = document.querySelector('[data-testid="student-reward-option-tv-15"]');
        const closeBtn = document.querySelector('[data-testid="close-student-rewards-btn"]');
        return {
          overflowX: drawer.scrollWidth > drawer.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth,
          optColors: [getComputedStyle(opt).color, getComputedStyle(opt).backgroundColor],
          closeNoWrap: getComputedStyle(closeBtn).whiteSpace,
          closeH: Math.round(closeBtn.getBoundingClientRect().height),
        };
      })()`);
      assert.equal(mobileDrawer.overflowX, false, `${slug} mobile student rewards drawer must not overflow`);
      assert.equal(mobileDrawer.closeNoWrap, 'nowrap');
      assert.ok(mobileDrawer.closeH >= 44);
      assert.ok(contrastRatio(parseRgb(mobileDrawer.optColors[0]), parseRgb(mobileDrawer.optColors[1])) >= 4.5, `${slug} mobile reward option contrast`);
      await browser.evaluate(`document.querySelector('[data-testid="close-student-rewards-btn"]').click()`);
      await sleep(30);
    }

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test('FB-001 (UI text size): furigana-rule-badge and furigana-rule-pill render larger legible text without overflow', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb001-text-size-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  const measurePill = async (selector, containerSelector) =>
    browser.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const container = document.querySelector(${JSON.stringify(containerSelector)});
      if (!el || !container) return null;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const cr = container.getBoundingClientRect();
      const parseRgb = (str) => (str.match(/[\\d.]+/g) || []).slice(0, 3).map(Number);
      const lum = ([rr, gg, bb]) => [rr, gg, bb]
        .map((v) => v / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
        .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
      const l1 = lum(parseRgb(cs.color));
      const l2 = lum(parseRgb(cs.backgroundColor));
      const contrast = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return {
        text: el.textContent.trim(),
        className: el.className,
        fontSize: parseFloat(cs.fontSize),
        lineHeight: parseFloat(cs.lineHeight),
        paddingTop: parseFloat(cs.paddingTop),
        paddingRight: parseFloat(cs.paddingRight),
        paddingBottom: parseFloat(cs.paddingBottom),
        paddingLeft: parseFloat(cs.paddingLeft),
        borderRadius: parseFloat(cs.borderRadius),
        overflowWrap: cs.overflowWrap,
        contrast: Number(contrast.toFixed(2)),
        height: Number(r.height.toFixed(2)),
        width: Number(r.width.toFixed(2)),
        top: Number(r.top.toFixed(2)),
        bottom: Number(r.bottom.toFixed(2)),
        left: Number(r.left.toFixed(2)),
        right: Number(r.right.toFixed(2)),
        containerTop: Number(cr.top.toFixed(2)),
        containerBottom: Number(cr.bottom.toFixed(2)),
        containerLeft: Number(cr.left.toFixed(2)),
        containerRight: Number(cr.right.toFixed(2)),
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        activeDesign: document.body.dataset.design || '',
      };
    })()`);

  const assertContained = (m, label) => {
    assert.ok(m, `${label} must be rendered`);
    assert.ok(m.left >= m.containerLeft - 0.5, `${label} overflows left`);
    assert.ok(m.right <= m.containerRight + 0.5, `${label} overflows right`);
    assert.ok(m.top >= m.containerTop - 0.5, `${label} overflows top`);
    assert.ok(m.bottom <= m.containerBottom + 0.5, `${label} overflows bottom`);
    assert.ok(m.scrollWidth <= m.innerWidth, `${label} horizontal overflow (${m.scrollWidth} > ${m.innerWidth})`);
  };

  try {
    // 1. Desktop 1280x900 builder writing mode (pencil-workbench, Grade 1, Writing)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
    await enterStudyFromHome(browser);
    await browser.waitForSelector('[data-testid="design-switch-B"]');
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="design-switch-B"]').click();
      document.querySelector('[data-testid="mode-btn-writing"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="writing-prompt-pane"] [data-testid="furigana-rule-badge"]');
    await sleep(100);

    const desktopBadge = await measurePill(
      '[data-testid="furigana-rule-badge"]',
      '[data-testid="writing-prompt-pane"]'
    );
    const desktopTargetHeader = await measurePill(
      '[data-testid="writing-target-header"]',
      '[data-testid="writing-prompt-pane"]'
    );
    assert.ok(desktopBadge, 'furigana-rule-badge must be rendered');
    assert.equal(desktopBadge.activeDesign, 'pencil-workbench');
    assert.ok(desktopBadge.fontSize >= 16, `Expected badge fontSize >= 16px, got ${desktopBadge.fontSize}`);
    assert.ok(desktopBadge.lineHeight >= 22, `Expected readable lineHeight >= 22px, got ${desktopBadge.lineHeight}`);
    assert.equal(desktopBadge.paddingTop, 6);
    assert.equal(desktopBadge.paddingRight, 14);
    assert.equal(desktopBadge.paddingBottom, 6);
    assert.equal(desktopBadge.paddingLeft, 14);
    assert.equal(desktopBadge.borderRadius, 16);
    assert.equal(desktopBadge.overflowWrap, 'break-word');
    assert.ok(desktopBadge.contrast >= 4.5, `Expected WCAG AA contrast >= 4.5, got ${desktopBadge.contrast}`);
    assertContained(desktopBadge, 'Desktop writing badge');

    assert.ok(desktopTargetHeader, 'writing-target-header must be rendered');
    assert.match(desktopTargetHeader.className, /\bfurigana-rule-pill\b/);
    assert.ok(desktopTargetHeader.fontSize >= 16, `Expected target header fontSize >= 16px, got ${desktopTargetHeader.fontSize}`);
    assertContained(desktopTargetHeader, 'Desktop writing target');

    t.diagnostic(
      `desktop writing badge: font=${desktopBadge.fontSize}px lh=${desktopBadge.lineHeight}px pad=${desktopBadge.paddingTop}x${desktopBadge.paddingRight} r=${desktopBadge.borderRadius}px h=${desktopBadge.height}px w=${desktopBadge.width}px contrast=${desktopBadge.contrast}:1 (${desktopBadge.activeDesign})`
    );
    t.diagnostic(
      `desktop writing target: font=${desktopTargetHeader.fontSize}px h=${desktopTargetHeader.height}px w=${desktopTargetHeader.width}px`
    );

    // 2. Verify WCAG AA contrast and containment across the other 2 design themes
    for (const [key, design] of [
      ['A', 'kokugo-notebook'],
      ['C', 'bento-garden'],
    ]) {
      await browser.evaluate(`document.querySelector('[data-testid="design-switch-${key}"]').click()`);
      await sleep(80);
      const themed = await measurePill(
        '[data-testid="furigana-rule-badge"]',
        '[data-testid="writing-prompt-pane"]'
      );
      assert.equal(themed.activeDesign, design);
      assert.ok(themed.fontSize >= 16);
      assert.ok(themed.lineHeight >= 22);
      assert.ok(themed.contrast >= 4.5, `${design} contrast ${themed.contrast} below WCAG AA`);
      assertContained(themed, `${design} writing badge`);
      t.diagnostic(
        `theme ${design}: font=${themed.fontSize}px lh=${themed.lineHeight}px pad=${themed.paddingTop}x${themed.paddingRight} r=${themed.borderRadius}px h=${themed.height}px w=${themed.width}px contrast=${themed.contrast}:1`
      );
    }

    // 3. Desktop 1280x900 builder reading mode (pencil-workbench) and embed header
    await browser.evaluate(`(() => {
      document.querySelector('[data-testid="design-switch-B"]').click();
      document.querySelector('[data-testid="mode-btn-reading"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="reading-card"] [data-testid="furigana-rule-badge"]');
    await sleep(80);
    const desktopReadingBadge = await measurePill(
      '[data-testid="furigana-rule-badge"]',
      '[data-testid="reading-card"]'
    );
    assert.ok(desktopReadingBadge.fontSize >= 16);
    assert.ok(desktopReadingBadge.lineHeight >= 22);
    assertContained(desktopReadingBadge, 'Desktop reading badge');

    await browser.send('Page.navigate', { url: `${baseUrl}/?embed=1` });
    await browser.waitForSelector('[data-testid="embed-header"] .furigana-rule-pill');
    await sleep(80);
    const desktopEmbedPill = await measurePill(
      '[data-testid="embed-header"] .furigana-rule-pill',
      '[data-testid="embed-header"]'
    );
    assert.ok(desktopEmbedPill.fontSize >= 16);
    assert.ok(desktopEmbedPill.lineHeight >= 22);
    assertContained(desktopEmbedPill, 'Desktop embed pill');
    t.diagnostic(
      `desktop (1280x900): reading h=${desktopReadingBadge.height}px w=${desktopReadingBadge.width}px (scrollW=${desktopReadingBadge.scrollWidth}/${desktopReadingBadge.innerWidth}) | embed h=${desktopEmbedPill.height}px w=${desktopEmbedPill.width}px (scrollW=${desktopEmbedPill.scrollWidth}/${desktopEmbedPill.innerWidth})`
    );

    // 4. iPad Landscape (1024x768) & Mobile (390x844): writing badge, reading badge, and embed header pill
    for (const vp of [
      { label: 'ipad-landscape', width: 1024, height: 768, mobile: false },
      { label: 'mobile', width: 390, height: 844, mobile: true },
    ]) {
      await browser.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 2,
        mobile: vp.mobile,
      });

      await browser.send('Page.navigate', { url: `${baseUrl}/?builder=1` });
      await enterStudyFromHome(browser);
      await browser.waitForSelector('[data-testid="mode-btn-reading"]');
      await browser.evaluate(`document.querySelector('[data-testid="mode-btn-reading"]').click()`);
      await browser.waitForSelector('[data-testid="reading-card"] [data-testid="furigana-rule-badge"]');
      await sleep(80);
      const vpReading = await measurePill(
        '[data-testid="furigana-rule-badge"]',
        '[data-testid="reading-card"]'
      );
      assert.ok(vpReading.fontSize >= 16);
      assert.ok(vpReading.lineHeight >= 22);
      assertContained(vpReading, `${vp.label} reading badge`);

      await browser.evaluate(`document.querySelector('[data-testid="mode-btn-writing"]').click()`);
      await browser.waitForSelector('[data-testid="writing-prompt-pane"] [data-testid="furigana-rule-badge"]');
      await sleep(80);
      const vpWriting = await measurePill(
        '[data-testid="furigana-rule-badge"]',
        '[data-testid="writing-prompt-pane"]'
      );
      assert.ok(vpWriting.fontSize >= 16);
      assert.ok(vpWriting.lineHeight >= 22);
      assertContained(vpWriting, `${vp.label} writing badge`);

      await browser.send('Page.navigate', { url: `${baseUrl}/?embed=1` });
      await browser.waitForSelector('[data-testid="embed-header"] .furigana-rule-pill');
      await sleep(80);
      const vpEmbed = await measurePill(
        '[data-testid="embed-header"] .furigana-rule-pill',
        '[data-testid="embed-header"]'
      );
      assert.ok(vpEmbed.fontSize >= 16);
      assert.ok(vpEmbed.lineHeight >= 22);
      assertContained(vpEmbed, `${vp.label} embed pill`);

      t.diagnostic(
        `${vp.label} (${vp.width}x${vp.height}): writing h=${vpWriting.height}px w=${vpWriting.width}px (scrollW=${vpWriting.scrollWidth}/${vpWriting.innerWidth}) | reading h=${vpReading.height}px w=${vpReading.width}px (scrollW=${vpReading.scrollWidth}/${vpReading.innerWidth}) | embed h=${vpEmbed.height}px w=${vpEmbed.width}px (scrollW=${vpEmbed.scrollWidth}/${vpEmbed.innerWidth})`
      );
    }

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FB-015: Home Screen default landing, Resume draft preservation, refreshed non-repeating daily sets 1..4, 4-session daily limit UI & responsive layout', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-fb015-'));
  const { server } = createAppServer({ dataDir: tmpDir, buildId: 'e2e-fb015' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  const FORBIDDEN_EN =
    '\\b(Session Complete|Start Session|Start Next Session|Resume Session|Daily Limit|Come back tomorrow|Reading|Writing|Practice List|Parent Hub|Parent Mode|Select Grade)\\b';

  try {
    // 1. Fresh `/` lands on Home Screen with 0/4 slots, zero unlocked grade tabs (FB-009), Japanese-only UI (FB-011), and >=44px targets
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="home-screen"]');

    const homeInitial = await browser.evaluate(`(() => {
      const home = document.querySelector('[data-testid="home-screen"]');
      const startBtn = document.querySelector('[data-testid="home-start-session-btn"]');
      const startRect = startBtn.getBoundingClientRect();
      const gradeBtn = document.querySelector('[data-testid="home-change-grade-btn"]');
      const gradeRect = gradeBtn.getBoundingClientRect();
      return {
        view: document.body.dataset.view,
        dailyCountText: document.querySelector('[data-testid="home-daily-count"]')?.textContent?.trim(),
        slotCount: document.querySelectorAll('[data-testid^="home-daily-slot-"]').length,
        slot1Status: document.querySelector('[data-testid="home-daily-slot-1"]')?.dataset?.slotStatus,
        gradeTabsCount: document.querySelectorAll('[data-testid^="grade-tab-"], [data-action="select-grade"]').length,
        hasForbiddenEn: new RegExp(${JSON.stringify(FORBIDDEN_EN)}, 'i').test(home.innerText),
        startOk: startRect.width >= 44 && startRect.height >= 44 && !startBtn.disabled,
        gradeOk: gradeRect.width >= 44 && gradeRect.height >= 44,
        startLabel: startBtn.textContent.trim(),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        state: window.__KANJI_APP__.getState().dailySessions,
      };
    })()`);
    assert.equal(homeInitial.view, 'home');
    assert.equal(homeInitial.dailyCountText, '0 / 4 かい');
    assert.equal(homeInitial.slotCount, 4);
    assert.equal(homeInitial.slot1Status, 'next');
    assert.equal(homeInitial.gradeTabsCount, 0, 'FB-009: Home screen must NOT expose unlocked grade-tab buttons');
    assert.equal(homeInitial.hasForbiddenEn, false, 'FB-011: Home screen must use natural Japanese UI copy');
    assert.equal(homeInitial.startOk, true);
    assert.equal(homeInitial.gradeOk, true);
    assert.match(homeInitial.startLabel, /セット1/);
    assert.equal(homeInitial.overflowX, false);
    assert.equal(homeInitial.state.sessionsCompletedToday, 0);

    // 2. Responsive check across all 3 designs & 390x844 mobile viewport (zero overflow + >=44px targets)
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    for (const slug of ['kokugo-notebook', 'pencil-workbench', 'bento-garden']) {
      await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: '${slug}' })`);
      await sleep(50);
      const mobileHome = await browser.evaluate(`(() => {
        const startRect = document.querySelector('[data-testid="home-start-session-btn"]').getBoundingClientRect();
        const kpiRects = [...document.querySelectorAll('.home-kpi-btn')].map((el) => {
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });
        return {
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
          startOk: startRect.width >= 44 && startRect.height >= 44,
          kpisOk: kpiRects.every((k) => k.w >= 44 && k.h >= 44),
        };
      })()`);
      assert.equal(mobileHome.overflowX, false, `${slug} mobile Home screen must not overflow`);
      assert.equal(mobileHome.startOk, true, `${slug} mobile Start CTA must be >= 44x44px`);
      assert.equal(mobileHome.kpisOk, true, `${slug} mobile KPI buttons must be >= 44x44px`);
    }

    // Back to desktop pencil-workbench
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_design_candidate', { designCandidate: 'pencil-workbench' })`);
    await sleep(50);

    // 3. Start Session 1 from Home -> type draft -> return Home -> Resume preserves draft!
    await browser.evaluate(`document.querySelector('[data-testid="home-start-session-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    const session1Sig = await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="reading-text-input"]');
      inp.value = 'がっ';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      const sig = window.__KANJI_APP__.getState().sessionProgress.setVariant;
      document.querySelector('[data-testid="home-nav-btn"]').click();
      return sig;
    })()`);
    assert.equal(session1Sig, 0);
    await browser.waitForSelector('[data-testid="home-resume-session-btn"]');
    const inProgHome = await browser.evaluate(`({
      slot1: document.querySelector('[data-testid="home-daily-slot-1"]')?.dataset?.slotStatus,
      hasResume: Boolean(document.querySelector('[data-testid="home-resume-session-btn"]')),
    })`);
    assert.equal(inProgHome.slot1, 'in_progress');
    assert.equal(inProgHome.hasResume, true);

    await browser.evaluate(`document.querySelector('[data-testid="home-resume-session-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    const resumedDraft = await browser.evaluate(`document.querySelector('[data-testid="reading-text-input"]').value`);
    assert.equal(resumedDraft, 'がっ', 'FB-015: Returning Home and resuming must preserve typed reading draft');

    // 3b. EGM: Writing canvas strokes survive Study -> Home -> Resume, and Enter on Home does NOT advance a resolved reading card!
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('submit_reading', { answer: app.getState().card.readingExercise.expectedReading });
      document.querySelector('[data-testid="home-nav-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="home-screen"]');
    const enterOnHomeCheck = await browser.evaluate(`(() => {
      const beforeIdx = window.__KANJI_APP__.getState().sessionProgress.currentIndex;
      const beforeView = window.__KANJI_APP__.getState().activeView;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const afterIdx = window.__KANJI_APP__.getState().sessionProgress.currentIndex;
      const afterView = window.__KANJI_APP__.getState().activeView;
      return { beforeIdx, afterIdx, beforeView, afterView };
    })()`);
    assert.equal(enterOnHomeCheck.beforeView, 'home');
    assert.equal(enterOnHomeCheck.afterView, 'home');
    assert.equal(enterOnHomeCheck.afterIdx, enterOnHomeCheck.beforeIdx, 'Enter on Home must NOT advance resolved reading card in background');

    // Closing drawers opened from Home restores focus cleanly to the triggering home-* button
    await browser.evaluate(`document.querySelector('[data-testid="home-change-grade-btn"]').click()`);
    await browser.waitForSelector('[data-testid="rewards-hub-drawer"]');
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);
    const focusAfterGradeDrawer = await browser.evaluate(`document.activeElement?.dataset?.testid || null`);
    assert.equal(focusAfterGradeDrawer, 'home-change-grade-btn', 'Closing Parent Hub opened from Home must restore focus to home-change-grade-btn');

    await browser.evaluate(`document.querySelector('[data-testid="home-stat-coins"]').click()`);
    await browser.waitForSelector('[data-testid="student-rewards-drawer"]');
    await browser.evaluate(`document.querySelector('[data-testid="close-student-rewards-btn"]').click()`);
    const focusAfterRewardsDrawer = await browser.evaluate(`document.activeElement?.dataset?.testid || null`);
    assert.equal(focusAfterRewardsDrawer, 'home-stat-coins', 'Closing Student Rewards opened from Home must restore focus to home-stat-coins');

    await browser.evaluate(`document.querySelector('[data-testid="home-stat-bank"]').click()`);
    await browser.waitForSelector('[data-testid="learning-bank-drawer"]');
    await browser.evaluate(`document.querySelector('[data-testid="close-learning-bank-btn"]').click()`);
    const focusAfterBankDrawer = await browser.evaluate(`document.activeElement?.dataset?.testid || null`);
    assert.equal(focusAfterBankDrawer, 'home-stat-bank', 'Closing Learning Bank opened from Home must restore focus to home-stat-bank');

    // Resume into Session 1, advance to Writing step (card 1), draw strokes, go Home, Resume -> strokes preserved!
    await browser.evaluate(`document.querySelector('[data-testid="home-resume-session-btn"]').click()`);
    await browser.waitForSelector('[data-testid="next-item-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="next-item-btn"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    const beforeHomeStrokes = await browser.evaluate(`(() => {
      const c0 = document.querySelector('[data-testid="kanji-canvas-0"]');
      const rect = c0.getBoundingClientRect();
      const mk = (type, pt) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: 'pen', pressure: 0.65, button: 0,
        clientX: rect.left + (pt.x / 100) * rect.width,
        clientY: rect.top + (pt.y / 100) * rect.height,
      });
      c0.dispatchEvent(mk('pointerdown', { x: 20, y: 20 }));
      c0.dispatchEvent(mk('pointermove', { x: 80, y: 80 }));
      c0.dispatchEvent(mk('pointerup', { x: 80, y: 80 }));
      const count = window.__KANJI_APP__.getPads()[0].getStrokeCount();
      document.querySelector('[data-testid="home-nav-btn"]').click();
      return count;
    })()`);
    assert.equal(beforeHomeStrokes, 1);
    await browser.waitForSelector('[data-testid="home-resume-session-btn"]');
    await browser.evaluate(`document.querySelector('[data-testid="home-resume-session-btn"]').click()`);
    await browser.waitForSelector('[data-testid="kanji-canvas-0"]');
    const afterResumeStrokes = await browser.evaluate(`window.__KANJI_APP__.getPads()[0].getStrokeCount()`);
    assert.equal(afterResumeStrokes, 1, 'FB-015: Writing canvas strokes must be preserved across Study -> Home -> Resume');

    // Also verify mobile Home nav button renders cleanly without horizontal overflow in Study view at 390px
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await sleep(80);
    const mobileStudyNav = await browser.evaluate(`(() => {
      const btn = document.querySelector('[data-testid="home-nav-btn-mobile"]');
      const r = btn?.getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        btnOk: Boolean(r && r.width >= 44 && r.height >= 44),
      };
    })()`);
    assert.equal(mobileStudyNav.overflowX, false, 'FB-015: mobile Study view with Home button must not overflow at 390px');
    assert.equal(mobileStudyNav.btnOk, true, 'FB-015: mobile Home nav button must be >= 44x44px');
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await sleep(50);

    // 4. Complete Sessions 1, 2, 3, and 4 -> verify refreshed sets & 4/4 daily limit state on BOTH Complete & Home screens!
    const seenVariants = [];
    const seenFirstItemPairs = [];
    for (let s = 1; s <= 4; s += 1) {
      const stepInfo = await browser.evaluate(`(() => {
        const app = window.__KANJI_APP__;
        const st = app.getState();
        const variant = st.sessionProgress.setVariant;
        const firstStep = st.sessionProgress.stepsOverview[0];
        if (st.card?.attempt?.status === 'pending') {
          app.dispatchCommand('give_up', {});
        }
        while (!app.getState().sessionProgress?.finished) {
          const cur = app.getState();
          if (cur.card?.attempt?.status === 'pending') {
            app.dispatchCommand('skip_item', {});
          } else {
            app.dispatchCommand('next_item', {});
          }
        }
        return {
          variant,
          firstPair: firstStep ? firstStep.mode + ':' + firstStep.itemId : '',
          completed: app.getState().dailySessions.sessionsCompletedToday,
          limitReached: app.getState().dailySessions.dailyLimitReached,
        };
      })()`);
      seenVariants.push(stepInfo.variant);
      seenFirstItemPairs.push(stepInfo.firstPair);
      assert.equal(stepInfo.completed, s);

      await browser.waitForSelector('[data-testid="session-complete-card"]');
      const completeAudit = await browser.evaluate(`({
        dailyText: document.querySelector('[data-testid="complete-daily-progress"]')?.textContent?.trim(),
        hasLimitBanner: Boolean(document.querySelector('[data-testid="daily-limit-complete-banner"]')),
        restartDisabled: Boolean(document.querySelector('[data-testid="restart-session-btn"]')?.disabled),
        hasFlipBtn: Boolean(document.querySelector('[data-testid="flip-and-replay-btn"]')),
        hasPrevRevBtn: Boolean(document.querySelector('[data-testid="start-previous-review-from-complete"]')),
        hasHomeBtn: Boolean(document.querySelector('[data-testid="complete-home-btn"]')),
      })`);
      assert.match(completeAudit.dailyText, new RegExp(`${s}\\s*/\\s*4`));
      assert.equal(completeAudit.hasHomeBtn, true);

      if (s < 4) {
        assert.equal(completeAudit.hasLimitBanner, false);
        assert.equal(completeAudit.restartDisabled, false);
        await browser.evaluate(`document.querySelector('[data-testid="restart-session-btn"]').click()`);
        await browser.waitForSelector('[data-testid="reading-card"], [data-testid="writing-canvas-pane"]');
        // EGM: Clicking flip-split-btn during Session 2 must switch to a genuinely different set (not wipe/reload same set)
        if (s === 1) {
          const flipCheck = await browser.evaluate(`(() => {
            const before = window.__KANJI_APP__.getState().sessionProgress.setVariant;
            document.querySelector('[data-testid="flip-split-btn"]').click();
            const after = window.__KANJI_APP__.getState().sessionProgress.setVariant;
            // Flip back to the unseen Session 2 set so loop completes distinct variants
            document.querySelector('[data-testid="flip-split-btn"]').click();
            const afterSecond = window.__KANJI_APP__.getState().sessionProgress.setVariant;
            return { before, after, afterSecond };
          })()`);
          assert.notEqual(flipCheck.after, flipCheck.before, 'FB-015 EGM: flip-split-btn in Session 2 must move to a different set');
          assert.notEqual(flipCheck.afterSecond, flipCheck.after, 'FB-015 EGM: flipping again must switch to another distinct set');
        }
      } else {
        assert.equal(stepInfo.limitReached, true);
        assert.equal(completeAudit.hasLimitBanner, true);
        assert.equal(completeAudit.restartDisabled, true);
        assert.equal(completeAudit.hasFlipBtn, false);
        assert.equal(completeAudit.hasPrevRevBtn, false);

        // EGM MAJOR 2: At 4/4 on Session Complete, header mode tabs, flip-split-btn, start-previous-review-btn, and Learning Bank launches must be disabled/hidden
        const capControls = await browser.evaluate(`(() => {
          const rBtn = document.querySelector('[data-testid="mode-btn-reading"]');
          const wBtn = document.querySelector('[data-testid="mode-btn-writing"]');
          const fBtn = document.querySelector('[data-testid="flip-split-btn"]');
          const pBtn = document.querySelector('[data-testid="start-previous-review-btn"]');
          const hBtn = document.querySelector('[data-testid="home-nav-btn"]');
          const gBtn = document.querySelector('[data-testid="parent-hub-grade-toggle"]');
          document.querySelector('[data-testid="learning-bank-toggle"]').click();
          const bankLaunchBtns = document.querySelectorAll(
            '[data-testid="practice-previous-review-drawer-btn"], [data-testid="practice-chained-bank-btn"], [data-testid="practice-reading-bank-btn"], [data-testid="practice-writing-bank-btn"]'
          ).length;
          const bankEntriesAllDisabled = [...document.querySelectorAll('[data-testid^="bank-entry-"]')].every(
            (el) => el.disabled
          );
          document.querySelector('[data-testid="close-learning-bank-btn"]').click();
          return {
            readingDisabled: Boolean(rBtn?.disabled),
            writingDisabled: Boolean(wBtn?.disabled),
            flipDisabled: Boolean(fBtn?.disabled),
            hasPrevRevHeaderBtn: Boolean(pBtn),
            homeEnabled: Boolean(hBtn && !hBtn.disabled),
            parentGradeEnabled: Boolean(gBtn && !gBtn.disabled),
            bankLaunchBtns,
            bankEntriesAllDisabled,
          };
        })()`);
        assert.equal(capControls.readingDisabled, true);
        assert.equal(capControls.writingDisabled, true);
        assert.equal(capControls.flipDisabled, true);
        assert.equal(capControls.hasPrevRevHeaderBtn, false);
        assert.equal(capControls.homeEnabled, true);
        assert.equal(capControls.parentGradeEnabled, true);
        assert.equal(capControls.bankLaunchBtns, 0);
        assert.equal(capControls.bankEntriesAllDisabled, true);
      }
    }

    assert.equal(new Set(seenVariants).size, 4, 'FB-015: Sessions 1..4 on the same day must use 4 distinct set variants');
    assert.notEqual(seenFirstItemPairs[0], seenFirstItemPairs[1], 'FB-015: Session 2 must refresh kanji away from Session 1');

    // Return Home at 4/4 -> verify disabled CTA, encouraging daily-complete banner, and domain refusal on 5th session!
    await browser.evaluate(`document.querySelector('[data-testid="complete-home-btn"]').click()`);
    await browser.waitForSelector('[data-testid="home-screen"]');
    const homeAtCap = await browser.evaluate(`(() => {
      const startBtn = document.querySelector('[data-testid="home-start-session-btn"]');
      const acceptedFifth = window.__KANJI_APP__.dispatchCommand('start_next_session', {});
      return {
        dailyCountText: document.querySelector('[data-testid="home-daily-count"]')?.textContent?.trim(),
        hasLimitBanner: Boolean(document.querySelector('[data-testid="daily-limit-complete-banner"]')),
        startDisabled: Boolean(startBtn?.disabled),
        allCompleted: [...document.querySelectorAll('[data-testid^="home-daily-slot-"]')].every(
          (el) => el.dataset.slotStatus === 'completed'
        ),
        acceptedFifth,
        inlineError: document.querySelector('[data-testid="inline-error-text"]')?.textContent?.trim() || '',
      };
    })()`);
    assert.equal(homeAtCap.dailyCountText, '4 / 4 かい');
    assert.equal(homeAtCap.hasLimitBanner, true);
    assert.equal(homeAtCap.startDisabled, true);
    assert.equal(homeAtCap.allCompleted, true);
    assert.equal(homeAtCap.acceptedFifth, false, 'FB-015: 5th session on same day must be rejected by command layer');
    assert.match(homeAtCap.inlineError, /4かい/);
    assert.match(homeAtCap.inlineError, /また あした/);

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('QA Round 6 Regressions: audio pauses auto-advance & respects mute, Parent Hub contrast/labels/focus/no-reanimate, landmarks & 360px layout', async (t) => {
  if (!fs.existsSync(CHROME_PATH)) {
    t.skip('Local Google Chrome binary not found');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-e2e-qa6-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchChromeCdp();

  const parseRgb = (str) => {
    const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const relLum = ([r, g, b]) => {
    const lin = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const contrastRatio = (fg, bg) => {
    const l1 = relLum(fg);
    const l2 = relLum(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  try {
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.send('Page.navigate', { url: `${baseUrl}/` });
    await browser.waitForSelector('[data-testid="home-screen"]');

    // 1. Companion Home speech does not show writing canvas instructions, even after petting timer expires
    await browser.evaluate(`document.querySelector('[data-testid="companion-btn-cat"]').click()`);
    await browser.waitForSelector('[data-testid="companion-buddy"]');
    const homeSpeech = await browser.evaluate(`document.querySelector('[data-testid="companion-speech-ja"]')?.textContent || ''`);
    assert.equal(homeSpeech.includes('ますの なか'), false);
    await browser.evaluate(`document.querySelector('[data-action="pet-companion"]')?.click()`);
    await sleep(2550);
    const homeSpeechAfterPet = await browser.evaluate(`document.querySelector('[data-testid="companion-speech-ja"]')?.textContent || ''`);
    assert.equal(homeSpeechAfterPet, homeSpeech, 'QA6-07: Petting companion on Home must restore Home speech after cheer');

    // 2. QA6-10: Clicking listen-sentence-btn on correct card pauses 2s auto-advance & respects mute state
    await browser.evaluate(`document.querySelector('[data-testid="home-start-session-btn"]').click()`);
    await browser.waitForSelector('[data-testid="reading-text-input"]');
    const audioPauseAudit = await browser.evaluate(`(() => {
      const expected = window.__KANJI_APP__.getState().card.readingExercise.expectedReading;
      window.__KANJI_APP__.dispatchCommand('submit_reading', { answer: expected });
      const statusBefore = document.querySelector('[data-testid="auto-advance-bar"]')?.dataset?.autoAdvanceStatus;
      const listenBtn = document.querySelector('[data-testid="listen-sentence-btn"]');
      const ariaPressedBefore = listenBtn?.getAttribute('aria-pressed');
      listenBtn?.click();
      const statusAfterListen = document.querySelector('[data-testid="auto-advance-bar"]')?.dataset?.autoAdvanceStatus;
      window.__KANJI_APP__.getAudioPlayer().stop();
      // Mute sound -> clicking listen-sentence-btn must not speak & must update title/aria-label in place
      window.__KANJI_APP__.getAudioPlayer().setSoundEnabled(false);
      const mutedTitle = listenBtn?.title || '';
      const mutedAriaLabel = listenBtn?.getAttribute('aria-label') || '';
      listenBtn?.click();
      const speakingWhenMuted = window.__KANJI_APP__.getAudioPlayer().isSpeaking();
      window.__KANJI_APP__.getAudioPlayer().setSoundEnabled(true);
      const unmutedTitle = listenBtn?.title || '';
      const unmutedAriaLabel = listenBtn?.getAttribute('aria-label') || '';
      return {
        statusBefore,
        ariaPressedBefore,
        statusAfterListen,
        speakingWhenMuted,
        mutedTitle,
        mutedAriaLabel,
        unmutedTitle,
        unmutedAriaLabel,
      };
    })()`);
    assert.equal(audioPauseAudit.statusBefore, 'running');
    assert.equal(audioPauseAudit.ariaPressedBefore, 'false');
    assert.equal(audioPauseAudit.statusAfterListen, 'paused', 'QA6-10: Listening on resolved correct card must pause auto-advance');
    assert.equal(audioPauseAudit.speakingWhenMuted, false, 'QA6-10: Listen button must respect muted sound toggle');
    assert.match(audioPauseAudit.mutedTitle, /オフ/, 'QA6-10: Listen button title must update in place on mute');
    assert.equal(audioPauseAudit.mutedAriaLabel, audioPauseAudit.mutedTitle);
    assert.match(audioPauseAudit.unmutedTitle, /ぶんを きく/, 'QA6-10: Listen button title must restore in place on unmute');
    assert.equal(audioPauseAudit.unmutedAriaLabel, audioPauseAudit.unmutedTitle);

    // 3. QA6-13: disjoint-split-badge hides in single-mode reading_only
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('set_mode', { mode: 'reading' })`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    assert.equal(
      await browser.evaluate(`Boolean(document.querySelector('[data-testid="disjoint-split-badge"]'))`),
      false,
      'QA6-13: disjoint-split-badge must hide in single-mode sessions'
    );

    // 4. QA6-15, QA6-16, QA6-17, QA6-18: Parent Hub contrast, custom reward aria-labels, preserved focus, no re-animate
    await browser.evaluate(`document.querySelector('[data-testid="rewards-hub-toggle"]').click()`);
    await browser.waitForSelector('[data-testid="rewards-hub-drawer"]');
    const initialEntering = await browser.evaluate(
      `document.querySelector('[data-testid="rewards-hub-drawer"]')?.classList.contains('is-entering')`
    );
    assert.equal(initialEntering, true, 'Drawer should animate on initial open');

    const gateQ = await browser.evaluate(`document.querySelector('[data-testid="parent-gate-question"]')?.textContent || ''`);
    const gm = gateQ.match(/(\d+)\s*×\s*(\d+)/);
    const gateAns = Number(gm[1]) * Number(gm[2]);
    await browser.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="parent-gate-input"]');
      inp.value = '${gateAns}';
      document.querySelector('[data-testid="parent-gate-unlock-btn"]').click();
    })()`);
    await browser.waitForSelector('[data-testid="parent-gate-unlocked"]');

    const hubRewardsAudit = await browser.evaluate(`(() => {
      const drawer = document.querySelector('[data-testid="rewards-hub-drawer"]');
      const titleInp = document.querySelector('[data-testid="new-reward-title-ja"]');
      const costInp = document.querySelector('[data-testid="new-reward-cost"]');
      return {
        stillEntering: drawer?.classList.contains('is-entering'),
        titleAriaLabel: titleInp?.getAttribute('aria-label') || '',
        costAriaLabel: costInp?.getAttribute('aria-label') || '',
      };
    })()`);
    assert.equal(hubRewardsAudit.stillEntering, false, 'QA6-18: In-drawer unlock must not re-trigger slide-in animation');
    assert.ok(hubRewardsAudit.titleAriaLabel.length > 0, 'QA6-16: Custom reward title input must have aria-label');
    assert.ok(hubRewardsAudit.costAriaLabel.length > 0, 'QA6-16: Custom reward cost input must have aria-label');

    // Calendar tab: check prev-month keeps focus & inactive day numbers pass >= 4.5:1 WCAG AA contrast
    await browser.evaluate(`document.querySelector('[data-testid="hub-tab-calendar"]').click()`);
    await browser.waitForSelector('[data-testid="streak-calendar-grid"]');
    await browser.evaluate(`document.querySelector('[data-testid="cal-prev-month-btn"]').click()`);
    const calAudit = await browser.evaluate(`(() => {
      const activeTestId = document.activeElement?.dataset?.testid || '';
      const drawer = document.querySelector('[data-testid="rewards-hub-drawer"]');
      const inactiveCell = document.querySelector('.cal-cell.status-before_start, .cal-cell.status-future');
      const numEl = inactiveCell?.querySelector('.cal-day-num');
      return {
        activeTestId,
        stillEntering: drawer?.classList.contains('is-entering'),
        cellBg: inactiveCell ? getComputedStyle(inactiveCell).backgroundColor : '',
        numColor: numEl ? getComputedStyle(numEl).color : '',
        cellOpacity: inactiveCell ? getComputedStyle(inactiveCell).opacity : '',
      };
    })()`);
    assert.equal(calAudit.activeTestId, 'cal-prev-month-btn', 'QA6-17: Calendar Prev Month must keep focus on cal-prev-month-btn');
    assert.equal(calAudit.stillEntering, false, 'QA6-18: Calendar Prev Month must not re-trigger drawer animation');
    assert.equal(calAudit.cellOpacity, '1', 'QA6-15: Inactive calendar cells must not use opacity fade');
    assert.ok(
      contrastRatio(parseRgb(calAudit.numColor), parseRgb(calAudit.cellBg)) >= 4.5,
      'QA6-15: Inactive calendar day numbers must pass >= 4.5:1 WCAG AA contrast'
    );
    await browser.evaluate(`document.querySelector('[data-testid="close-rewards-hub-btn"]').click()`);

    // 5. QA6-19: Session Complete has <main> landmark; 768x1024 keeps accessible <h1> & hides progress on Home; 360x740 has 0 overflow
    await browser.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      while (!app.getState().sessionProgress?.finished) {
        const exp = app.getState().card.readingExercise.expectedReading;
        app.dispatchCommand('submit_reading', { answer: exp });
        app.dispatchCommand('next_item', {});
      }
    })()`);
    await browser.waitForSelector('[data-testid="session-complete-card"]');
    assert.equal(await browser.evaluate(`document.querySelectorAll('main').length`), 1, 'QA6-19: Session Complete must render inside <main>');

    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 768,
      height: 1024,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('go_home', {})`);
    await browser.waitForSelector('[data-testid="home-screen"]');
    const ipadPortraitAudit = await browser.evaluate(`(() => {
      const h1 = document.querySelector('h1');
      const trigger = document.querySelector('[data-testid="mobile-grade-trigger"]');
      return {
        h1Display: h1 ? getComputedStyle(h1).display : 'none',
        hasProgressOnHome: Boolean(trigger?.querySelector('.mobile-grade-progress')),
      };
    })()`);
    assert.notEqual(ipadPortraitAudit.h1Display, 'none', 'QA6-19: <h1> must stay in accessibility tree at 768px');
    assert.equal(ipadPortraitAudit.hasProgressOnHome, false, 'QA6-19: Home screen mobile-grade-trigger must not show stale card progress');

    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 740,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.evaluate(`window.__KANJI_APP__.dispatchCommand('start_next_session', {})`);
    await browser.waitForSelector('[data-testid="reading-card"]');
    const mobile360Overflow = await browser.evaluate(
      `document.documentElement.scrollWidth > document.documentElement.clientWidth`
    );
    assert.equal(mobile360Overflow, false, 'QA6-19: 360px narrow mobile study screen must have 0px horizontal overflow');

    assert.deepEqual(browser.pageErrors, []);
    assert.deepEqual(browser.consoleErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
