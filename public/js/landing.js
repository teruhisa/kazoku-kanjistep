/**
 * Single-responsibility client entrypoint: Multi-Family Landing Page (`/`, `/landing`).
 *
 * Allows any family to:
 *  1. Generate a private, isolated family space (1-click, no registration) with Kid iPad + Parent URLs & QR codes.
 *  2. Re-open their previously used family space stored in `localStorage`.
 *  3. Join an existing family space by scanning a QR code (camera `BarcodeDetector`) or pasting a URL / family code.
 */

import { buildFamilyUrls, isValidFamilyId, parseFamilyInput } from '../../src/domain/familySpace.js';
import { renderQrCodeSvg } from '../../src/domain/qrCode.js';
import { DEFAULT_APP_LOGO_STYLE } from '../../src/domain/uiPreferences.js';
import { renderAppIcon } from './appIcons.js';
import { renderAppLogoSvg } from './appLogo.js';
import { renderCompanionMiniIconSvg } from './companionMascot.js';
import { createQrScannerController } from './qrScanner.js';

const rootEl = document.getElementById('landing-root');
const LAST_FAMILY_STORAGE_KEY = 'jyouyou_kanji_learner.lastFamily.v1';

const scanner = createQrScannerController();

let createdFamily = null; // { familyId, familyName, parentKey, kidUrl, parentUrl, kidPath, parentPath }
let creating = false;
let familyNameDraft = '';
let joinInputDraft = '';
let scannerOpen = false;
let scannerStatus = '';
let scannerError = '';
let toastMessage = '';
let errorMessage = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderSafeQrCodeSvg(text, opts) {
  try {
    return renderQrCodeSvg(text, opts);
  } catch {
    return '<div style="padding:14px;font-size:12px;color:#991B1B;text-align:center;">URLが長すぎるためQRコードを生成できませんでした。下のURLをコピーしてご利用ください。</div>';
  }
}

function readLastFamily() {
  try {
    const raw = window.localStorage?.getItem(LAST_FAMILY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !isValidFamilyId(parsed.familyId)) return null;
    const parentKey =
      window.localStorage?.getItem(`jyouyou_kanji_learner.parentKey.v1:${parsed.familyId}`) || null;
    return {
      familyId: parsed.familyId,
      familyName: typeof parsed.familyName === 'string' ? parsed.familyName : '',
      parentKey,
    };
  } catch {
    return null;
  }
}

function saveLastFamily({ familyId, familyName = '', parentKey = null, role = 'parent' }) {
  try {
    window.localStorage?.setItem(
      LAST_FAMILY_STORAGE_KEY,
      JSON.stringify({
        familyId,
        familyName,
        role,
        updatedAt: new Date().toISOString(),
      })
    );
    if (parentKey) {
      window.localStorage?.setItem(`jyouyou_kanji_learner.parentKey.v1:${familyId}`, parentKey);
    }
  } catch {
    // ignore storage quota errors
  }
}

async function copyText(text, label) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toastMessage = `${label}をコピーしました！`;
    errorMessage = '';
    render();
  } catch {
    errorMessage = `${label}のコピーに失敗しました。URL欄を選択してコピーしてください。`;
    render();
  }
}

async function handleCreateFamily(e) {
  e.preventDefault();
  if (creating) return;
  creating = true;
  errorMessage = '';
  toastMessage = '';
  render();

  try {
    const res = await fetch('/api/families', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ familyName: familyNameDraft.trim() }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.familyId || !data.parentKey) {
      throw new Error(data?.error || '家族スペースの作成に失敗しました。');
    }
    const urls = buildFamilyUrls(window.location.origin, data.familyId, data.parentKey);
    createdFamily = {
      familyId: data.familyId,
      familyName: data.familyName || '',
      parentKey: data.parentKey,
      ...urls,
    };
    saveLastFamily({
      familyId: data.familyId,
      familyName: data.familyName || '',
      parentKey: data.parentKey,
      role: 'parent',
    });
    toastMessage = 'ご家族専用のURLとQRコードを作成しました！';
  } catch (err) {
    errorMessage = err?.message || '家族スペースを作成できませんでした。もう一度お試しください。';
  } finally {
    creating = false;
    render();
  }
}

