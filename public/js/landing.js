/**
 * Single-responsibility client entrypoint: Multi-Family Landing Page (`/`, `/landing`).
 *
 * Allows any family to:
 *  1. Generate a private, isolated family space (1-click, no registration) with Kid iPad + Parent URLs & QR codes.
 *  2. Re-open their previously used family space stored in `localStorage`.
 *  3. Join an existing family space by scanning a QR code (camera `BarcodeDetector`) or pasting a URL / family code.
 *  4. Switch display language between Japanese (`日本語`) and English (`EN`) for English-speaking parents.
 */

import { buildFamilyUrls, isValidFamilyId, parseFamilyInput } from '../../src/domain/familySpace.js';
import {
  buildPreviewReviewUrl,
  parseReviewTargetFromSearch,
} from '../../src/domain/communityFeedback.js';
import { formatVersionFooterText } from '../../src/data/buildVersion.js';
import { renderQrCodeSvg } from '../../src/domain/qrCode.js';
import { DEFAULT_APP_LOGO_STYLE } from '../../src/domain/uiPreferences.js';
import { renderAppIcon } from './appIcons.js';
import { renderAppLogoSvg } from './appLogo.js';
import { renderCoinIconSvg } from './coinIcon.js';
import {
  renderChubbyCatSvg,
  renderRedWhiteCorgiSvg,
} from './companionMascot.js';
import {
  detectInitialUiLang,
  renderLanguageSwitcher,
  saveUiLang,
  subscribeUiLangCrossTab,
} from './i18n.js';
import { createQrScannerController } from './qrScanner.js';
import { createTelemetryClient, detectDeviceClass } from './telemetryClient.js';

const rootEl = document.getElementById('landing-root');
const LAST_FAMILY_STORAGE_KEY = 'jyouyou_kanji_learner.lastFamily.v1';

const scanner = createQrScannerController();
const REVIEW_TARGET = parseReviewTargetFromSearch(window.location?.search || '');

let uiLang = detectInitialUiLang({ search: window.location?.search || '' });

