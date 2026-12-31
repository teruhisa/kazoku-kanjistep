/**
 * Single-responsibility client studio: Interactive Candidate Picker (`/design-review`).
 *
 * Lets the user visually compare and apply with 1 click (zero chat typing required):
 *  1. Upgraded Cute Corgi Icon + 3 Cute Corgi Name Candidates (`こむぎ`, `もこ`, `ぽんた`)
 *  2. 6 Custom Coin SVG Icon Variations
 *  3. 10 App Logo Concepts narrowed to Top 3 Finalists
 *  4. 3 Parent Mode Kanji Mastery & Weak-Kanji Page Layout Candidates (`案A`, `案B`, `案C`)
 */

import { buildKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import { buildFamilyApiBase, parseFamilyRoute } from '../../src/domain/familySpace.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import {
  APP_LOGO_CANDIDATES,
  COIN_ICON_OPTIONS,
  CORGI_NAME_OPTIONS,
  HOME_LAYOUT_OPTIONS,
  KANJI_DETAIL_STYLE_OPTIONS,
  PARENT_KANJI_LAYOUT_OPTIONS,
  TOP_THREE_APP_LOGOS,
  sanitizeUiPreferences,
} from '../../src/domain/uiPreferences.js';
import { renderAppLogoSvg } from './appLogo.js';
import { renderCoinIconSvg } from './coinIcon.js';
import {
  renderCompanionMiniIconSvg,
  renderCompanionStampSvg,
  renderRedWhiteCorgiSvg,
} from './companionMascot.js';
import { renderParentKanjiCoverageView } from './parentKanjiView.js';

const rootEl = document.getElementById('design-review-root');
const FAMILY_ROUTE = parseFamilyRoute(window.location.pathname, window.location.search);
const FAMILY_ID = FAMILY_ROUTE.familyId;
const FAMILY_API_BASE = buildFamilyApiBase(FAMILY_ID);
const UI_PREFS_STORAGE_KEY = FAMILY_ID
  ? `jyouyou_kanji_learner.uiPrefs.v1:${FAMILY_ID}`
  : 'jyouyou_kanji_learner.uiPrefs.v1';
const PARENT_KEY_STORAGE_KEY = FAMILY_ID ? `jyouyou_kanji_learner.parentKey.v1:${FAMILY_ID}` : null;
const KID_HREF = FAMILY_ID ? `/f/${FAMILY_ID}/kid` : '/';
const PARENT_HREF = FAMILY_ID ? `/f/${FAMILY_ID}/parent` : '/parent';

const URL_PARENT_KEY = FAMILY_ROUTE.parentKey || null;
if (FAMILY_ID && URL_PARENT_KEY) {
  try {
    const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
    window.history.replaceState(null, '', cleanUrl);
  } catch {
    // ignore
  }
}