async function navigateFromParsedInput(rawValue) {
  const parsed = parseFamilyInput(rawValue);
  if (!parsed.valid || !parsed.familyId) {
    errorMessage = '有効な家族URLまたは家族コードが見つかりませんでした。もう一度確認してください。';
    render();
    return;
  }

  try {
    const res = await fetch(`/api/f/${parsed.familyId}/info`, { cache: 'no-store' });
    if (!res.ok) {
      errorMessage = 'この家族スペースは見つかりませんでした。URLやコードをご確認ください。';
      render();
      return;
    }
    const info = await res.json().catch(() => null);
    saveLastFamily({
      familyId: parsed.familyId,
      familyName: info?.familyName || '',
      parentKey: null, // Never persist unverified ?k= before parentPortal verifies it
      role: parsed.role || 'kid',
    });
    if (parsed.role === 'parent') {
      const target = parsed.parentKey
        ? `/f/${parsed.familyId}/parent?k=${encodeURIComponent(parsed.parentKey)}`
        : `/f/${parsed.familyId}/parent`;
      window.location.assign(target);
      return;
    }
    window.location.assign(`/f/${parsed.familyId}/kid`);
  } catch {
    errorMessage = '接続に失敗しました。ネットワークをご確認のうえ再試行してください。';
    render();
  }
}

function renderReturningBanner() {
  const last = readLastFamily();
  if (!last) return '';
  if (createdFamily && createdFamily.familyId === last.familyId) return '';

  const parentHref = last.parentKey
    ? `/f/${last.familyId}/parent?k=${encodeURIComponent(last.parentKey)}`
    : `/f/${last.familyId}/parent`;

  return `
    <section class="lp-returning" data-testid="landing-returning-banner">
      <div>
        <strong style="font-size:14.5px;color:#065F46;">
          ${renderAppIcon('sparkle', { size: 18 })} おかえりなさい！${last.familyName ? `「${escapeHtml(last.familyName)}」` : '前回の家族スペース'}
        </strong>
        <div style="font-size:12px;color:#047857;margin-top:2px;">
          家族コード: <code>${escapeHtml(last.familyId)}</code>
        </div>
      </div>
      <div class="lp-returning-actions">
        <a class="btn btn-primary" href="/f/${escapeHtml(last.familyId)}/kid" style="text-decoration:none;">
          ${renderAppIcon('kid', { size: 18 })} こども学習画面へ
        </a>
        <a class="btn" href="${escapeHtml(parentHref)}" style="text-decoration:none;">
          ${renderAppIcon('settings', { size: 18 })} おとな専用ポータルへ
        </a>
      </div>
    </section>`;
}

function renderCreatedKit() {
  if (!createdFamily) return '';
  const kidQrSvg = renderSafeQrCodeSvg(createdFamily.kidUrl, {
    size: 204,
    label: 'こども用iPad学習画面のQRコード',
  });
  const parentQrSvg = renderSafeQrCodeSvg(createdFamily.parentUrl, {
    size: 204,
    label: 'おとな専用ポータルのQRコード',
  });

  return `
    <div data-testid="landing-family-kit" style="margin-top:18px;border-top:1px solid #E2E8F0;padding-top:16px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
        <div>
          <strong style="font-size:16px;color:#0F172A;">
            ${createdFamily.familyName ? `「${escapeHtml(createdFamily.familyName)}」の専用スペース` : 'ご家族専用スペースが完成しました'}
          </strong>
          <div style="font-size:12.5px;color:#475569;margin-top:2px;">
            家族コード: <code data-testid="landing-family-id" style="font-weight:800;color:#1E40AF;">${escapeHtml(createdFamily.familyId)}</code>
          </div>
        </div>
        <button type="button" class="mini-btn" data-action="copy-family-id">家族コードをコピー</button>
      </div>

      <div class="lp-kit-grid">
        <div class="lp-qr-card is-kid" data-testid="landing-kid-card">
          <div>
            <strong style="font-size:15.5px;color:#1E3A8A;display:flex;align-items:center;gap:6px;">
              ${renderAppIcon('kid', { size: 20 })} こども用（iPad・タブレット）
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              お子さまのiPadカメラでQRを読み取るだけでスタート。大人設定は一切表示されません。
            </p>
          </div>
          <div class="lp-qr-stage" data-testid="landing-kid-qr">${kidQrSvg}</div>
          <input class="lp-url-box" type="text" readonly value="${escapeHtml(createdFamily.kidUrl)}" aria-label="こども用URL" data-testid="landing-kid-url" />
          <div class="lp-qr-actions">
            <button type="button" class="btn" data-action="copy-kid-url">URLをコピー</button>
            <a class="btn btn-primary" href="${escapeHtml(createdFamily.kidPath)}" style="text-decoration:none;" data-testid="landing-open-kid">こども画面を開く →</a>
          </div>
        </div>

        <div class="lp-qr-card is-parent" data-testid="landing-parent-card">
          <div>
            <strong style="font-size:15.5px;color:#92400E;display:flex;align-items:center;gap:6px;">
              ${renderAppIcon('settings', { size: 20 })} おとな専用ポータル（保護者スマホ・PC）
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              カギ付き専用URLです。ブックマークしておくと、お子さまの進捗確認・学年変更・ごほうび交換がいつでもできます。
            </p>
          </div>
          <div class="lp-qr-stage" data-testid="landing-parent-qr">${parentQrSvg}</div>
          <input class="lp-url-box" type="text" readonly value="${escapeHtml(createdFamily.parentUrl)}" aria-label="おとな専用ポータルURL" data-testid="landing-parent-url" />
          <div class="lp-qr-actions">
            <button type="button" class="btn" data-action="copy-parent-url">URLをコピー</button>
            <a class="btn btn-primary" href="${escapeHtml(createdFamily.parentPath)}" style="text-decoration:none;" data-testid="landing-open-parent">おとなポータルを開く →</a>
          </div>
        </div>
      </div>
    </div>`;
}

