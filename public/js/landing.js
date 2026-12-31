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
import { renderCoinIconSvg } from './coinIcon.js';
import {
  renderChubbyCatSvg,
  renderRedWhiteCorgiSvg,
} from './companionMascot.js';
import { createQrScannerController } from './qrScanner.js';

const rootEl = document.getElementById('landing-root');
const LAST_FAMILY_STORAGE_KEY = 'jyouyou_kanji_learner.lastFamily.v1';

const scanner = createQrScannerController();

let createdFamily = null; // { familyId, familyName, parentKey, kidUrl, parentUrl, kidPath, parentPath }
let creating = false;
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
      body: JSON.stringify({}),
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
      if (parsed.parentKey) {
        // Hand off candidate key via ephemeral sessionStorage instead of HTTP GET ?k= URL / history
        try {
          window.sessionStorage?.setItem(
            `jyouyou_kanji_learner.pendingParentKey.v1:${parsed.familyId}`,
            parsed.parentKey
          );
        } catch {
          // fallback if sessionStorage is disabled
          window.location.assign(`/f/${parsed.familyId}/parent?k=${encodeURIComponent(parsed.parentKey)}`);
          return;
        }
      }
      window.location.assign(`/f/${parsed.familyId}/parent`);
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

  // Never embed secret ?k= in returning-banner href; parentPortal loads & verifies cached key from localStorage.
  const parentHref = `/f/${last.familyId}/parent`;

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
          ${renderAppIcon('settings', { size: 18 })} 保護者専用ポータルへ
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
    label: '保護者専用ポータルのQRコード',
  });

  return `
    <div data-testid="landing-family-kit" style="margin-top:18px;border-top:1px solid #E2E8F0;padding-top:16px;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
        <div>
          <strong style="font-size:16px;color:#0F172A;" data-testid="landing-family-nickname">
            ${createdFamily.familyName ? `「${escapeHtml(createdFamily.familyName)}」の専用スペース` : 'ご家族専用スペースが完成しました'}
          </strong>
          <div style="font-size:12.5px;color:#475569;margin-top:2px;">
            家族コード: <code data-testid="landing-family-id" style="font-weight:800;color:#1E40AF;">${escapeHtml(createdFamily.familyId)}</code>（プライバシー保護のため自動でひらがな名を発行しました）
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
              お子さまのiPadカメラでQRを読み取るだけでスタート。保護者の設定は一切表示されません。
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
              ${renderAppIcon('settings', { size: 20 })} 保護者専用ポータル（スマホ・PC）
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              カギ付き専用URLです。ブックマークしておくと、お子さまの進捗確認・学年変更・ごほうび交換がいつでもできます。
            </p>
          </div>
          <div class="lp-qr-stage" data-testid="landing-parent-qr">${parentQrSvg}</div>
          <input class="lp-url-box" type="text" readonly value="${escapeHtml(createdFamily.parentUrl)}" aria-label="保護者専用ポータルURL" data-testid="landing-parent-url" />
          <div class="lp-qr-actions">
            <button type="button" class="btn" data-action="copy-parent-url">URLをコピー</button>
            <a class="btn btn-primary" href="/f/${escapeHtml(createdFamily.familyId)}/parent" style="text-decoration:none;" data-testid="landing-open-parent">保護者専用ポータルを開く →</a>
          </div>
        </div>
      </div>
    </div>`;
}

