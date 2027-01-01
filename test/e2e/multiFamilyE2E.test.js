import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../../src/server/createAppServer.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launchChromeCdp({ timezoneId = null } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-mf-chrome-'));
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
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: timezoneId ? { ...process.env, TZ: timezoneId } : process.env,
    }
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
  if (timezoneId) {
    await send('Emulation.setTimezoneOverride', { timezoneId });
  }

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'Eval exception');
    return res.result?.value;
  };

  const waitForSelector = async (sel, timeoutMs = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = await evaluate(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
      if (found) return true;
      await sleep(60);
    }
    throw new Error(`Timed out waiting for selector: ${sel}`);
  };

  const navigate = async (url) => {
    await send('Page.navigate', { url });
    await sleep(250);
  };

  const close = async () => {
    try {
      ws.close();
    } catch {}
    try {
      chrome.kill('SIGKILL');
    } catch {}
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };

  return { send, evaluate, waitForSelector, navigate, pageErrors, close };
}

test(
  'Multi-Family E2E: Landing QR generator, Parent lock/unlock, iPad QR pairing & scanner, and Kid sync',
  { skip: !fs.existsSync(CHROME_PATH) },
  async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-mf-e2e-'));
    const { server } = createAppServer({ dataDir: tmpDir });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cdp = await launchChromeCdp();

    t.after(async () => {
      await cdp.close();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // Create a second family via API so we can test scanning/inspecting another family in Parent Portal
    const secondRes = await fetch(`${baseUrl}/api/families`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const secondFamily = await secondRes.json();
    assert.match(secondFamily.familyName, /^[ぁ-んー]+・[ぁ-んー]+$/);
    const secondKidUrl = `${baseUrl}${secondFamily.kidPath}`;

    // 1. Open /landing, verify hero banner + 3 feature graphics + NO personal family-name input, generate URLs & QR codes
    await cdp.navigate(`${baseUrl}/landing`);
    await cdp.waitForSelector('[data-testid="landing-create-family-btn"]');

    const landingVisuals = await cdp.evaluate(`(() => {
      const bannerSvg = document.querySelector('[data-testid="lp-hero-banner"] .lp-banner-scene svg');
      const pillRect = bannerSvg?.querySelector('rect[rx="13"]');
      const pillText = Array.from(bannerSvg?.querySelectorAll('text') || []).find((t) =>
        (t.textContent || '').includes('毎日たのしく')
      );
      const rb = pillRect?.getBBox?.();
      const tb = pillText?.getBBox?.();
      return {
        hasHeroBanner: Boolean(bannerSvg),
        featureGraphicsCount: document.querySelectorAll('[data-testid^="lp-graphic-"] svg').length,
        hasFamilyNameInput: Boolean(document.querySelector('[data-testid="landing-family-name-input"]')),
        pillFitsText: Boolean(rb && tb && tb.x >= rb.x + 8 && tb.x + tb.width <= rb.x + rb.width - 8),
        pillWidth: rb?.width || 0,
        textWidth: tb?.width || 0,
      };
    })()`);
    assert.equal(landingVisuals.hasHeroBanner, true);
    assert.equal(landingVisuals.featureGraphicsCount, 3);
    assert.equal(landingVisuals.hasFamilyNameInput, false);
    assert.equal(
      landingVisuals.pillFitsText,
      true,
      `Banner ribbon text (${landingVisuals.textWidth}px) must fit comfortably inside pill (${landingVisuals.pillWidth}px)`
    );

    await cdp.evaluate(`document.querySelector('[data-testid="landing-create-family-btn"]').click()`);

    await cdp.waitForSelector('[data-testid="landing-family-kit"]');

    const created = await cdp.evaluate(`(() => ({
      familyId: document.querySelector('[data-testid="landing-family-id"]')?.textContent?.trim(),
      nicknameText: document.querySelector('[data-testid="landing-family-nickname"]')?.textContent?.trim(),
      kidUrl: document.querySelector('[data-testid="landing-kid-url"]')?.value,
      parentUrl: document.querySelector('[data-testid="landing-parent-url"]')?.value,
      hasKidQrSvg: Boolean(document.querySelector('[data-testid="landing-kid-qr"] svg path')),
      hasParentQrSvg: Boolean(document.querySelector('[data-testid="landing-parent-qr"] svg path')),
    }))()`);

    assert.ok(created.familyId && created.familyId.length === 16);
    assert.match(created.nicknameText, /「[ぁ-んー]+・[ぁ-んー]+」/);
    assert.equal(created.kidUrl, `${baseUrl}/f/${created.familyId}/kid`);
    assert.match(created.parentUrl, new RegExp(`^${baseUrl}/f/${created.familyId}/parent\\?k=`));
    assert.equal(created.hasKidQrSvg, true);
    assert.equal(created.hasParentQrSvg, true);

    // 2. Clear localStorage and visit /f/<id>/parent WITHOUT ?k= -> must show Parent Lock screen!
    await cdp.evaluate(`localStorage.clear()`);
    await cdp.navigate(`${baseUrl}/f/${created.familyId}/parent`);
    await cdp.waitForSelector('[data-testid="pp-parent-lock"]');

    // 3. Unlock by pasting parentUrl into lock screen input
    await cdp.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="pp-unlock-input"]');
      inp.value = ${JSON.stringify(created.parentUrl)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="pp-unlock-submit"]').click();
    })()`);
    await cdp.waitForSelector('[data-testid="pp-settings-panel"]');
    const unlockedCheck = await cdp.evaluate(`(() => {
      const brandRect = document.querySelector('.pp-brand')?.getBoundingClientRect();
      const famRect = document.querySelector('[data-testid="pp-family-identity"]')?.getBoundingClientRect();
      const nameEl = document.querySelector('[data-testid="pp-header-family-name"]');
      const codeEl = document.querySelector('[data-testid="pp-header-family-code"]');
      return {
        settingsSelected: document.querySelector('[data-testid="pp-tab-settings"]')?.getAttribute('aria-selected'),
        mokoSelected: document.querySelector('[data-testid="pp-companion-cat"]')?.getAttribute('aria-pressed'),
        familyOnRight: Boolean(brandRect && famRect && famRect.left >= brandRect.right - 2),
        familyNameText: nameEl?.textContent?.trim() || '',
        nameFontSize: parseFloat(nameEl ? getComputedStyle(nameEl).fontSize : '0'),
        codeFontSize: parseFloat(codeEl ? getComputedStyle(codeEl).fontSize : '0'),
      };
    })()`);
    assert.equal(unlockedCheck.settingsSelected, 'true', 'Parent Portal must open directly on Settings tab');
    assert.equal(unlockedCheck.mokoSelected, 'true', 'Default mascot in new family space must be Moko (cat)');
    assert.equal(unlockedCheck.familyOnRight, true, 'Family name & code must appear on the right side of header');
    assert.ok(unlockedCheck.familyNameText.length > 0 && unlockedCheck.nameFontSize >= 15, 'Family name must be prominent and readable');
    assert.ok(unlockedCheck.codeFontSize > 0 && unlockedCheck.codeFontSize < unlockedCheck.nameFontSize, 'Family code must be lower prominence than family name');
    await cdp.waitForSelector('[data-testid="pp-tab-devices"]');

    // Verify URL does NOT contain ?k= anymore
    const currentHref = await cdp.evaluate(`location.href`);
    assert.ok(!currentHref.includes('?k='));

    // 4. Open iPad連携・QR tab -> verify Kid QR SVG + Parent QR SVG + Scanner card
    await cdp.evaluate(`document.querySelector('[data-testid="pp-tab-devices"]').click()`);
    await cdp.waitForSelector('[data-testid="pp-kid-pairing-card"]');

    const pairingInfo = await cdp.evaluate(`(() => ({
      kidUrl: document.querySelector('[data-testid="pp-kid-url-input"]')?.value,
      hasKidQr: Boolean(document.querySelector('[data-testid="pp-kid-qr-svg"] svg path')),
      hasParentQr: Boolean(document.querySelector('[data-testid="pp-parent-qr-svg"] svg path')),
      hasScannerCard: Boolean(document.querySelector('[data-testid="pp-qr-scanner-card"]')),
    }))()`);
    assert.equal(pairingInfo.kidUrl, created.kidUrl);
    assert.equal(pairingInfo.hasKidQr, true);
    assert.equal(pairingInfo.hasParentQr, true);
    assert.equal(pairingInfo.hasScannerCard, true);

    // 5. Inspect/scan second family's Kid URL inside Parent Portal QR/URL scanner card
    await cdp.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="pp-scan-url-input"]');
      inp.value = ${JSON.stringify(secondKidUrl)};
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="pp-scan-url-submit"]').click();
    })()`);
    await cdp.waitForSelector('[data-testid="pp-scan-result"]');

    const scanResult = await cdp.evaluate(`(() => ({
      text: document.querySelector('[data-testid="pp-scan-result"]')?.textContent || '',
      hasQr: Boolean(document.querySelector('[data-testid="pp-scan-result"] svg path')),
    }))()`);
    assert.ok(scanResult.text.includes(secondFamily.familyName));
    assert.equal(scanResult.hasQr, true);

    // 6. Submit authenticated family feedback from Parent Portal modal
    await cdp.waitForSelector('[data-testid="pp-community-feedback-btn"]');
    await cdp.evaluate(`document.querySelector('[data-testid="pp-community-feedback-btn"]').click()`);
    await cdp.waitForSelector('[data-testid="cfb-modal"]');
    await cdp.evaluate(`(() => {
      document.querySelector('[data-testid="cfb-cat-feature"]').click();
      const ta = document.querySelector('[data-testid="cfb-message-input"]');
      ta.value = 'ごほうびの履歴を月別でも見たいです';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('[data-testid="cfb-submit-btn"]').click();
    })()`);
    await cdp.waitForSelector('[data-testid="cfb-success"]:not([hidden])');
    await sleep(200);

    // 7. Change Grade to 3 and Corgi mode in Parent Settings, then open Kid iPad URL with clean localStorage to prove server sync!
    await cdp.evaluate(`document.querySelector('[data-testid="pp-tab-settings"]').click()`);
    await cdp.waitForSelector('[data-testid="pp-grade-btn-3"]');
    await cdp.evaluate(`document.querySelector('[data-testid="pp-grade-btn-3"]').click()`);
    await sleep(180);
    await cdp.evaluate(`document.querySelector('[data-testid="pp-companion-corgi"]').click()`);
    await sleep(300);

    // Simulate separate iPad (fresh localStorage!) opening the Kid URL
    await cdp.evaluate(`localStorage.clear()`);
    await cdp.navigate(created.kidUrl);
    await cdp.waitForSelector('[data-testid="kanji-app-root"]');
    await sleep(450);

    const kidState = await cdp.evaluate(`(() => {
      const st = window.__KANJI_APP__?.getState?.();
      return {
        familyId: window.__KANJI_APP__?.getFamilyId?.(),
        grade: st?.preferences?.grade,
        companionMode: st?.preferences?.companionMode,
        hasParentSettings: Boolean(document.querySelector('[data-testid="pp-tab-settings"]')),
        hasCommunityFeedbackBtn: Boolean(document.querySelector('[data-testid="pp-community-feedback-btn"]')),
      };
    })()`);

    assert.equal(kidState.familyId, created.familyId);
    assert.equal(kidState.grade, 3);
    assert.equal(kidState.companionMode, 'corgi');
    assert.equal(kidState.hasParentSettings, false);
    assert.equal(kidState.hasCommunityFeedbackBtn, false, 'Kid screen must never show community feedback UI');

    // 7b. Live Parent Reward Redemption -> Child Rewards Screen animates coin deduction & parent-chosen item!
    const createdParentKey = new URL(created.parentUrl).searchParams.get('k');
    const famSyncRes = await fetch(`${baseUrl}/api/f/${created.familyId}/learner-sync`);
    const famSyncData = await famSyncRes.json();
    const seededState = {
      ...famSyncData.state,
      rewards: {
        ...famSyncData.state.rewards,
        coins: 120,
        lifetimeCoins: 120,
        spentCoins: 0,
      },
    };
    const seedPush = await fetch(`${baseUrl}/api/f/${created.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': createdParentKey },
      body: JSON.stringify({ state: seededState, baseRevision: famSyncData.revision }),
    });
    assert.equal(seedPush.status, 200);
    const seededData = await seedPush.json();

    // Open Kid Rewards drawer on child's screen (120 coins)
    await cdp.navigate(created.kidUrl);
    await cdp.waitForSelector('[data-testid="topbar-coin-count"]');
    await sleep(300);
    await cdp.evaluate(`document.querySelector('[data-action="open-student-rewards"]').click()`);
    await cdp.waitForSelector('[data-testid="student-rewards-drawer"]');
    const beforeCoins = await cdp.evaluate(`document.querySelector('[data-testid="student-wallet-coin-balance"]')?.textContent?.trim()`);
    assert.ok(beforeCoins && beforeCoins.includes('120'), `Expected 120 coins before redemption, got: ${beforeCoins}`);

    // Parent redeems first catalog item (cost <= 120) from separate Parent Portal device -> server sync
    const chosenReward = seededData.state.rewards.catalog[0];
    const redeemedState = {
      ...seededData.state,
      rewards: {
        ...seededData.state.rewards,
        coins: 120 - chosenReward.cost,
        spentCoins: chosenReward.cost,
        redemptions: [
          {
            id: 'red-live-e2e-1',
            rewardId: chosenReward.id,
            titleJa: chosenReward.titleJa,
            titleEn: chosenReward.titleEn,
            icon: chosenReward.icon,
            cost: chosenReward.cost,
            redeemedAt: new Date().toISOString(),
          },
          ...(seededData.state.rewards.redemptions || []),
        ],
      },
    };
    const redeemPush = await fetch(`${baseUrl}/api/f/${created.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': createdParentKey },
      body: JSON.stringify({ state: redeemedState, baseRevision: seededData.revision }),
    });
    assert.equal(redeemPush.status, 200);

    // Wait for Kid Rewards screen's live sync poll (2.5s) or focus pull to trigger coin-spend + item celebration!
    await cdp.waitForSelector('[data-testid="student-reward-celebration"]', 6000);
    const celebrationCheck = await cdp.evaluate(`(() => ({
      title: document.querySelector('[data-testid="reward-celebration-title"]')?.textContent || '',
      spendBadge: document.querySelector('[data-testid="reward-coin-spend-badge"]')?.textContent || '',
      highlightedCard: Boolean(document.querySelector('.student-reward-option.is-just-redeemed')),
      animActive: Boolean(window.__KANJI_APP__?.getRewardRedemptionAnimation?.()?.active),
    }))()`);
    assert.ok(celebrationCheck.title.includes(chosenReward.titleJa), `Celebration must show parent-chosen item (${celebrationCheck.title})`);
    assert.equal(celebrationCheck.spendBadge, `-${chosenReward.cost}`, 'Must display -cost coin spend badge');
    assert.equal(celebrationCheck.highlightedCard, true, 'Must highlight matching reward card with .is-just-redeemed');
    assert.equal(celebrationCheck.animActive, true);

    // 8. Owner opens /admin/feedback, unlocks with ADMIN_TRIAGE_KEY, adds implementation plan, and approves
    await cdp.navigate(`${baseUrl}/admin/feedback`);
    await cdp.waitForSelector('[data-testid="af-lock-screen"]');
    await cdp.evaluate(`(() => {
      const inp = document.querySelector('[data-testid="af-key-input"]');
      inp.value = 'local-dev-admin-key';
      document.querySelector('[data-testid="af-unlock-btn"]').click();
    })()`);
    await cdp.waitForSelector('[data-testid="af-list"] article');
    const triageResult = await cdp.evaluate(`(() => {
      const card = document.querySelector('[data-testid="af-list"] article');
      const id = card.dataset.itemId;
      const plan = card.querySelector('[data-field="implementationPlan"]');
      plan.value = '保護者ポータルの履歴に月別フィルターを追加';
      card.querySelector('[data-action="af-approve"]').click();
      return { id, msg: card.querySelector('[data-testid^="af-raw-msg-"]')?.textContent || '' };
    })()`);
    assert.ok(triageResult.msg.includes('ごほうびの履歴を月別でも見たいです'));
    await cdp.waitForSelector('[data-testid="af-toast"]');
    const toastText = await cdp.evaluate(`document.querySelector('[data-testid="af-toast"]')?.textContent || ''`);
    assert.ok(toastText.includes('受理'), `Expected approval toast, got: ${toastText}`);

    assert.deepEqual(cdp.pageErrors, []);
  }
);