function render() {
  if (!rootEl) return;

  rootEl.innerHTML = `
    <header class="lp-hero">
      <div class="lp-brand">
        ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 54 })}
        <div>
          <h1>小学生かんじ学習</h1>
          <p>小学1〜6年生（文科省1,026字）の読み・書き・復習を、お子さまのiPadと保護者のスマホで自動同期。</p>
        </div>
      </div>
      <div class="lp-mascots" aria-hidden="true">
        ${renderCompanionMiniIconSvg('cat')}
        ${renderCompanionMiniIconSvg('corgi')}
        <span>もこ・こむぎと一緒に学べる！</span>
      </div>
    </header>

    ${toastMessage ? `<div class="lp-toast" role="status" data-testid="landing-toast">${escapeHtml(toastMessage)}</div>` : ''}
    ${errorMessage ? `<div class="lp-error" role="alert" data-testid="landing-error">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

    ${renderReturningBanner()}

    <section class="lp-card" data-testid="landing-create-section">
      <h2>${renderAppIcon('sparkle', { size: 22 })} あたらしい家族スペースをつくる（無料・登録不要）</h2>
      <p class="lp-card-sub">
        ご家庭ごとに完全分離された学習スペースを発行します。アカウント登録やパスワード管理は不要で、発行されたQRコードをiPadで読み取るだけですぐ使えます。
      </p>
      <form class="lp-create-form" data-action="create-family-form" autocomplete="off">
        <input
          class="lp-input"
          type="text"
          name="familyName"
          maxlength="30"
          value="${escapeHtml(familyNameDraft)}"
          placeholder="ご家庭のなまえ（任意・例：さとう家、はるぐち家）"
          aria-label="ご家庭のなまえ（任意）"
          data-testid="landing-family-name-input"
        />
        <button
          type="submit"
          class="btn btn-primary lp-cta-btn"
          data-testid="landing-create-family-btn"
          ${creating ? 'disabled' : ''}>
          ${creating ? '作成中…' : '家族用URL・QRコードを生成する'}
        </button>
      </form>

      ${renderCreatedKit()}
    </section>

    <section class="lp-card" data-testid="landing-join-section">
      <h2>${renderAppIcon('sync', { size: 22 })} すでに家族スペースをお持ちの方</h2>
      <p class="lp-card-sub">
        ご家族から共有されたQRコードを読み取るか、URLまたは16文字の家族コードを貼り付けて開けます。
      </p>
      <form class="lp-create-form" data-action="join-family-form" autocomplete="off">
        <input
          class="lp-input"
          type="text"
          name="joinInput"
          value="${escapeHtml(joinInputDraft)}"
          placeholder="URL（https://.../f/...）または家族コードを貼り付け"
          aria-label="家族URLまたは家族コード"
          data-testid="landing-join-input"
        />
        <button type="submit" class="btn btn-primary lp-cta-btn" data-testid="landing-join-submit">開く</button>
        <button type="button" class="btn lp-cta-btn" data-action="toggle-scanner" data-testid="landing-scan-btn">
          ${scannerOpen ? 'カメラを閉じる' : `${renderAppIcon('camera', { size: 18 })} QRをスキャン`}
        </button>
      </form>

      ${
        scannerOpen
          ? `<div class="lp-scanner-box" data-testid="landing-scanner-box">
               <div style="font-size:13px;font-weight:700;color:#1E293B;" data-testid="landing-scanner-status">
                 ${escapeHtml(scannerError || scannerStatus || 'QRコードをカメラに向けてください')}
               </div>
               ${scannerError ? '' : '<video class="lp-scanner-video" data-testid="landing-scanner-video" playsinline muted></video>'}
             </div>`
          : ''
      }
    </section>

    <section class="lp-features" aria-label="アプリの特長">
      <div class="lp-feature-item">
        <strong>${renderAppIcon('grad-cap', { size: 18 })} 小1〜小6・全1,026字対応</strong>
        文科省の学年別配当表に準拠。未習漢字のふりがな・英語ヒント・下の学年の復習ミックスに対応しています。
      </div>
      <div class="lp-feature-item">
        <strong>${renderAppIcon('pencil', { size: 18 })} iPad手書き＆読み上げ</strong>
        Apple Pencil対応の4×4ます目書き取りと、書き順アニメーション・読み上げ音声で楽しく定着できます。
      </div>
      <div class="lp-feature-item">
        <strong>${renderAppIcon('chart', { size: 18 })} 親子の端末をクラウド同期</strong>
        ご家庭ごとに独立したクラウド空間へ自動保存。保護者のスマホから習得状況やごほうびをいつでも管理できます。
      </div>
    </section>
  `;

  wireEvents();
  if (scannerOpen && !scannerError) {
    const videoEl = rootEl.querySelector('[data-testid="landing-scanner-video"]');
    if (videoEl) {
      if (scanner.isBusy()) {
        scanner.attachVideo(videoEl);
      } else {
        void scanner.start({
          videoEl,
          onStatus: (msg) => {
            scannerStatus = msg;
            const stEl = rootEl.querySelector('[data-testid="landing-scanner-status"]');
            if (stEl) stEl.textContent = msg;
          },
          onError: (msg) => {
            scannerError = msg;
            render();
          },
          onDetected: (rawValue) => {
            scannerOpen = false;
            joinInputDraft = rawValue;
            void navigateFromParsedInput(rawValue);
          },
        });
      }
    }
  }
}

function wireEvents() {
  rootEl.querySelector('[data-testid="landing-family-name-input"]')?.addEventListener('input', (e) => {
    familyNameDraft = e.currentTarget.value;
  });

  rootEl.querySelector('[data-action="create-family-form"]')?.addEventListener('submit', (e) => {
    void handleCreateFamily(e);
  });

  rootEl.querySelector('[data-testid="landing-join-input"]')?.addEventListener('input', (e) => {
    joinInputDraft = e.currentTarget.value;
  });

  rootEl.querySelector('[data-action="join-family-form"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    errorMessage = '';
    toastMessage = '';
    void navigateFromParsedInput(joinInputDraft);
  });

  rootEl.querySelector('[data-action="toggle-scanner"]')?.addEventListener('click', () => {
    if (scannerOpen) {
      scanner.stop();
      scannerOpen = false;
      scannerError = '';
      scannerStatus = '';
    } else {
      scannerOpen = true;
      scannerError = '';
      scannerStatus = 'カメラを準備中…';
    }
    render();
  });

  rootEl.querySelector('[data-action="copy-family-id"]')?.addEventListener('click', () => {
    if (createdFamily) void copyText(createdFamily.familyId, '家族コード');
  });

  rootEl.querySelector('[data-action="copy-kid-url"]')?.addEventListener('click', () => {
    if (createdFamily) void copyText(createdFamily.kidUrl, 'こども用URL');
  });

  rootEl.querySelector('[data-action="copy-parent-url"]')?.addEventListener('click', () => {
    if (createdFamily) void copyText(createdFamily.parentUrl, 'おとな専用ポータルURL');
  });
}

window.addEventListener('pagehide', () => scanner.stop());
render();