function renderFeatureGraphic(kind) {
  if (kind === 'curriculum') {
    return `
      <div class="lp-feature-graphic" data-testid="lp-graphic-curriculum" aria-hidden="true">
        <svg viewBox="0 0 260 116" xmlns="http://www.w3.org/2000/svg" role="presentation">
          <rect x="0" y="0" width="260" height="116" rx="10" fill="#EFF6FF"/>
          <!-- Grade 1-6 colorful step pills -->
          <rect x="14" y="76" width="32" height="24" rx="7" fill="#3B82F6"/>
          <text x="30" y="92" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">小1</text>
          <rect x="52" y="66" width="32" height="34" rx="7" fill="#0EA5E9"/>
          <text x="68" y="87" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">小2</text>
          <rect x="90" y="56" width="32" height="44" rx="7" fill="#10B981"/>
          <text x="106" y="82" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">小3</text>
          <rect x="128" y="44" width="32" height="56" rx="7" fill="#F59E0B"/>
          <text x="144" y="76" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">小4</text>
          <rect x="166" y="32" width="32" height="68" rx="7" fill="#EC4899"/>
          <text x="182" y="70" text-anchor="middle" font-size="11" font-weight="800" fill="#FFFFFF">小5</text>
          <rect x="204" y="20" width="40" height="80" rx="8" fill="#4F46E5"/>
          <text x="224" y="58" text-anchor="middle" font-size="11.5" font-weight="800" fill="#FFFFFF">小6</text>
          <text x="224" y="74" text-anchor="middle" font-size="9" font-weight="700" fill="#DBEAFE">1,026字</text>
          <!-- Mini kanji card with furigana & English hint pill -->
          <rect x="14" y="12" width="110" height="40" rx="10" fill="#FFFFFF" stroke="#BFDBFE" stroke-width="1.5"/>
          <text x="37" y="24" text-anchor="middle" font-size="8.5" font-weight="700" fill="#2563EB">かん</text>
          <text x="37" y="44" text-anchor="middle" font-size="21" font-weight="900" fill="#0F172A">漢</text>
          <rect x="58" y="21" width="58" height="20" rx="10" fill="#FEF3C7" stroke="#F59E0B" stroke-width="1.2"/>
          <text x="87" y="34" text-anchor="middle" font-size="8.5" font-weight="800" fill="#92400E">ENヒント</text>
        </svg>
      </div>`;
  }

  if (kind === 'handwriting') {
    return `
      <div class="lp-feature-graphic" data-testid="lp-graphic-handwriting" aria-hidden="true">
        <svg viewBox="0 0 260 116" xmlns="http://www.w3.org/2000/svg" role="presentation">
          <rect x="0" y="0" width="260" height="116" rx="10" fill="#F0FDF4"/>
          <!-- iPad frame -->
          <rect x="22" y="12" width="142" height="92" rx="12" fill="#1E293B"/>
          <rect x="30" y="18" width="126" height="80" rx="7" fill="#FFFFFF"/>
          <circle cx="26" cy="58" r="2" fill="#64748B"/>
          <!-- 4x4 dotted Kanji grid inside iPad -->
          <rect x="54" y="24" width="68" height="68" rx="6" fill="#FFFDF7" stroke="#16A34A" stroke-width="1.6"/>
          <line x1="88" y1="24" x2="88" y2="92" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
          <line x1="54" y1="58" x2="122" y2="58" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
          <line x1="71" y1="24" x2="71" y2="92" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <line x1="105" y1="24" x2="105" y2="92" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <line x1="54" y1="41" x2="122" y2="41" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <line x1="54" y1="75" x2="122" y2="75" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
          <!-- Handwritten kanji stroke '山' -->
          <path d="M88 33 V78 M68 50 V78 H108 V48" fill="none" stroke="#0F172A" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
          <!-- Stroke order number badge -->
          <circle cx="88" cy="31" r="6" fill="#EF4444"/>
          <text x="88" y="34" text-anchor="middle" font-size="8" font-weight="800" fill="#FFFFFF">1</text>
          <!-- Apple Pencil angled into stroke -->
          <g transform="translate(116 54) rotate(-38)">
            <rect x="0" y="-5" width="54" height="10" rx="4" fill="#FFFFFF" stroke="#94A3B8" stroke-width="1.4"/>
            <rect x="44" y="-5" width="10" height="10" rx="3" fill="#CBD5E1"/>
            <polygon points="0,-5 -11,0 0,5" fill="#E2E8F0" stroke="#94A3B8" stroke-width="1"/>
            <polygon points="-7,-1.8 -11,0 -7,1.8" fill="#1E293B"/>
          </g>
          <!-- Audio speaker + sound waves on right -->
          <circle cx="204" cy="40" r="16" fill="#0284C7"/>
          <path d="M196 36h4l5-4v16l-5-4h-4z" fill="#FFFFFF"/>
          <path d="M224 31a12 12 0 0 1 0 18" fill="none" stroke="#0284C7" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M231 25a19 19 0 0 1 0 30" fill="none" stroke="#38BDF8" stroke-width="2.4" stroke-linecap="round"/>
          <rect x="180" y="68" width="66" height="24" rx="12" fill="#FFFFFF" stroke="#BAE6FD" stroke-width="1.4"/>
          <text x="213" y="83" text-anchor="middle" font-size="10" font-weight="800" fill="#0369A1">よみあげ</text>
        </svg>
      </div>`;
  }

  return `
    <div class="lp-feature-graphic" data-testid="lp-graphic-cloud-sync" aria-hidden="true">
      <svg viewBox="0 0 260 116" xmlns="http://www.w3.org/2000/svg" role="presentation">
        <rect x="0" y="0" width="260" height="116" rx="10" fill="#FFFBEB"/>
        <!-- Kid iPad (Left) -->
        <rect x="12" y="34" width="70" height="58" rx="9" fill="#1E293B"/>
        <rect x="18" y="39" width="58" height="48" rx="5" fill="#EFF6FF"/>
        <circle cx="47" cy="59" r="12" fill="#FDE68A" stroke="#F59E0B" stroke-width="2"/>
        <path d="M42 59l3.5 3.5L53 55" fill="none" stroke="#B45309" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="47" y="82" text-anchor="middle" font-size="8" font-weight="800" fill="#1E40AF">こどもiPad</text>
        <!-- Cloud in top center -->
        <path d="M104 42a12 12 0 0 1 11-12 16 16 0 0 1 30 2 11 11 0 0 1 2 22h-40a11 11 0 0 1-3-12z" fill="#38BDF8" stroke="#0284C7" stroke-width="1.5"/>
        <path d="M120 39a8 8 0 0 1 14-3m4 6a8 8 0 0 1-14 3" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round"/>
        <!-- Sync arcs between iPad, Cloud, and Parent Phone -->
        <path d="M84 48 Q94 34 103 36" fill="none" stroke="#0284C7" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round"/>
        <path d="M156 36 Q168 34 178 46" fill="none" stroke="#0284C7" stroke-width="2" stroke-dasharray="3 3" stroke-linecap="round"/>
        <!-- Family-isolated QR pill at bottom center -->
        <rect x="94" y="72" width="72" height="24" rx="12" fill="#FFFFFF" stroke="#FCD34D" stroke-width="1.5"/>
        <rect x="102" y="78" width="11" height="11" rx="2" fill="#1E293B"/>
        <rect x="104" y="80" width="3" height="3" fill="#FFFFFF"/>
        <rect x="108" y="84" width="3" height="3" fill="#FFFFFF"/>
        <text x="139" y="87" text-anchor="middle" font-size="9" font-weight="800" fill="#92400E">QR連携</text>
        <!-- Parent Smartphone (Right) -->
        <rect x="182" y="24" width="64" height="76" rx="10" fill="#1E293B"/>
        <rect x="187" y="31" width="54" height="62" rx="6" fill="#FFFFFF"/>
        <!-- Mini progress bars + coin inside parent phone -->
        <rect x="193" y="38" width="42" height="7" rx="3.5" fill="#DBEAFE"/>
        <rect x="193" y="38" width="30" height="7" rx="3.5" fill="#2563EB"/>
        <rect x="193" y="50" width="42" height="7" rx="3.5" fill="#DCFCE7"/>
        <rect x="193" y="50" width="35" height="7" rx="3.5" fill="#16A34A"/>
        <circle cx="203" cy="70" r="6.5" fill="#F59E0B"/>
        <text x="203" y="73" text-anchor="middle" font-size="8" font-weight="900" fill="#FFFFFF">★</text>
        <text x="223" y="73" text-anchor="middle" font-size="8.5" font-weight="800" fill="#0F172A">120</text>
        <text x="214" y="88" text-anchor="middle" font-size="7.5" font-weight="800" fill="#475569">保護者スマホ</text>
      </svg>
    </div>`;
}