function isLandingAnalyticsEnabled() {
  try {
    const rawLast = window.localStorage?.getItem(LAST_FAMILY_STORAGE_KEY);
    const last = rawLast ? JSON.parse(rawLast) : null;
    if (last?.familyId && isValidFamilyId(last.familyId)) {
      const rawPrefs = window.localStorage?.getItem(`jyouyou_kanji_learner.uiPrefs.v1:${last.familyId}`);
      if (rawPrefs) {
        const parsedPrefs = JSON.parse(rawPrefs);
        if (parsedPrefs?.analyticsEnabled === false) return false;
      }
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

const telemetry = createTelemetryClient({
  enabled: isLandingAnalyticsEnabled(),
});
let createdFamily = null; // { familyId, familyName, parentKey, kidUrl, parentUrl, kidPath, parentPath }
let creating = false;
let joinInputDraft = '';
let scannerOpen = false;
let scannerStatus = '';
let scannerError = '';
let toastMessage = '';
let errorMessage = '';

const isEn = () => uiLang === 'en';

function applyDocumentTitle() {
  if (typeof document === 'undefined') return;
  document.title = isEn()
    ? 'Kazoku × KanjiStep — Free iPad Handwriting & Reading Kanji App for Families'
    : 'かぞく×かんじステップ｜小・中・高の常用漢字をiPad手書き＆読み上げで学ぶ無料アプリ';
}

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
    return `<div style="padding:14px;font-size:12px;color:#991B1B;text-align:center;">${
      isEn()
        ? 'The URL is too long for a QR code. Please copy the URL below instead.'
        : 'URLが長すぎるためQRコードを生成できませんでした。下のURLをコピーしてご利用ください。'
    }</div>`;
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
    toastMessage = isEn() ? `Copied ${label}!` : `${label}をコピーしました！`;
    errorMessage = '';
    render();
  } catch {
    errorMessage = isEn()
      ? `Failed to copy ${label}. Please select and copy the URL box manually.`
      : `${label}のコピーに失敗しました。URL欄を選択してコピーしてください。`;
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
      body: JSON.stringify({ uiLang }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.familyId || !data.parentKey) {
      throw new Error(
        data?.error || (isEn() ? 'Failed to create a family space.' : '家族スペースの作成に失敗しました。')
      );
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
    toastMessage = isEn()
      ? 'Your private family URLs and QR codes are ready!'
      : 'ご家族専用のURLとQRコードを作成しました！';
  } catch (err) {
    errorMessage =
      err?.message ||
      (isEn()
        ? 'Could not create a family space. Please try again.'
        : '家族スペースを作成できませんでした。もう一度お試しください。');
  } finally {
    creating = false;
    render();
  }
}

async function navigateFromParsedInput(rawValue) {
  const parsed = parseFamilyInput(rawValue);
  if (!parsed.valid || !parsed.familyId) {
    errorMessage = isEn()
      ? 'No valid family URL or 16-character family code was found. Please check and try again.'
      : '有効な家族URLまたは家族コードが見つかりませんでした。もう一度確認してください。';
    render();
    return;
  }

  try {
    const res = await fetch(`/api/f/${parsed.familyId}/info`, { cache: 'no-store' });
    if (!res.ok) {
      errorMessage = isEn()
        ? 'That family space was not found. Please check the URL or family code.'
        : 'この家族スペースは見つかりませんでした。URLやコードをご確認ください。';
      render();
      return;
    }
    const info = await res.json().catch(() => null);
    const targetRole = REVIEW_TARGET.review || parsed.role || 'kid';
    saveLastFamily({
      familyId: parsed.familyId,
      familyName: info?.familyName || '',
      parentKey: null, // Never persist unverified ?k= before parentPortal verifies it
      role: targetRole,
    });
    if (targetRole === 'parent') {
      const destUrl = REVIEW_TARGET.review
        ? buildPreviewReviewUrl(window.location.origin, REVIEW_TARGET, { familyId: parsed.familyId })
        : `${window.location.origin}/f/${parsed.familyId}/parent`;
      if (parsed.parentKey) {
        // Hand off candidate key via ephemeral sessionStorage instead of HTTP GET ?k= URL / history
        try {
          window.sessionStorage?.setItem(
            `jyouyou_kanji_learner.pendingParentKey.v1:${parsed.familyId}`,
            parsed.parentKey
          );
        } catch {
          const fallback = new URL(destUrl);
          fallback.searchParams.set('k', parsed.parentKey);
          window.location.assign(fallback.toString());
          return;
        }
      }
      window.location.assign(destUrl);
      return;
    }
    const kidDest = REVIEW_TARGET.review
      ? buildPreviewReviewUrl(window.location.origin, REVIEW_TARGET, { familyId: parsed.familyId })
      : `/f/${parsed.familyId}/kid`;
    window.location.assign(kidDest);
  } catch {
    errorMessage = isEn()
      ? 'Connection failed. Please check your internet connection and retry.'
      : '接続に失敗しました。ネットワークをご確認のうえ再試行してください。';
    render();
  }
}

function describeReviewTarget(target, en) {
  if (!target?.review) return '';
  const pageLabel =
    target.review === 'parent'
      ? en
        ? 'Parent Portal'
        : '保護者専用ポータル'
      : en
        ? "Kid's Study App"
        : 'こども学習画面';
  const tabLabels = {
    settings: en ? 'Settings' : '学年・設定',
    progress: en ? 'Progress' : '学習進捗',
    kanji: en ? 'Kanji List' : '必須漢字一覧',
    rewards: en ? 'Rewards' : 'ごほうび',
    calendar: en ? 'Calendar' : 'カレンダー',
    devices: en ? 'Devices' : '端末連携',
  };
  const parts = [pageLabel];
  if (target.tab && tabLabels[target.tab]) parts.push(tabLabels[target.tab]);
  if (target.grade) parts.push(en ? `Grade ${target.grade}` : `小${target.grade}`);
  if (target.kanji) parts.push(`「${target.kanji}」`);
  return parts.join(' → ');
}

function renderReviewTargetBanner() {
  if (!REVIEW_TARGET.review) return '';
  const en = isEn();
  const targetLabel = describeReviewTarget(REVIEW_TARGET, en);
  const last = readLastFamily();
  const jumpHref = last
    ? buildPreviewReviewUrl(window.location.origin, REVIEW_TARGET, { familyId: last.familyId })
    : '';
  const createdHref = createdFamily
    ? buildPreviewReviewUrl(window.location.origin, REVIEW_TARGET, { familyId: createdFamily.familyId })
    : '';

  return `
    <section class="lp-returning" style="background:#EFF6FF;border-color:#93C5FD;" data-testid="landing-review-banner">
      <div style="flex:1;min-width:240px;">
        <strong style="font-size:14.5px;color:#1E3A8A;">
          ${renderAppIcon('sparkle', { size: 18 })} ${
            en ? `PR Review Shortcut: ${escapeHtml(targetLabel)}` : `PRプレビュー確認先：${escapeHtml(targetLabel)}`
          }
        </strong>
        <div style="font-size:12.5px;color:#1E40AF;margin-top:3px;">
          ${
            en
              ? 'Paste your existing production Family URL or 16-char code below to auto-clone a safe read-only snapshot (never writes to prod) and jump straight to this page.'
              : '下の欄に本番の家族URLまたは16文字の家族コードを貼り付けると、本番データの安全なコピーを自動複製し、この画面へ直接移動します（本番データは変更されません）。'
          }
        </div>
      </div>
      <div class="lp-returning-actions">
        ${
          createdHref
            ? `<a class="btn btn-primary" href="${escapeHtml(createdHref)}" style="text-decoration:none;" data-testid="landing-review-jump-created">${
                en ? 'Open Review Page →' : '確認画面を直接開く →'
              }</a>`
            : jumpHref
              ? `<a class="btn btn-primary" href="${escapeHtml(jumpHref)}" style="text-decoration:none;" data-testid="landing-review-jump-last">${
                  en ? 'Jump to Review Page →' : 'この確認画面へ直接移動 →'
                }</a>`
              : ''
        }
      </div>
    </section>`;
}

function renderReturningBanner() {
  const last = readLastFamily();
  if (!last) return '';
  if (createdFamily && createdFamily.familyId === last.familyId) return '';

  // Never embed secret ?k= in returning-banner href; parentPortal loads & verifies cached key from localStorage.
  const parentHref = `/f/${last.familyId}/parent`;
  const en = isEn();

  return `
    <section class="lp-returning" data-testid="landing-returning-banner">
      <div>
        <strong style="font-size:14.5px;color:#065F46;">
          ${renderAppIcon('sparkle', { size: 18 })} ${
            en
              ? `Welcome back! ${last.familyName ? `“${escapeHtml(last.familyName)}”` : 'Your previous family space'}`
              : `おかえりなさい！${last.familyName ? `「${escapeHtml(last.familyName)}」` : '前回の家族スペース'}`
          }
        </strong>
        <div style="font-size:12px;color:#047857;margin-top:2px;">
          ${en ? 'Family Code' : '家族コード'}: <code>${escapeHtml(last.familyId)}</code>
        </div>
      </div>
      <div class="lp-returning-actions">
        <a class="btn btn-primary" href="/f/${escapeHtml(last.familyId)}/kid" style="text-decoration:none;">
          ${renderAppIcon('kid', { size: 18 })} ${en ? "Open Kid's Study App" : 'こども学習画面へ'}
        </a>
        <a class="btn" href="${escapeHtml(parentHref)}" style="text-decoration:none;">
          ${renderAppIcon('settings', { size: 18 })} ${en ? 'Open Parent Portal' : '保護者専用ポータルへ'}
        </a>
      </div>
    </section>`;
}

function renderCreatedKit() {
  if (!createdFamily) return '';
  const en = isEn();
  const kidQrSvg = renderSafeQrCodeSvg(createdFamily.kidUrl, {
    size: 204,
    label: en ? "Kid's iPad study screen QR code" : 'こども用iPad学習画面のQRコード',
  });
  const parentQrSvg = renderSafeQrCodeSvg(createdFamily.parentUrl, {
    size: 204,
    label: en ? 'Parent Portal QR code' : '保護者専用ポータルのQRコード',
  });

  return `
    <div data-testid="landing-family-kit" style="margin-top:18px;border-top:1px solid #E2E8F0;padding-top:16px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
        <div>
          <strong style="font-size:16px;color:#0F172A;" data-testid="landing-family-nickname">
            ${
              en
                ? createdFamily.familyName
                  ? `Private Space: “${escapeHtml(createdFamily.familyName)}”`
                  : 'Your Private Family Space Is Ready'
                : createdFamily.familyName
                  ? `「${escapeHtml(createdFamily.familyName)}」の専用スペース`
                  : 'ご家族専用スペースが完成しました'
            }
          </strong>
          <div style="font-size:12.5px;color:#475569;margin-top:2px;">
            ${en ? 'Family Code' : '家族コード'}: <code data-testid="landing-family-id" style="font-weight:800;color:#1E40AF;">${escapeHtml(createdFamily.familyId)}</code>${
              en
                ? ' (a cute Hiragana nickname was auto-generated to protect your privacy)'
                : '（プライバシー保護のため自動でひらがな名を発行しました）'
            }
          </div>
        </div>
        <button type="button" class="mini-btn" data-action="copy-family-id">${en ? 'Copy Family Code' : '家族コードをコピー'}</button>
      </div>

      <div class="lp-kit-grid">
        <div class="lp-qr-card is-kid" data-testid="landing-kid-card">
          <div>
            <strong style="font-size:15.5px;color:#1E3A8A;display:flex;align-items:center;gap:6px;">
              ${renderAppIcon('kid', { size: 20 })} ${en ? "For Kids (iPad / Tablet)" : 'こども用（iPad・タブレット）'}
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              ${
                en
                  ? "Scan this QR code with your child's iPad camera to start studying right away. Parent settings are never shown on the child's screen."
                  : 'お子さまのiPadカメラでQRを読み取るだけでスタート。保護者の設定は一切表示されません。'
              }
            </p>
          </div>
          <div class="lp-qr-stage" data-testid="landing-kid-qr">${kidQrSvg}</div>
          <input class="lp-url-box" type="text" readonly value="${escapeHtml(createdFamily.kidUrl)}" aria-label="${en ? 'Kid URL' : 'こども用URL'}" data-testid="landing-kid-url" />
          <div class="lp-qr-actions">
            <button type="button" class="btn" data-action="copy-kid-url">${en ? 'Copy URL' : 'URLをコピー'}</button>
            <a class="btn btn-primary" href="${escapeHtml(createdFamily.kidPath)}" style="text-decoration:none;" data-testid="landing-open-kid">${en ? "Open Kid's App →" : 'こども画面を開く →'}</a>
          </div>
        </div>

        <div class="lp-qr-card is-parent" data-testid="landing-parent-card">
          <div>
            <strong style="font-size:15.5px;color:#92400E;display:flex;align-items:center;gap:6px;">
              ${renderAppIcon('settings', { size: 20 })} ${en ? 'Parent Portal (Phone / Computer)' : '保護者専用ポータル（スマホ・PC）'}
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              ${
                en
                  ? 'Private key-protected URL. Bookmark it to track progress, check On/Kun kanji mastery with English meanings, change grades, and redeem rewards anytime.'
                  : 'カギ付き専用URLです。ブックマークしておくと、お子さまの進捗確認・学年変更・ごほうび交換がいつでもできます。'
              }
            </p>
          </div>
          <div class="lp-qr-stage" data-testid="landing-parent-qr">${parentQrSvg}</div>
          <input class="lp-url-box" type="text" readonly value="${escapeHtml(createdFamily.parentUrl)}" aria-label="${en ? 'Parent Portal URL' : '保護者専用ポータルURL'}" data-testid="landing-parent-url" />
          <div class="lp-qr-actions">
            <button type="button" class="btn" data-action="copy-parent-url">${en ? 'Copy URL' : 'URLをコピー'}</button>
            <a class="btn btn-primary" href="/f/${escapeHtml(createdFamily.familyId)}/parent" style="text-decoration:none;" data-testid="landing-open-parent">${en ? 'Open Parent Portal →' : '保護者専用ポータルを開く →'}</a>
          </div>
        </div>
      </div>
    </div>`;
}

function renderFeatureGraphic(kind) {
  const en = isEn();
  if (kind === 'curriculum') {
    return `
      <div class="lp-feature-graphic" data-testid="lp-graphic-curriculum" aria-hidden="true">
        <svg viewBox="0 0 260 116" xmlns="http://www.w3.org/2000/svg" role="presentation">
          <rect x="0" y="0" width="260" height="116" rx="10" fill="#EFF6FF"/>
          <rect x="14" y="76" width="32" height="24" rx="7" fill="#3B82F6"/>
          <text x="30" y="92" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">${en ? 'G1' : '小1'}</text>
          <rect x="52" y="66" width="32" height="34" rx="7" fill="#0EA5E9"/>
          <text x="68" y="87" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">${en ? 'G2' : '小2'}</text>
          <rect x="90" y="56" width="32" height="44" rx="7" fill="#10B981"/>
          <text x="106" y="82" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">${en ? 'G3' : '小3'}</text>
          <rect x="128" y="44" width="32" height="56" rx="7" fill="#F59E0B"/>
          <text x="144" y="76" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">${en ? 'G4' : '小4'}</text>
          <rect x="166" y="32" width="32" height="68" rx="7" fill="#EC4899"/>
          <text x="182" y="70" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">${en ? 'G5' : '小5'}</text>
          <rect x="204" y="20" width="40" height="80" rx="8" fill="#4F46E5"/>
          <text x="224" y="58" text-anchor="middle" font-size="11.5" font-weight="800" fill="#FFFFFF">${en ? 'G6' : '小6'}</text>
          <text x="224" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#DBEAFE">${en ? '1,026' : '1,026字'}</text>
          <rect x="14" y="12" width="110" height="40" rx="10" fill="#FFFFFF" stroke="#BFDBFE" stroke-width="1.5"/>
          <text x="37" y="24" text-anchor="middle" font-size="8.5" font-weight="700" fill="#2563EB">かん</text>
          <text x="37" y="44" text-anchor="middle" font-size="21" font-weight="900" fill="#0F172A">漢</text>
          <rect x="58" y="21" width="58" height="20" rx="10" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.2"/>
          <text x="87" y="34" text-anchor="middle" font-size="8.5" font-weight="800" fill="#92400E">${en ? 'EN Hint' : 'ENヒント'}</text>
        </svg>
      </div>`;
  }

  if (kind === 'handwriting') {
    return `
      <div class="lp-feature-graphic" data-testid="lp-graphic-handwriting" aria-hidden="true">
        <svg viewBox="0 0 260 116" xmlns="http://www.w3.org/2000/svg" role="presentation">
          <rect x="0" y="0" width="260" height="116" rx="10" fill="#F0FDF4"/>
          <rect x="22" y="12" width="142" height="92" rx="12" fill="#1E293B"/>
          <rect x="30" y="18" width="126" height="80" rx="7" fill="#FFFFFF"/>
          <circle cx="26" cy="58" r="2" fill="#64748B"/>
          <rect x="54" y="24" width="68" height="68" rx="6" fill="#FFFDF7" stroke="#16A34A" stroke-width="1.6"/>
          <line x1="88" y1="24" x2="88" y2="92" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
          <line x1="54" y1="58" x2="122" y2="58" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
          <line x1="71" y1="24" x2="71" y2="92" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <line x1="105" y1="24" x2="105" y2="92" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <line x1="54" y1="41" x2="122" y2="41" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <line x1="54" y1="75" x2="122" y2="75" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <path d="M88 33 V78 M68 50 V78 H108 V48" fill="none" stroke="#0F172A" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="88" cy="31" r="6" fill="#EF4444"/>
          <text x="88" y="34" text-anchor="middle" font-size="8" font-weight="800" fill="#FFFFFF">1</text>
          <g transform="translate(116 54) rotate(-38)">
            <rect x="0" y="-5" width="54" height="10" rx="4" fill="#FFFFFF" stroke="#94A3B8" stroke-width="1.4"/>
            <rect x="44" y="-5" width="10" height="10" rx="3" fill="#CBD5E1"/>
            <polygon points="0,-5 -11,0 0,5" fill="#E2E8F0" stroke="#94A3B8" stroke-width="1"/>
            <polygon points="-7,-1.8 -11,0 -7,1.8" fill="#1E293B"/>
          </g>
          <circle cx="204" cy="40" r="16" fill="#0284C7"/>
          <path d="M196 36h4l5-4v16l-5-4h-4z" fill="#FFFFFF"/>
          <path d="M224 31a12 12 0 0 1 0 18" fill="none" stroke="#0284C7" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M231 25a19 19 0 0 1 0 30" fill="none" stroke="#38BDF8" stroke-width="2.4" stroke-linecap="round"/>
          <rect x="180" y="68" width="66" height="24" rx="12" fill="#FFFFFF" stroke="#BAE6FD" stroke-width="1.4"/>
          <text x="213" y="83" text-anchor="middle" font-size="10" font-weight="800" fill="#0369A1">${en ? 'Audio' : 'よみあげ'}</text>
        </svg>
      </div>`;
  }

  return `
    <div class="lp-feature-graphic" data-testid="lp-graphic-cloud-sync" aria-hidden="true">
      <svg viewBox="0 0 260 116" xmlns="http://www.w3.org/2000/svg" role="presentation">
        <rect x="0" y="0" width="260" height="116" rx="10" fill="#FFFBEB"/>
        <rect x="12" y="34" width="70" height="58" rx="9" fill="#1E293B"/>
        <rect x="18" y="39" width="58" height="48" rx="5" fill="#EFF6FF"/>
        <circle cx="47" cy="59" r="12" fill="#FDE68A" stroke="#F59E0B" stroke-width="2"/>
        <path d="M42 59l3.5 3.5L53 55" fill="none" stroke="#B45309" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="47" y="82" text-anchor="middle" font-size="8" font-weight="800" fill="#1E40AF">${en ? 'Kid iPad' : 'こどもiPad'}</text>
        <path d="M104 42a12 12 0 0 1 11-12 16 16 0 0 1 30 2 11 11 0 0 1 2 22h-40a11 11 0 0 1-3-12z" fill="#38BDF8" stroke="#0284C7" stroke-width="1.5"/>
        <path d="M120 39a8 8 0 0 1 14-3m4 6a8 8 0 0 1-14 3" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M84 48 Q94 34 103 36" fill="none" stroke="#0284C7" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round"/>
        <path d="M156 36 Q168 34 178 46" fill="none" stroke="#0284C7" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round"/>
        <rect x="94" y="72" width="72" height="24" rx="12" fill="#FFFFFF" stroke="#FCD34D" stroke-width="1.5"/>
        <rect x="102" y="78" width="11" height="11" rx="2" fill="#1E293B"/>
        <rect x="104" y="80" width="3" height="3" fill="#FFFFFF"/>
        <rect x="108" y="84" width="3" height="3" fill="#FFFFFF"/>
        <text x="139" y="87" text-anchor="middle" font-size="9" font-weight="800" fill="#92400E">${en ? 'QR Sync' : 'QR連携'}</text>
        <rect x="182" y="24" width="64" height="76" rx="10" fill="#1E293B"/>
        <rect x="187" y="31" width="54" height="62" rx="6" fill="#FFFFFF"/>
        <rect x="193" y="38" width="42" height="7" rx="3.5" fill="#DBEAFE"/>
        <rect x="193" y="38" width="30" height="7" rx="3.5" fill="#2563EB"/>
        <rect x="193" y="50" width="42" height="7" rx="3.5" fill="#DCFCE7"/>
        <rect x="193" y="50" width="35" height="7" rx="3.5" fill="#16A34A"/>
        <circle cx="203" cy="70" r="6.5" fill="#F59E0B"/>
        <text x="203" y="73" text-anchor="middle" font-size="8" font-weight="900" fill="#FFFFFF">★</text>
        <text x="223" y="73" text-anchor="middle" font-size="8.5" font-weight="800" fill="#0F172A">120</text>
        <text x="214" y="88" text-anchor="middle" font-size="7.5" font-weight="800" fill="#475569">${en ? 'Parent Phone' : '保護者スマホ'}</text>
      </svg>
    </div>`;
}

function renderHeroBanner() {
  const en = isEn();
  return `
    <div class="lp-hero-banner" data-testid="lp-hero-banner" aria-label="${en ? 'Kazoku × KanjiStep App Banner' : 'かぞく×かんじステップ アプリ紹介バナー'}">
      <div class="lp-hero-banner-stage">
        <div class="lp-banner-mascot" aria-hidden="true">
          ${renderChubbyCatSvg('cheer')}
          <span>${en ? 'Moko' : 'もこ'}</span>
        </div>

        <div class="lp-banner-scene" aria-hidden="true">
          <svg viewBox="0 0 460 154" xmlns="http://www.w3.org/2000/svg" role="presentation">
            <circle cx="38" cy="24" r="14" fill="#FFFFFF" fill-opacity="0.72"/>
            <circle cx="52" cy="20" r="18" fill="#FFFFFF" fill-opacity="0.72"/>
            <circle cx="68" cy="26" r="12" fill="#FFFFFF" fill-opacity="0.72"/>
            <path d="M422 18 l3 7 7 3 -7 3 -3 7 -3-7 -7-3 7-3z" fill="#F59E0B"/>
            <path d="M22 114 l2 5 5 2 -5 2 -2 5 -2-5 -5-2 5-2z" fill="#38BDF8"/>

            <rect x="28" y="6" width="286" height="26" rx="13" fill="#FFFFFF" stroke="#BFDBFE" stroke-width="1.5"/>
            <text x="171" y="23" text-anchor="middle" font-size="11" font-weight="900" fill="#1E40AF">${en ? 'Read, Write & Review Kanji Daily!' : 'よみ・かき・ふくしゅう を 毎日たのしく！'}</text>

            <rect x="44" y="38" width="248" height="106" rx="15" fill="#1E293B"/>
            <rect x="54" y="45" width="228" height="92" rx="9" fill="#FFFFFF"/>
            <circle cx="49" cy="91" r="2.3" fill="#64748B"/>

            <rect x="62" y="53" width="114" height="44" rx="8" fill="#EFF6FF" stroke="#BFDBFE" stroke-width="1.2"/>
            <text x="72" y="65" font-size="8" font-weight="700" fill="#2563EB">${en ? 'haru' : 'はる'}</text>
            <text x="69" y="83" font-size="16" font-weight="900" fill="#0F172A">春の風</text>
            <text x="124" y="82" font-size="9.5" font-weight="700" fill="#475569">${en ? 'spring' : 'がふく'}</text>
            ${en ? '<text x="119" y="93" text-anchor="middle" font-size="7.2" font-weight="700" fill="#2563EB">“Spring breeze”</text>' : ''}
            <rect x="62" y="104" width="114" height="25" rx="12.5" fill="#FEF9C3" stroke="#F59E0B" stroke-width="1.3"/>
            <circle cx="77" cy="116.5" r="7.5" fill="#F59E0B"/>
            <text x="77" y="119.5" text-anchor="middle" font-size="9" font-weight="900" fill="#FFFFFF">★</text>
            <text x="129" y="120.5" text-anchor="middle" font-size="10" font-weight="900" fill="#92400E">${en ? '+10 Coins!' : '+10 コイン！'}</text>

            <rect x="186" y="53" width="84" height="78" rx="8" fill="#FFFDF7" stroke="#16A34A" stroke-width="1.6"/>
            <line x1="228" y1="53" x2="228" y2="131" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
            <line x1="186" y1="92" x2="270" y2="92" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
            <line x1="207" y1="53" x2="207" y2="131" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <line x1="249" y1="53" x2="249" y2="131" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <line x1="186" y1="72" x2="270" y2="72" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <line x1="186" y1="112" x2="270" y2="112" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <g transform="translate(194.2 58.2) scale(0.62)" fill="none" stroke="#0F172A" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M28.31,25.18c1.46,0.37,4.15,0.5,5.61,0.37c12.83-1.18,22.33-2.3,36.29-3.51c2.43-0.21,4.29-0.04,6.12,0.36"/>
              <path d="M28.5,38.67c1.54,0.38,4.11,0.3,5.65,0.13c11.6-1.3,22.23-2.92,35.13-4.38c2.7-0.31,4.72-0.16,5.88,0.12"/>
              <path d="M15.38,53.48c3.09,1.06,6.46,0.72,9.62,0.27c20.13-2.87,36.38-5.75,54.15-7.79c3.03-0.35,5.97-0.37,8.98,0.11"/>
              <path d="M52.75,11.25c1,1.5,1.02,3.53,0.54,5.9C50.12,32.62,39.5,68,12.5,80.75"/>
              <path d="M53.25,41.25c2.29,0.15,29.6,28.08,35.99,32.9c2.21,1.67,5.05,2.38,7.26,2.85"/>
              <path d="M37.77,64.94c0.83,0.83,1.28,1.93,1.28,2.97c0,0.87-0.18,22.16-0.24,29.84c-0.01,1.59-0.02,2.59-0.02,2.68"/>
              <path d="M39.76,67.17c6.94-0.86,24.26-3.55,25.85-3.68c1.67-0.13,3.11,1.38,3.11,2.72c0,1.26-0.16,20.65-0.24,29.04c-0.02,2.16-0.03,3.57-0.03,3.73"/>
              <path d="M40.08,80.98c4.54-0.35,23.04-1.98,27.22-2.31"/>
              <path d="M40.08,96.98c4.29-0.23,22.79-1.73,27.47-1.81"/>
            </g>

            <path d="M294 74 Q326 42 356 64" fill="none" stroke="#0284C7" stroke-width="2.4" stroke-dasharray="4 4" stroke-linecap="round"/>
            <path d="M308 55a9 9 0 0 1 8-9 12 12 0 0 1 22 1 8 8 0 0 1 2 16h-29a8 8 0 0 1-3-8z" fill="#38BDF8" stroke="#0284C7" stroke-width="1.3"/>
            <text x="326" y="60" text-anchor="middle" font-size="8" font-weight="900" fill="#FFFFFF">${en ? 'Sync' : '同期'}</text>

            <rect x="354" y="34" width="80" height="110" rx="13" fill="#1E293B"/>
            <rect x="360" y="42" width="68" height="94" rx="8" fill="#FFFFFF"/>
            <text x="394" y="56" text-anchor="middle" font-size="7.5" font-weight="900" fill="#1E3A8A">${en ? 'Parent Portal' : '保護者ポータル'}</text>
            <rect x="368" y="63" width="52" height="8" rx="4" fill="#DBEAFE"/>
            <rect x="368" y="63" width="38" height="8" rx="4" fill="#2563EB"/>
            <rect x="368" y="76" width="52" height="8" rx="4" fill="#DCFCE7"/>
            <rect x="368" y="76" width="44" height="8" rx="4" fill="#16A34A"/>
            <rect x="368" y="90" width="52" height="22" rx="6" fill="#FFFBEB" stroke="#FCD34D" stroke-width="1.2"/>
            <text x="394" y="100" text-anchor="middle" font-size="7.2" font-weight="800" fill="#92400E">${en ? '7-Day Streak' : '連続 7日'}</text>
            <text x="394" y="109" text-anchor="middle" font-size="7" font-weight="800" fill="#166534">${en ? 'QR Linked' : 'QRで連携OK'}</text>
            <rect x="376" y="118" width="36" height="11" rx="5.5" fill="#2563EB"/>
            <text x="394" y="126" text-anchor="middle" font-size="7" font-weight="800" fill="#FFFFFF">${en ? 'Rewards' : 'ごほうび'}</text>
          </svg>
        </div>

        <div class="lp-banner-mascot" aria-hidden="true">
          ${renderRedWhiteCorgiSvg('cheer')}
          <span>${en ? 'Komugi' : 'こむぎ'}</span>
        </div>
      </div>

      <div class="lp-banner-pills">
        <span class="lp-banner-pill">${renderAppIcon('grad-cap', { size: 16 })} ${en ? 'All 1,026 Elementary Kanji (G1–G6)' : '小1〜小6 全1,026字・音訓完全対応'}</span>
        <span class="lp-banner-pill">${renderAppIcon('pencil', { size: 16 })} ${en ? 'Apple Pencil 4×4 Handwriting' : 'Apple Pencil 4×4手書き'}</span>
        <span class="lp-banner-pill">${renderCoinIconSvg('crown-gold', { size: 16 })} ${en ? 'Reward Coins & Study Streaks' : 'ごほうびコイン＆連続記録'}</span>
        <span class="lp-banner-pill">${renderAppIcon('qr', { size: 16 })} ${en ? 'Free · No Sign-Up · Start via QR' : '無料・登録不要・QRですぐ開始'}</span>
      </div>
    </div>`;
}

async function handleReviewQuickOpen() {
  if (creating) return;
  creating = true;
  errorMessage = '';
  toastMessage = '';
  render();
  try {
    const res = await fetch('/api/families', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiLang }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.familyId || !data.parentKey) {
      throw new Error(
        data?.error || (isEn() ? 'Failed to create a temporary preview space.' : 'プレビュー用スペースの作成に失敗しました。')
      );
    }
    saveLastFamily({
      familyId: data.familyId,
      familyName: data.familyName || '',
      parentKey: data.parentKey,
      role: REVIEW_TARGET.review || 'parent',
    });
    const destUrl = buildPreviewReviewUrl(window.location.origin, REVIEW_TARGET, {
      familyId: data.familyId,
    });
    window.location.assign(destUrl);
  } catch (err) {
    creating = false;
    errorMessage =
      err?.message ||
      (isEn()
        ? 'Could not open preview space. Please try again.'
        : 'プレビュー用スペースを開けませんでした。もう一度お試しください。');
    render();
  }
}

function renderFocusedReviewLauncher(en) {
  const targetLabel = describeReviewTarget(REVIEW_TARGET, en);
  return `
    <section class="lp-card" style="margin-top:24px;border:2px solid #93C5FD;background:#F8FAFC;" data-testid="landing-review-launcher">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:10px;">
          ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 38 })}
          <div>
            <div style="font-size:12px;font-weight:800;color:#2563EB;letter-spacing:0.04em;">PR PREVIEW</div>
            <h1 style="margin:0;font-size:20px;color:#0F172A;">${escapeHtml(targetLabel)}</h1>
          </div>
        </div>
        ${renderLanguageSwitcher({ lang: uiLang })}
      </div>

      ${errorMessage ? `<div class="lp-error" role="alert" data-testid="landing-error" style="margin-bottom:12px;">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

      <p class="lp-card-sub" style="margin-bottom:14px;">
        ${
          en
            ? 'Paste your existing production <strong>Parent Portal URL</strong> (or 16-char family code) to auto-clone a safe read-only copy of your prod data and open this page directly — or launch instantly with a temporary space.'
            : '本番の<strong>保護者専用ポータルURL</strong>（または16文字の家族コード）を貼り付けると、本番データの安全なコピーを自動複製してこの画面を直接開きます（本番データは変更されません）。'
        }
      </p>

      <form class="lp-create-form" data-action="join-family-form" autocomplete="off">
        <input
          class="lp-input"
          type="text"
          name="joinInput"
          value="${escapeHtml(joinInputDraft)}"
          placeholder="${en ? 'Paste prod Parent Portal URL (https://.../f/.../parent?k=...) or 16-char code' : '本番の保護者URL（https://.../f/.../parent?k=...）または16文字コードを貼り付け'}"
          aria-label="${en ? 'Production family URL or family code' : '本番の家族URLまたは家族コード'}"
          data-testid="landing-join-input"
          autofocus
        />
        <button type="submit" class="btn btn-primary lp-cta-btn" data-testid="landing-join-submit">
          ${en ? 'Open with Prod Data Clone →' : '本番データ複製で開く →'}
        </button>
      </form>

      <div style="margin-top:14px;padding-top:14px;border-top:1px solid #E2E8F0;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
        <button type="button" class="btn lp-cta-btn" data-action="review-quick-open" data-testid="landing-review-quick-open" ${creating ? 'disabled' : ''}>
          ${
            creating
              ? en
                ? 'Opening…'
                : '開いています…'
              : en
                ? 'Or Open Immediately with Temp Space →'
                : '仮の家族スペースですぐ開く →'
          }
        </button>
        <a href="/" style="font-size:12.5px;color:#64748B;">${en ? 'View normal landing page' : '通常のトップページを見る'}</a>
      </div>
    </section>
  `;
}

function render() {
  if (!rootEl) return;
  applyDocumentTitle();
  const en = isEn();

  if (REVIEW_TARGET.review) {
    rootEl.innerHTML = renderFocusedReviewLauncher(en);
    wireEvents();
    return;
  }

  rootEl.innerHTML = `
    <header class="lp-hero">
      <div class="lp-hero-top">
        <div class="lp-brand">
          ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 54 })}
          <div>
            <h1>${en ? 'Kazoku × KanjiStep' : 'かぞく×かんじステップ'}</h1>
            <p>${
              en
                ? 'All 1,026 Japanese elementary kanji (Grades 1–6) with On/Kun readings, English hints, Apple Pencil handwriting, and cloud sync between your child’s iPad and your Parent Portal.'
                : '小学1〜6年生（1,026字）から中学・高校の常用漢字（順次拡張）まで。お子さまのiPadと保護者のスマホで、家族いっしょに学ぶクラウド同期アプリ。'
            }</p>
          </div>
        </div>
        ${renderLanguageSwitcher({ lang: uiLang })}
      </div>
      ${renderHeroBanner()}
    </header>

    ${toastMessage ? `<div class="lp-toast" role="status" data-testid="landing-toast">${escapeHtml(toastMessage)}</div>` : ''}
    ${errorMessage ? `<div class="lp-error" role="alert" data-testid="landing-error">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

    ${renderReviewTargetBanner()}
    ${renderReturningBanner()}

    <section class="lp-card" data-testid="landing-create-section">
      <h2>${renderAppIcon('sparkle', { size: 22 })} ${en ? 'Create a New Family Space (Free · No Sign-Up)' : 'あたらしい家族スペースをつくる（無料・登録不要）'}</h2>
      <p class="lp-card-sub">
        ${
          en
            ? 'Creates a private, isolated learning space for your family. No real name or email required—we automatically issue a <strong>cute Hiragana nickname (e.g. ぽかぽか・うさぎ)</strong> with dedicated Kid iPad & Parent Portal URLs and QR codes.'
            : 'ご家庭ごとに完全分離された学習スペースを発行します。本名やメールアドレスの登録は不要で、プライバシー保護のため<strong>かわいいひらがなの呼び名（例：ぽかぽか・うさぎ）</strong>と専用URL・QRコードを自動で発行します。'
        }
      </p>
      <form class="lp-create-form" data-action="create-family-form" autocomplete="off">
        <button
          type="submit"
          class="btn btn-primary lp-cta-btn"
          data-testid="landing-create-family-btn"
          ${creating ? 'disabled' : ''}>
          ${
            creating
              ? en
                ? 'Creating…'
                : '作成中…'
              : en
                ? 'Generate Family URL & QR Codes'
                : '家族用URL・QRコードを生成する（ひらがな名を自動発行）'
          }
        </button>
      </form>

      ${renderCreatedKit()}
    </section>

    <section class="lp-card" data-testid="landing-join-section">
      <h2>${renderAppIcon('sync', { size: 22 })} ${en ? 'Already Have a Family Space?' : 'すでに家族スペースをお持ちの方'}</h2>
      <p class="lp-card-sub">
        ${
          en
            ? 'Scan a QR code shared from another device, or paste a family URL or 16-character family code to open it.'
            : 'ご家族から共有されたQRコードを読み取るか、URLまたは16文字の家族コードを貼り付けて開けます。'
        }
      </p>
      <form class="lp-create-form" data-action="join-family-form" autocomplete="off">
        <input
          class="lp-input"
          type="text"
          name="joinInput"
          value="${escapeHtml(joinInputDraft)}"
          placeholder="${en ? 'Paste family URL (https://.../f/...) or 16-char code' : 'URL（https://.../f/...）または家族コードを貼り付け'}"
          aria-label="${en ? 'Family URL or family code' : '家族URLまたは家族コード'}"
          data-testid="landing-join-input"
        />
        <button type="submit" class="btn btn-primary lp-cta-btn" data-testid="landing-join-submit">${en ? 'Open' : '開く'}</button>
        <button type="button" class="btn lp-cta-btn" data-action="toggle-scanner" data-testid="landing-scan-btn">
          ${scannerOpen ? (en ? 'Close Camera' : 'カメラを閉じる') : `${renderAppIcon('camera', { size: 18 })} ${en ? 'Scan QR' : 'QRをスキャン'}`}
        </button>
      </form>

      ${
        scannerOpen
          ? `<div class="lp-scanner-box" data-testid="landing-scanner-box">
               <div style="font-size:13px;font-weight:700;color:#1E293B;" data-testid="landing-scanner-status">
                 ${escapeHtml(scannerError || scannerStatus || (en ? 'Point your camera at the QR code' : 'QRコードをカメラに向けてください'))}
               </div>
               ${scannerError ? '' : '<video class="lp-scanner-video" data-testid="landing-scanner-video" playsinline muted></video>'}
             </div>`
          : ''
      }
    </section>

    <section class="lp-features" aria-label="${en ? 'App Features' : 'アプリの特長'}">
      <div class="lp-feature-item">
        <strong>${renderAppIcon('grad-cap', { size: 18 })} ${en ? 'All 1,026 Elementary Kanji (G1–G6)' : '小1〜小6・全1,026字ステップアップ'}</strong>
        ${renderFeatureGraphic('curriculum')}
        <p>${
          en
            ? 'Covers 100% of Japan’s official MEXT Grades 1–6 curriculum (1,026 kanji) across both On-yomi & Kun-yomi, complete with grade-aware furigana, English hints, and review mixes.'
            : '文科省の学年別配当表（全1,026字）を音読み・訓読みともに100%収録。ふりがな・英語ヒント・下の学年との復習ミックスに対応しています。'
        }</p>
      </div>
      <div class="lp-feature-item">
        <strong>${renderAppIcon('pencil', { size: 18 })} ${en ? 'iPad Handwriting & Spoken Audio' : 'iPad手書き＆読み上げ'}</strong>
        ${renderFeatureGraphic('handwriting')}
        <p>${
          en
            ? 'Apple Pencil 4×4 kanji writing grid with authentic stroke-order animations, automatic stroke hints on mistakes, and natural spoken sentence audio.'
            : 'Apple Pencil対応の4×4ます目書き取りと、書き順アニメーション・読み上げ音声で楽しく定着できます。'
        }</p>
      </div>
      <div class="lp-feature-item">
        <strong>${renderAppIcon('chart', { size: 18 })} ${en ? 'Cloud Sync for Parents & Kids' : '親子の端末をクラウド同期'}</strong>
        ${renderFeatureGraphic('cloud-sync')}
        <p>${
          en
            ? 'Automatically synced to your private family cloud space. Track mastery (in Japanese or English), spot tricky kanji, and redeem reward coins right from your phone.'
            : 'ご家庭ごとに独立したクラウド空間へ自動保存。保護者のスマホから習得状況やごほうびをいつでも管理できます。'
        }</p>
      </div>
    </section>

    <footer class="site-version-footer" data-testid="site-version-footer">
      ${escapeHtml(formatVersionFooterText({ lang: uiLang }))}
    </footer>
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
          lang: uiLang,
          onStatus: (msg) => {
            scannerStatus = msg;
            const stEl = rootEl.querySelector('[data-testid="landing-scanner-status"]');
            if (stEl) stEl.textContent = msg;
          },
          onError: (msg) => {
            scannerError = msg;
            telemetry.track({ event: 'client_health', code: 'qr_scan_fail' });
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
  rootEl.querySelectorAll('[data-action="set-ui-lang"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.lang;
      if (!next || next === uiLang) return;
      uiLang = saveUiLang(next);
      toastMessage = '';
      errorMessage = '';
      render();
    });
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
      scannerStatus = isEn() ? 'Preparing camera…' : 'カメラを準備中…';
    }
    render();
  });

  rootEl.querySelector('[data-action="review-quick-open"]')?.addEventListener('click', () => {
    void handleReviewQuickOpen();
  });

  rootEl.querySelector('[data-action="copy-family-id"]')?.addEventListener('click', () => {
    if (createdFamily) void copyText(createdFamily.familyId, isEn() ? 'Family Code' : '家族コード');
  });

  rootEl.querySelector('[data-action="copy-kid-url"]')?.addEventListener('click', () => {
    if (createdFamily) void copyText(createdFamily.kidUrl, isEn() ? 'Kid URL' : 'こども用URL');
  });

  rootEl.querySelector('[data-action="copy-parent-url"]')?.addEventListener('click', () => {
    if (createdFamily) void copyText(createdFamily.parentUrl, isEn() ? 'Parent Portal URL' : '保護者専用ポータルURL');
  });
}

subscribeUiLangCrossTab((nextLang) => {
  if (nextLang !== uiLang) {
    uiLang = nextLang;
    render();
  }
});

window.addEventListener('pagehide', () => scanner.stop());

// If arriving via a PR review deep-link and this Preview already remembers a family space, jump straight there.
const initialLastFamily = REVIEW_TARGET.review ? readLastFamily() : null;
if (initialLastFamily) {
  window.location.replace(
    buildPreviewReviewUrl(window.location.origin, REVIEW_TARGET, { familyId: initialLastFamily.familyId })
  );
} else {
  telemetry.track({
    event: 'funnel_step',
    step: 'landing_view',
    uiLang: uiLang === 'en' ? 'en' : 'ja',
    deviceClass: detectDeviceClass(),
  });
  render();
}