test(
  'Daily Count Timezone E2E: Kid & Parent Portal preserve 1..4/4 daily session count across UTC server vs non-UTC browser',
  async (t) => {
    if (!fs.existsSync(CHROME_PATH)) {
      t.skip('Local Google Chrome binary not found');
      return;
    }

    // Pick a real IANA timezone guaranteed to have a DIFFERENT local calendar date from UTC right now
    const utcHour = new Date().getUTCHours();
    const browserTz =
      utcHour < 8 ? 'America/Los_Angeles' : utcHour < 11 ? 'Pacific/Pago_Pago' : 'Pacific/Kiritimati';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-tz-e2e-'));
    const serverScript = `
      import { createAppServer } from ${JSON.stringify(path.join(REPO_ROOT, 'src/server/createAppServer.js'))};
      const { server } = createAppServer({ dataDir: ${JSON.stringify(tmpDir)} });
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        process.stdout.write(JSON.stringify({ port: addr.port, utcDate: new Date().toISOString().slice(0, 10) }) + '\\n');
      });
    `;
    const serverProc = spawn(process.execPath, ['--input-type=module', '-e', serverScript], {
      env: { ...process.env, TZ: 'UTC' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const bootInfo = await new Promise((resolve, reject) => {
      let buf = '';
      let errBuf = '';
      const timeout = setTimeout(() => reject(new Error(`UTC E2E server boot timeout: ${errBuf}`)), 8000);
      serverProc.stdout.on('data', (chunk) => {
        buf += chunk.toString();
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          clearTimeout(timeout);
          resolve(JSON.parse(buf.slice(0, nl)));
        }
      });
      serverProc.stderr.on('data', (chunk) => {
        errBuf += chunk.toString();
      });
      serverProc.on('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`UTC E2E server exited early (${code}): ${errBuf}`));
      });
    });

    const baseUrl = `http://127.0.0.1:${bootInfo.port}`;
    const cdp = await launchChromeCdp({ timezoneId: browserTz });

    t.after(async () => {
      await cdp.close();
      serverProc.kill('SIGTERM');
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    // Verify browser local date truly differs from server UTC date
    const browserLocalDate = await cdp.evaluate(`(() => {
      const d = new Date();
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    })()`);
    assert.notEqual(
      browserLocalDate,
      bootInfo.utcDate,
      `Expected browser (${browserTz}=${browserLocalDate}) to differ from server UTC (${bootInfo.utcDate})`
    );

    const fam = await (
      await fetch(`${baseUrl}/api/families`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).json();
    assert.equal(fam.ok, true);

    // 1. Kid opens /f/:familyId/kid and completes Session 1
    await cdp.navigate(`${baseUrl}/f/${fam.familyId}/kid`);
    await cdp.waitForSelector('[data-testid="home-screen"]');
    const initialCount = await cdp.evaluate(
      `document.querySelector('[data-testid="home-daily-count"]')?.textContent?.trim()`
    );
    assert.equal(initialCount, '0 / 4 かい');

    await cdp.evaluate(`(() => {
      const app = window.__KANJI_APP__;
      app.dispatchCommand('start_next_session', {});
      app.dispatchCommand('give_up', {});
      app.dispatchCommand('next_item', {});
      while (!app.getState().sessionProgress?.finished) {
        app.dispatchCommand('skip_item', {});
      }
    })()`);
    await cdp.waitForSelector('[data-testid="session-complete-card"]');
    const completeProgress = await cdp.evaluate(
      `document.querySelector('[data-testid="complete-daily-progress"]')?.textContent?.trim()`
    );
    assert.match(completeProgress, /1\s*\/\s*4/);

    // Allow coalescing learnerSyncClient POST to finish hitting the TZ=UTC server
    await sleep(500);

    // 2. Verify server stored 1/4 for browserLocalDate (NOT wiped to 0/4 on UTC date!)
    const serverSync = await (await fetch(`${baseUrl}/api/f/${fam.familyId}/learner-sync`)).json();
    assert.equal(serverSync.hasData, true);
    assert.equal(serverSync.state.dailyProgress.dateKey, browserLocalDate);
    assert.equal(serverSync.state.dailyProgress.sessionsCompleted, 1);

    // 3. Parent opens Parent Portal -> MUST show 1 / 4 回 (and 今日 1/4回), NOT 0 / 4!
    await cdp.navigate(`${baseUrl}/f/${fam.familyId}/parent?k=${encodeURIComponent(fam.parentKey)}`);
    await cdp.waitForSelector('[data-testid="pp-tab-progress"]');
    const tabProgressText = await cdp.evaluate(
      `document.querySelector('[data-testid="pp-tab-progress"]')?.textContent?.trim()`
    );
    assert.match(tabProgressText, /今日\s*1\/4回/);

    await cdp.evaluate(`document.querySelector('[data-testid="pp-tab-progress"]').click()`);
    await cdp.waitForSelector('[data-testid="pp-progress-overview"]');
    const kpiText = await cdp.evaluate(
      `document.querySelector('[data-testid="pp-progress-overview"] .pp-kpi-val')?.textContent?.trim()`
    );
    assert.match(kpiText, /1\s*\/\s*4/);

    // 4. Kid reloads /f/:familyId/kid (even after clearing localStorage to simulate fresh device pull!) -> MUST STILL show 1 / 4 かい!
    await cdp.evaluate(`window.localStorage.removeItem('jyouyou_kanji_learner.state.v1:' + ${JSON.stringify(fam.familyId)}); window.localStorage.removeItem('jyouyou_kanji_learner.syncRevision.v1:' + ${JSON.stringify(fam.familyId)});`);
    await cdp.navigate(`${baseUrl}/f/${fam.familyId}/kid`);
    await cdp.waitForSelector('[data-testid="session-complete-card"], [data-testid="home-screen"]');
    await sleep(400);
    await cdp.evaluate(`window.__KANJI_APP__.dispatchCommand('go_home', {})`);
    await cdp.waitForSelector('[data-testid="home-daily-count"]');
    const reloadedKidCount = await cdp.evaluate(
      `document.querySelector('[data-testid="home-daily-count"]')?.textContent?.trim()`
    );
    assert.equal(reloadedKidCount, '1 / 4 かい');
    assert.deepEqual(cdp.pageErrors, []);
  }
);