function renderHeroBanner() {
  return `
    <div class="lp-hero-banner" data-testid="lp-hero-banner" aria-label="かぞく×かんじステップ アプリ紹介バナー">
      <div class="lp-hero-banner-stage">
        <div class="lp-banner-mascot" aria-hidden="true">
          ${renderChubbyCatSvg('cheer')}
          <span>もこ</span>
        </div>

        <div class="lp-banner-scene" aria-hidden="true">
          <svg viewBox="0 0 460 154" xmlns="http://www.w3.org/2000/svg" role="presentation">
            <!-- Decorative clouds & sparkles -->
            <circle cx="38" cy="24" r="14" fill="#FFFFFF" fill-opacity="0.72"/>
            <circle cx="52" cy="20" r="18" fill="#FFFFFF" fill-opacity="0.72"/>
            <circle cx="68" cy="26" r="12" fill="#FFFFFF" fill-opacity="0.72"/>
            <path d="M422 18 l3 7 7 3 -7 3 -3 7 -3-7 -7-3 7-3z" fill="#F59E0B"/>
            <path d="M22 114 l2 5 5 2 -5 2 -2 5 -2-5 -5-2 5-2z" fill="#38BDF8"/>

            <!-- Floating grade ribbon above iPad (generous pill width for Japanese text) -->
            <rect x="28" y="6" width="286" height="26" rx="13" fill="#FFFFFF" stroke="#BFDBFE" stroke-width="1.5"/>
            <text x="171" y="23" text-anchor="middle" font-size="11" font-weight="900" fill="#1E40AF">よみ・かき・ふくしゅう を 毎日たのしく！</text>

            <!-- Kid iPad centerpiece -->
            <rect x="44" y="38" width="248" height="106" rx="15" fill="#1E293B"/>
            <rect x="54" y="45" width="228" height="92" rx="9" fill="#FFFFFF"/>
            <circle cx="49" cy="91" r="2.3" fill="#64748B"/>

            <!-- Reading sentence card (left inside iPad) -->
            <rect x="62" y="53" width="114" height="44" rx="8" fill="#EFF6FF" stroke="#BFDBFE" stroke-width="1.2"/>
            <text x="72" y="67" font-size="8.5" font-weight="700" fill="#2563EB">はる</text>
            <text x="69" y="87" font-size="17" font-weight="900" fill="#0F172A">春の風</text>
            <text x="126" y="85" font-size="10.5" font-weight="700" fill="#475569">がふく</text>
            <!-- Coin reward chip inside iPad -->
            <rect x="62" y="104" width="114" height="25" rx="12.5" fill="#FEF9C3" stroke="#F59E0B" stroke-width="1.3"/>
            <circle cx="77" cy="116.5" r="7.5" fill="#F59E0B"/>
            <text x="77" y="119.5" text-anchor="middle" font-size="9" font-weight="900" fill="#FFFFFF">★</text>
            <text x="129" y="120.5" text-anchor="middle" font-size="10" font-weight="900" fill="#92400E">+10 コイン！</text>

            <!-- 4x4 dotted Kanji writing pad (right inside iPad) -->
            <rect x="186" y="53" width="84" height="78" rx="8" fill="#FFFDF7" stroke="#16A34A" stroke-width="1.6"/>
            <line x1="228" y1="53" x2="228" y2="131" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
            <line x1="186" y1="92" x2="270" y2="92" stroke="#86EFAC" stroke-width="1.2" stroke-dasharray="3 3"/>
            <line x1="207" y1="53" x2="207" y2="131" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <line x1="249" y1="53" x2="249" y2="131" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <line x1="186" y1="72" x2="270" y2="72" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <line x1="186" y1="112" x2="270" y2="112" stroke="#DCFCE7" stroke-width="1" stroke-dasharray="2 3"/>
            <!-- Authentic KanjiVG strokes for '春' matching '春の風' -->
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

            <!-- Cloud sync bridge from iPad to Parent phone -->
            <path d="M294 74 Q326 42 356 64" fill="none" stroke="#0284C7" stroke-width="2.4" stroke-dasharray="4 4" stroke-linecap="round"/>
            <path d="M308 55a9 9 0 0 1 8-9 12 12 0 0 1 22 1 8 8 0 0 1 2 16h-29a8 8 0 0 1-3-8z" fill="#38BDF8" stroke="#0284C7" stroke-width="1.3"/>
            <text x="326" y="60" text-anchor="middle" font-size="8" font-weight="900" fill="#FFFFFF">同期</text>

            <!-- Parent smartphone (right) -->
            <rect x="354" y="34" width="80" height="110" rx="13" fill="#1E293B"/>
            <rect x="360" y="42" width="68" height="94" rx="8" fill="#FFFFFF"/>
            <text x="394" y="56" text-anchor="middle" font-size="7.5" font-weight="900" fill="#1E3A8A">保護者ポータル</text>
            <rect x="368" y="63" width="52" height="8" rx="4" fill="#DBEAFE"/>
            <rect x="368" y="63" width="38" height="8" rx="4" fill="#2563EB"/>
            <rect x="368" y="76" width="52" height="8" rx="4" fill="#DCFCE7"/>
            <rect x="368" y="76" width="44" height="8" rx="4" fill="#16A34A"/>
            <rect x="368" y="90" width="52" height="22" rx="6" fill="#FFFBEB" stroke="#FCD34D" stroke-width="1.2"/>
            <text x="394" y="100" text-anchor="middle" font-size="7.2" font-weight="800" fill="#92400E">連続 7日</text>
            <text x="394" y="109" text-anchor="middle" font-size="7" font-weight="800" fill="#166534">QRで連携OK</text>
            <rect x="376" y="118" width="36" height="11" rx="5.5" fill="#2563EB"/>
            <text x="394" y="126" text-anchor="middle" font-size="7" font-weight="800" fill="#FFFFFF">ごほうび</text>
          </svg>
        </div>

        <div class="lp-banner-mascot" aria-hidden="true">
          ${renderRedWhiteCorgiSvg('cheer')}
          <span>こむぎ</span>
        </div>
      </div>

      <div class="lp-banner-pills">
        <span class="lp-banner-pill">${renderAppIcon('grad-cap', { size: 16 })} 常用漢字対応（小1〜小6・中高順次拡張）</span>
        <span class="lp-banner-pill">${renderAppIcon('pencil', { size: 16 })} Apple Pencil 4×4手書き</span>
        <span class="lp-banner-pill">${renderCoinIconSvg('crown-gold', { size: 16 })} ごほうびコイン＆連続記録</span>
        <span class="lp-banner-pill">${renderAppIcon('qr', { size: 16 })} 無料・登録不要・QRですぐ開始</span>
      </div>
    </div>`;
}