function readCachedParentKey() {
  if (!FAMILY_ID) return null;
  try {
    return localStorage.getItem(PARENT_KEY_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

let activeParentKey = URL_PARENT_KEY || readCachedParentKey();
let saveErrorText = '';

let prefs = sanitizeUiPreferences(null);
let toastText = '';
let previewLayoutGrade = 1;
let previewLayoutFilter = 'all';
let previewSelectedChar = null;
let saveSeq = 0;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Realistic Grade 1 sample state so all 3 Parent Kanji layouts look alive immediately
function buildSampleKanjiCoverage() {
  const base = createInitialAppState({ grade: 1 });
  const sampleState = {
    ...base,
    masteredIds: {
      'reading:g1-01': true,
      'writing:g1-01': true,
      'reading:g1-02': true,
      'writing:g1-04': true,
      'reading:g1-05': true,
    },
    studiedSteps: {
      'reading:g1-01': true,
      'writing:g1-01': true,
      'reading:g1-02': true,
      'writing:g1-02': true,
      'reading:g1-03': true,
      'writing:g1-03': true,
      'writing:g1-04': true,
      'reading:g1-05': true,
      'writing:g1-06': true,
    },
    learningBank: {
      'writing:g1-02': {
        key: 'writing:g1-02',
        itemId: 'g1-02',
        mode: 'writing',
        grade: 1,
        status: 'active',
        box: 1,
        cleanStreak: 0,
        wrongCount: 2,
        hintCount: 1,
        giveUpCount: 0,
        skipCount: 0,
      },
      'reading:g1-03': {
        key: 'reading:g1-03',
        itemId: 'g1-03',
        mode: 'reading',
        grade: 1,
        status: 'active',
        box: 1,
        cleanStreak: 0,
        wrongCount: 1,
        hintCount: 1,
        giveUpCount: 1,
        skipCount: 0,
      },
      'writing:g1-06': {
        key: 'writing:g1-06',
        itemId: 'g1-06',
        mode: 'writing',
        grade: 1,
        status: 'active',
        box: 1,
        cleanStreak: 1,
        wrongCount: 1,
        hintCount: 0,
        giveUpCount: 0,
        skipCount: 1,
      },
    },
  };
  return buildKanjiCoverage(sampleState);
}

const SAMPLE_COVERAGE = buildSampleKanjiCoverage();

async function loadPreferences() {
  try {
    const res = await fetch(`${FAMILY_API_BASE}/ui-preferences`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.preferences) {
        prefs = sanitizeUiPreferences(data.preferences);
      }
    }
  } catch {
    // ignore
  }
}

async function applyPatch(patch, message) {
  const mySeq = ++saveSeq;
  const prevPrefs = prefs;
  prefs = sanitizeUiPreferences({ ...prefs, ...patch });
  saveErrorText = '';
  toastText = message;
  render();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (activeParentKey) headers['X-Parent-Key'] = activeParentKey;
    const res = await fetch(`${FAMILY_API_BASE}/ui-preferences`, {
      method: 'POST',
      headers,
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      if (mySeq === saveSeq) {
        prefs = prevPrefs;
        toastText = '';
        saveErrorText =
          res.status === 403
            ? '保護者用のカギが確認できないため保存できませんでした。保護者専用ポータルから開き直してください。'
            : '設定の保存に失敗しました（サーバーエラー）。';
        render();
      }
      return;
    }
    if (mySeq === saveSeq) {
      if (FAMILY_ID && activeParentKey) {
        try {
          localStorage.setItem(PARENT_KEY_STORAGE_KEY, activeParentKey);
        } catch {
          // ignore
        }
      }
      const data = await res.json();
      if (data?.preferences) {
        prefs = sanitizeUiPreferences(data.preferences);
        try {
          localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
        } catch {
          // ignore
        }
        render();
      }
    }
  } catch {
    if (mySeq === saveSeq) {
      prefs = prevPrefs;
      toastText = '';
      saveErrorText = 'ネットワークに接続できないため、設定を保存できませんでした。';
      render();
    }
  }
}

function render() {
  const otherLogos = APP_LOGO_CANDIDATES.filter((c) => !c.finalist);

  rootEl.innerHTML = `
    ${
      saveErrorText
        ? `<div class="st-toast-bar" role="alert" style="background:#991B1B;" data-testid="studio-error">
             <span>⚠️ ${escapeHtml(saveErrorText)}</span>
           </div>`
        : ''
    }
    ${
      toastText
        ? `<div class="st-toast-bar" role="status" data-testid="studio-toast">
             <span>✅ ${escapeHtml(toastText)}</span>
             <div style="display:flex;gap:8px;">
               <a class="mini-btn" href="${KID_HREF}" style="text-decoration:none;background:#FFFFFF;color:#0F172A;">学習画面で確認</a>
               <a class="mini-btn" href="${PARENT_HREF}" style="text-decoration:none;background:#FFFFFF;color:#0F172A;">保護者専用ポータルで確認</a>
             </div>
           </div>`
        : ''
    }

    <header class="st-hero">
      <div style="display:flex;align-items:center;gap:12px;">
        ${renderAppLogoSvg(prefs.appLogoStyle, { size: 48 })}
        <div>
          <h1>🎨 デザイン・アイコン選択スタジオ</h1>
          <p>タップするだけでアプリ本体（Mac・iPad両方）に即反映されます（チャット入力不要）</p>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <a class="btn" href="${PARENT_HREF}" style="text-decoration:none;">🔒 保護者専用ポータル</a>
        <a class="btn btn-primary" href="${KID_HREF}" style="text-decoration:none;">👦 こども学習画面へ</a>
      </div>
    </header>

    <!-- 1. Upgraded Cute Corgi Icon + 3 Cute Corgi Name Candidates -->
    <section class="st-section" id="corgi-section">
      <div class="st-section-head">
        <h2>🐶 1. 新しい愛らしいコーギーアイコン＆名前候補（3案）</h2>
        <span>ミニアイコン・マスコット4表情・はなまるスタンプを刷新済み</span>
      </div>

      <div class="st-corgi-row">
        <div class="st-corgi-mood">
          <div style="display:flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;background:#FFF3E6;border:1.5px solid #EB8B3E;">
            ${renderCompanionMiniIconSvg('corgi')}
            <span>コーギー</span>
          </div>
          <span>ボタン用ミニアイコン</span>
        </div>
        <div class="st-corgi-mood">${renderRedWhiteCorgiSvg('study')}<span>待機・おさんぽ</span></div>
        <div class="st-corgi-mood">${renderRedWhiteCorgiSvg('hint')}<span>ヒント</span></div>
        <div class="st-corgi-mood">${renderRedWhiteCorgiSvg('encourage')}<span>おうえん</span></div>
        <div class="st-corgi-mood">${renderRedWhiteCorgiSvg('celebrate')}<span>大せいかい！</span></div>
        <div class="st-corgi-mood">${renderCompanionStampSvg('corgi_paw')}<span>はなまるスタンプ</span></div>
      </div>

      <div class="st-grid-3">
        ${CORGI_NAME_OPTIONS.map((opt) => {
          const selected = prefs.corgiName === opt.id;
          return `
            <div class="st-choice-card ${selected ? 'is-selected' : ''}" data-testid="corgi-name-card-${escapeHtml(opt.id)}">
              <div class="st-badge-row">
                <strong style="font-size:18px;">🐾 ${escapeHtml(opt.nameJa)}</strong>
                ${
                  selected
                    ? '<span class="st-pill is-active">適用中</span>'
                    : opt.recommended
                      ? '<span class="st-pill is-rec">おすすめ</span>'
                      : `<span class="st-pill">${escapeHtml(opt.vibeJa)}</span>`
                }
              </div>
              <p style="margin:0;font-size:13px;color:#475569;line-height:1.5;">${escapeHtml(opt.meaningJa)}</p>
              <button type="button"
                class="btn ${selected ? 'btn-success' : 'btn-primary'}"
                data-action="apply-corgi-name"
                data-value="${escapeHtml(opt.id)}"
                data-testid="apply-corgi-name-${escapeHtml(opt.id)}">
                ${selected ? '✅ この名前に設定済み' : `「${escapeHtml(opt.nameJa)}」に決定！`}
              </button>
            </div>`;
        }).join('')}
      </div>
    </section>

    <!-- 2. 6 Coin Icon Variations -->
    <section class="st-section" id="coin-section">
      <div class="st-section-head">
        <h2>✨ 2. コインアイコン 6バリエーション</h2>
        <span>実際のヘッダー・獲得バッジでの見え方を比べて1クリックで適用</span>
      </div>

      <div class="st-grid-6">
        ${COIN_ICON_OPTIONS.map((opt) => {
          const selected = prefs.coinIconStyle === opt.id;
          return `
            <div class="st-choice-card ${selected ? 'is-selected' : ''}" data-testid="coin-card-${escapeHtml(opt.id)}">
              <div class="st-badge-row">
                <strong>${escapeHtml(opt.nameJa)}</strong>
                ${
                  selected
                    ? '<span class="st-pill is-active">適用中</span>'
                    : opt.recommended
                      ? '<span class="st-pill is-rec">おすすめ</span>'
                      : `<span class="st-pill">${escapeHtml(opt.vibeJa)}</span>`
                }
              </div>
              <div class="st-preview-stage">
                ${renderCoinIconSvg(opt.id, { size: 54 })}
                <div style="display:flex;flex-direction:column;gap:6px;">
                  <div class="st-context-chips">
                    <span class="st-mock-pill">${renderCoinIconSvg(opt.id, { size: 18 })} 120</span>
                    <span class="st-mock-delta">${renderCoinIconSvg(opt.id, { size: 15 })} +10 コイン!</span>
                  </div>
                </div>
              </div>
              <p style="margin:0;font-size:12.5px;color:#475569;line-height:1.45;">${escapeHtml(opt.taglineJa)}</p>
              <button type="button"
                class="btn ${selected ? 'btn-success' : 'btn-primary'}"
                data-action="apply-coin"
                data-value="${escapeHtml(opt.id)}"
                data-testid="apply-coin-${escapeHtml(opt.id)}">
                ${selected ? '✅ このコインを適用中' : 'このコインに決定！'}
              </button>
            </div>`;
        }).join('')}
      </div>
    </section>

    <!-- 3. App Logo 10 Concepts -> Top 3 Finalists -->
    <section class="st-section" id="logo-section">
      <div class="st-section-head">
        <h2>🏷️ 3. アプリロゴデザイン（10案考案 → 厳選トップ3）</h2>
        <span>ホーム画面がプロフェッショナルに引き締まる3つのファイナリスト</span>
      </div>

      <div class="st-grid-3">
        ${TOP_THREE_APP_LOGOS.map((logo) => {
          const selected = prefs.appLogoStyle === logo.id;
          return `
            <div class="st-choice-card ${selected ? 'is-selected' : ''}" data-testid="logo-card-${escapeHtml(logo.id)}">
              <div class="st-badge-row">
                <strong>🏆 ${logo.rank}位・${escapeHtml(logo.nameJa)}</strong>
                ${
                  selected
                    ? '<span class="st-pill is-active">適用中</span>'
                    : `<span class="st-pill is-rec">${logo.score}点</span>`
                }
              </div>
              <div class="st-preview-stage" style="justify-content:flex-start;padding:12px 14px;">
                ${renderAppLogoSvg(logo.id, { size: 58 })}
                <div style="text-align:left;">
                  <div style="font-size:15px;font-weight:900;color:#0F172A;">かぞく×かんじステップ</div>
                  <div style="font-size:11.5px;color:#64748B;">ホーム画面ヘッダー見本</div>
                </div>
              </div>
              <p style="margin:0;font-size:12.5px;color:#334155;line-height:1.45;">${escapeHtml(logo.subtitleJa)}</p>
              <p style="margin:0;font-size:11.5px;color:#1D4ED8;font-weight:700;">💡 ${escapeHtml(logo.prosJa)}</p>
              <button type="button"
                class="btn ${selected ? 'btn-success' : 'btn-primary'}"
                data-action="apply-logo"
                data-value="${escapeHtml(logo.id)}"
                data-testid="apply-logo-${escapeHtml(logo.id)}">
                ${selected ? '✅ このロゴを適用中' : 'このロゴに決定！'}
              </button>
            </div>`;
        }).join('')}
      </div>

      <details style="margin-top:14px;">
        <summary style="cursor:pointer;font-weight:800;font-size:13.5px;color:#334155;">
          🔍 検討した残り7案（4〜10位）もすべて見る（全10案）
        </summary>
        <div class="st-logo-10-grid">
          ${otherLogos
            .map((logo) => {
              const selected = prefs.appLogoStyle === logo.id;
              return `
                <div class="st-mini-logo-card ${selected ? 'is-selected' : ''}">
                  ${renderAppLogoSvg(logo.id, { size: 48 })}
                  <strong style="font-size:12.5px;">${logo.rank}位 ${escapeHtml(logo.nameJa)} (${logo.score}点)</strong>
                  <span style="font-size:11px;color:#64748B;">${escapeHtml(logo.prosJa)}</span>
                  <button type="button" class="mini-btn" data-action="apply-logo" data-value="${escapeHtml(logo.id)}">
                    ${selected ? '適用中' : 'これを試す'}
                  </button>
                </div>`;
            })
            .join('')}
        </div>
      </details>
    </section>

    <!-- 4. 3 Parent Kanji Mastery Page Layout Candidates -->
    <section class="st-section" id="kanji-layouts">
      <div class="st-section-head">
        <h2>📚 4. 保護者専用「漢字リスト・にがて画面」3つのデザイン候補</h2>
        <span>実際の小1必修80字（サンプル進捗入り）で操作感を比較して選択できます</span>
      </div>

      <div style="display:flex;flex-direction:column;gap:16px;">
        ${PARENT_KANJI_LAYOUT_OPTIONS.map((opt) => {
          const selected = prefs.parentKanjiLayout === opt.id;
          return `
            <div class="st-choice-card ${selected ? 'is-selected' : ''}" data-testid="layout-card-${escapeHtml(opt.id)}">
              <div class="st-badge-row" style="flex-wrap:wrap;">
                <div>
                  <strong style="font-size:16px;">${escapeHtml(opt.labelCode)}：${escapeHtml(opt.nameJa)}</strong>
                  <span style="display:block;font-size:12.5px;color:#475569;margin-top:2px;">${escapeHtml(opt.subtitleJa)}</span>
                  <span style="display:block;font-size:12px;color:#1D4ED8;font-weight:700;margin-top:2px;">✨ ${escapeHtml(opt.strengthJa)}</span>
                </div>
                <button type="button"
                  class="btn ${selected ? 'btn-success' : 'btn-primary'}"
                  data-action="apply-layout"
                  data-value="${escapeHtml(opt.id)}"
                  data-testid="apply-layout-${escapeHtml(opt.id)}">
                  ${selected ? '✅ 保護者専用ポータルで適用中' : `${escapeHtml(opt.labelCode)}に決定！`}
                </button>
              </div>
              <div class="st-layout-preview-box">
                ${renderParentKanjiCoverageView(SAMPLE_COVERAGE, {
                  activeGrade: previewLayoutGrade,
                  filter: previewLayoutFilter,
                  layout: opt.id,
                  detailStyle: 'inline-section',
                  selectedChar: previewSelectedChar,
                  showLayoutSwitcher: false,
                })}
              </div>
            </div>`;
        }).join('')}
      </div>
    </section>

    <!-- 5. 3 Horizontal Kid Home Screen Layout Candidates -->
    <section class="st-section" id="home-layouts">
      <div class="st-section-head">
        <h2>🏠 5. 子ども用ホーム画面 横並びレイアウト（3候補）</h2>
        <span>「つぎのセッション」と「きょうのきろく」を横に並べ、マスコットを下部に配置する3案</span>
      </div>

      <div class="st-grid-3">
        ${HOME_LAYOUT_OPTIONS.map((opt) => {
          const selected = prefs.homeLayout === opt.id;
          const wireframeHtml =
            opt.id === 'bento-split'
              ? `<div style="display:grid;grid-template-columns:1.35fr 1fr;gap:6px;width:100%;font-size:10.5px;font-weight:800;">
                   <div style="background:#EFF6FF;border:1.5px solid #93C5FD;border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:6px;">
                     <span style="color:#1E3A8A;">📅 きょうの4かい進捗</span>
                     <span style="background:#2563EB;color:#fff;border-radius:6px;padding:5px 6px;text-align:center;">▶ れんしゅうを はじめる</span>
                   </div>
                   <div style="display:flex;flex-direction:column;gap:6px;">
                     <div style="background:#FEFCE8;border:1.5px solid #FDE047;border-radius:8px;padding:6px;color:#854D0E;">✨ きょうのきろく<br/>🔥 👑 ★</div>
                     <div style="background:#FFF7ED;border:1.5px solid #FDBA74;border-radius:8px;padding:5px;color:#9A3412;">🐶 こむぎ（右下）</div>
                   </div>
                 </div>`
              : opt.id === 'cockpit-strip'
                ? `<div style="display:flex;flex-direction:column;gap:6px;width:100%;font-size:10.5px;font-weight:800;">
                     <div style="background:#F8FAFC;border:1.5px solid #CBD5E1;border-radius:8px;padding:5px 8px;display:flex;justify-content:space-between;color:#0F172A;">
                       <span>🏷️ タイトル</span><span>📅 1/4かい</span>
                     </div>
                     <div style="display:grid;grid-template-columns:1.2fr 1fr;gap:6px;">
                       <div style="background:#2563EB;color:#fff;border-radius:8px;padding:8px;text-align:center;">▶ はじめる</div>
                       <div style="background:#FEFCE8;border:1.5px solid #FDE047;border-radius:8px;padding:6px;color:#854D0E;">✨ きろく 🔥👑★</div>
                     </div>
                     <div style="background:#FFF7ED;border:1.5px solid #FDBA74;border-radius:8px;padding:5px 8px;color:#9A3412;text-align:center;">🐶 こむぎ（下部ワイド帯）</div>
                   </div>`
                : `<div style="display:flex;flex-direction:column;gap:6px;width:100%;font-size:10.5px;font-weight:800;">
                     <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                       <div style="background:#EFF6FF;border:1.5px solid #93C5FD;border-radius:8px;padding:7px;color:#1E3A8A;">📅 4かい進捗<br/><span style="display:inline-block;margin-top:4px;background:#2563EB;color:#fff;border-radius:5px;padding:3px 6px;">▶ はじめる</span></div>
                       <div style="background:#FEFCE8;border:1.5px solid #FDE047;border-radius:8px;padding:7px;color:#854D0E;">✨ きょうのきろく<br/>🔥 / 👑 / ★</div>
                     </div>
                     <div style="background:#FFF7ED;border:1.5px solid #FDBA74;border-radius:8px;padding:5px 8px;color:#9A3412;text-align:center;">🐶 こむぎ（下部ゆったり応援）</div>
                   </div>`;
          return `
            <div class="st-choice-card ${selected ? 'is-selected' : ''}" data-testid="home-layout-card-${escapeHtml(opt.id)}">
              <div class="st-badge-row">
                <strong>${escapeHtml(opt.labelCode)}：${escapeHtml(opt.nameJa)}</strong>
                ${
                  selected
                    ? '<span class="st-pill is-active">適用中</span>'
                    : opt.recommended
                      ? '<span class="st-pill is-rec">おすすめ</span>'
                      : ''
                }
              </div>
              <div class="st-preview-stage" style="padding:10px;">${wireframeHtml}</div>
              <p style="margin:0;font-size:12.5px;color:#475569;line-height:1.45;">${escapeHtml(opt.subtitleJa)}</p>
              <p style="margin:0;font-size:11.5px;color:#1D4ED8;font-weight:700;">💡 ${escapeHtml(opt.strengthJa)}</p>
              <button type="button"
                class="btn ${selected ? 'btn-success' : 'btn-primary'}"
                data-action="apply-home-layout"
                data-value="${escapeHtml(opt.id)}"
                data-testid="apply-home-layout-${escapeHtml(opt.id)}">
                ${selected ? '✅ ホーム画面で適用中' : `${escapeHtml(opt.labelCode)}をホームに適用！`}
              </button>
            </div>`;
        }).join('')}
      </div>
    </section>

    <section class="st-section" id="kanji-detail">
      <div class="st-section-head">
        <h2>6. 漢字リスト詳細カルテの表示位置（3案）</h2>
        <span>クリックしたセクションのすぐ下／右サイド追従／中央ポップアップから1クリックで適用できます</span>
      </div>
      <div class="st-grid-3">
        ${KANJI_DETAIL_STYLE_OPTIONS.map((opt) => {
          const selected = prefs.kanjiDetailStyle === opt.id;
          const wireframeHtml =
            opt.id === 'side-panel'
              ? `<div style="display:grid;grid-template-columns:1.25fr 0.95fr;gap:6px;width:100%;font-size:10px;font-weight:800;">
                   <div style="display:flex;flex-direction:column;gap:4px;">
                     <div style="background:#FEF2F2;border:1px solid #FCA5A5;border-radius:6px;padding:4px 6px;color:#991B1B;">⚠️ にがて漢字</div>
                     <div style="background:#F0FDF4;border:1px solid #86EFAC;border-radius:6px;padding:4px 6px;color:#166534;">✅ できた漢字</div>
                     <div style="background:#F8FAFC;border:1px solid #CBD5E1;border-radius:6px;padding:5px 6px;color:#334155;">📋 必修一覧 [山][川][森]</div>
                   </div>
                   <div style="background:#EFF6FF;border:2px solid #3B82F6;border-radius:8px;padding:6px;color:#1E3A8A;display:flex;flex-direction:column;justify-content:center;">
                     📌 右サイド固定カルテ<br/><span style="font-size:9px;font-weight:700;color:#2563EB;">音◎ / 訓△ / 書◎<br/>スクロール追従！</span>
                   </div>
                 </div>`
              : opt.id === 'inline-section'
                ? `<div style="display:flex;flex-direction:column;gap:5px;width:100%;font-size:10px;font-weight:800;">
                     <div style="background:#FEF2F2;border:1px solid #FCA5A5;border-radius:6px;padding:4px 6px;color:#991B1B;">⚠️ にがて漢字</div>
                     <div style="background:#F8FAFC;border:1px solid #CBD5E1;border-radius:6px;padding:5px 6px;color:#334155;">
                       📋 必修漢字一覧
                       <div style="margin-top:4px;background:#EFF6FF;border:1.5px solid #60A5FA;border-radius:6px;padding:4px 6px;color:#1E3A8A;">🔍 押したセクションのすぐ下に詳細展開！</div>
                       <div style="margin-top:4px;color:#64748B;">[山] [川] [森] [林] ...</div>
                     </div>
                   </div>`
                : `<div style="position:relative;width:100%;background:#E2E8F0;border-radius:8px;padding:10px 8px;font-size:10px;font-weight:800;">
                     <div style="opacity:0.45;color:#475569;font-size:9px;">⚠️ にがて / ✅ できた / 📋 一覧（背景）</div>
                     <div style="margin-top:4px;background:#FFFFFF;border:2px solid #3B82F6;border-radius:8px;padding:7px 8px;color:#1E3A8A;box-shadow:0 4px 12px rgba(15,23,42,0.18);">
                       🪟 中央ポップアップ・モーダル ✕<br/><span style="font-size:9px;font-weight:700;color:#2563EB;">今の位置のまま画面中央に大きく表示</span>
                     </div>
                   </div>`;
          return `
            <div class="st-choice-card ${selected ? 'is-selected' : ''}" data-testid="kanji-detail-card-${escapeHtml(opt.id)}">
              <div class="st-badge-row">
                <strong>${escapeHtml(opt.labelCode)}：${escapeHtml(opt.nameJa)}</strong>
                ${
                  selected
                    ? '<span class="st-pill is-active">適用中</span>'
                    : opt.recommended
                      ? '<span class="st-pill is-rec">おすすめ</span>'
                      : ''
                }
              </div>
              <div class="st-preview-stage" style="padding:10px;">${wireframeHtml}</div>
              <p style="margin:0;font-size:12.5px;color:#475569;line-height:1.45;">${escapeHtml(opt.subtitleJa)}</p>
              <p style="margin:0;font-size:11.5px;color:#1D4ED8;font-weight:700;">💡 ${escapeHtml(opt.strengthJa)}</p>
              <button type="button"
                class="btn ${selected ? 'btn-success' : 'btn-primary'}"
                data-action="apply-kanji-detail"
                data-value="${escapeHtml(opt.id)}"
                data-testid="apply-kanji-detail-${escapeHtml(opt.id)}">
                ${selected ? '✅ 保護者専用ポータルで適用中' : `${escapeHtml(opt.labelCode)}を適用する！`}
              </button>
            </div>`;
        }).join('')}
      </div>
    </section>
  `;

  rootEl.querySelectorAll('[data-action="apply-coin"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.value;
      const opt = COIN_ICON_OPTIONS.find((o) => o.id === id);
      void applyPatch({ coinIconStyle: id }, `コインアイコンを「${opt?.nameJa || id}」に変更しました！`);
    });
  });

  rootEl.querySelectorAll('[data-action="apply-logo"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.value;
      const opt = APP_LOGO_CANDIDATES.find((o) => o.id === id);
      void applyPatch({ appLogoStyle: id }, `アプリロゴを「${opt?.nameJa || id}」に変更しました！`);
    });
  });

  rootEl.querySelectorAll('[data-action="apply-layout"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.value;
      const opt = PARENT_KANJI_LAYOUT_OPTIONS.find((o) => o.id === id);
      void applyPatch({ parentKanjiLayout: id }, `漢字リスト画面を「${opt?.labelCode}：${opt?.nameJa}」に変更しました！`);
    });
  });

  rootEl.querySelectorAll('[data-action="apply-home-layout"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.value;
      const opt = HOME_LAYOUT_OPTIONS.find((o) => o.id === id);
      void applyPatch(
        { homeLayout: id },
        `子どもホーム画面を「${opt?.labelCode}：${opt?.nameJa}」に変更しました！`
      );
    });
  });

  rootEl.querySelectorAll('[data-action="apply-kanji-detail"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.value;
      const opt = KANJI_DETAIL_STYLE_OPTIONS.find((o) => o.id === id);
      void applyPatch(
        { kanjiDetailStyle: id },
        `漢字リストの詳細表示を「${opt?.labelCode}：${opt?.nameJa}」に変更しました！`
      );
    });
  });

  rootEl.querySelectorAll('[data-action="apply-corgi-name"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.value;
      void applyPatch({ corgiName: id }, `コーギーの名前を「${id}」に変更しました！`);
    });
  });

  rootEl.querySelectorAll('[data-action="pk-select-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewLayoutGrade = Number(btn.dataset.grade) || 1;
      previewSelectedChar = null;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-filter"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewLayoutFilter = btn.dataset.filter || 'all';
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-inspect-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = btn.dataset.char || null;
      previewSelectedChar = previewSelectedChar === ch ? null : ch;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-close-inspector"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      previewSelectedChar = null;
      render();
    });
  });
}

async function boot() {
  await loadPreferences();
  render();
}

void boot();