function render() {
  if (!rootEl) return;

  rootEl.innerHTML = `
    <header class="lp-hero">
      <div class="lp-hero-top">
        <div class="lp-brand">
          ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 54 })}
          <div>
            <h1>かぞく×かんじステップ</h1>
            <p>小学1〜6年生（1,026字）から中学・高校の常用漢字（順次拡張）まで。お子さまのiPadと保護者のスマホで、家族いっしょに学ぶクラウド同期アプリ。</p>
          </div>
        </div>
      </div>
      ${renderHeroBanner()}
    </header>

    ${toastMessage ? `<div class="lp-toast" role="status" data-testid="landing-toast">${escapeHtml(toastMessage)}</div>` : ''}
    ${errorMessage ? `<div class="lp-error" role="alert" data-testid="landing-error">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

    ${renderReturningBanner()}

    <section class="lp-card" data-testid="landing-create-section">
      <h2>${renderAppIcon('sparkle', { size: 22 })} あたらしい家族スペースをつくる（無料・登録不要）</h2>
      <p class="lp-card-sub">
        ご家庭ごとに完全分離された学習スペースを発行します。本名やメールアドレスの登録は不要で、プライバシー保護のため<strong>かわいいひらがなの呼び名（例：ぽかぽか・うさぎ）</strong>と専用URL・QRコードを自動で発行します。
      </p>
      <form class="lp-create-form" data-action="create-family-form" autocomplete="off">
        <button
          type="submit"
          class="btn btn-primary lp-cta-btn"
          data-testid="landing-create-family-btn"
          ${creating ? 'disabled' : ''}>
          ${creating ? '作成中…' : '家族用URL・QRコードを生成する（ひらがな名を自動発行）'}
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
        <strong>${renderAppIcon('grad-cap', { size: 18 })} 小1〜小6・常用漢字ステップアップ</strong>
        ${renderFeatureGraphic('curriculum')}
        <p>文科省の学年別配当表（1,026字）に準拠し、今後は中学・高校の常用漢字2,136字へ順次拡張予定。ふりがな・英語ヒント・復習ミックスに対応しています。</p>
      </div>
      <div class="lp-feature-item">
        <strong>${renderAppIcon('pencil', { size: 18 })} iPad手書き＆読み上げ</strong>
        ${renderFeatureGraphic('handwriting')}
        <p>Apple Pencil対応の4×4ます目書き取りと、書き順アニメーション・読み上げ音声で楽しく定着できます。</p>
      </div>
      <div class="lp-feature-item">
        <strong>${renderAppIcon('chart', { size: 18 })} 親子の端末をクラウド同期</strong>
        ${renderFeatureGraphic('cloud-sync')}
        <p>ご家庭ごとに独立したクラウド空間へ自動保存。保護者のスマホから習得状況やごほうびをいつでも管理できます。</p>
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
    if (createdFamily) void copyText(createdFamily.parentUrl, '保護者専用ポータルURL');
  });
}

window.addEventListener('pagehide', () => scanner.stop());
render();
