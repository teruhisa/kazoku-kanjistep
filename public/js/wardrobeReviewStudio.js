/**
 * Single-responsibility client studio: Interactive 3-Layout Candidate Picker for
 * the Dedicated Kid Wardrobe / Mascot Dress-Up Page (`/wardrobe-review`).
 *
 * Lets the reviewer test real processed transparent Option A New Year sprites
 * (Moko Haregi Kimono & Komugi Montsuki Hakama across all 5 moods + mini) inside
 * 3 structurally distinct Kid Wardrobe page layouts and submit their selection inline.
 */

import {
  DEFAULT_WARDROBE_LAYOUT,
  WARDROBE_LAYOUT_OPTIONS,
} from '../../src/domain/uiPreferences.js';

const rootEl = document.getElementById('wardrobe-review-root');

const MOODS = Object.freeze([
  { id: 'study', label: 'ふだん' },
  { id: 'hint', label: 'ヒント' },
  { id: 'encourage', label: 'おうえん' },
  { id: 'celebrate', label: 'おいわい' },
  { id: 'hero', label: 'ホーム' },
]);

const COSTUMES = Object.freeze([
  {
    id: 'default',
    labelJa: 'いつもの ようふく',
    seasonJa: 'つうじょう',
    emoji: '🎀',
    available: true,
    spriteDir: '/assets/mascots',
    speechCat: 'いつもの リボンで がんばるにゃ〜！',
    speechCorgi: 'あかい マフラーで げんきいっぱい ワン！',
  },
  {
    id: 'new-year',
    labelJa: 'お正月 はれぎ・はかま',
    seasonJa: '🎍 1/1〜1/10',
    emoji: '🎍',
    available: true,
    spriteDir: '/assets/mascots/new-year',
    speechCat: 'あけまして おめでとうにゃ！はれぎ、にあうかにゃ〜？',
    speechCorgi: 'はかまが ビシッと きまってるワン！ことしも がんばるワン！',
  },
  {
    id: 'sakura',
    labelJa: 'さくら・しんがっき',
    seasonJa: '🌸 3/25〜4/12',
    emoji: '🌸',
    available: false,
  },
  {
    id: 'summer-festival',
    labelJa: 'なつまつり・ゆかた',
    seasonJa: '🎆 8/1〜8/16',
    emoji: '🎆',
    available: false,
  },
  {
    id: 'halloween',
    labelJa: 'ハロウィン かそう',
    seasonJa: '🎃 10/25〜11/1',
    emoji: '🎃',
    available: false,
  },
  {
    id: 'christmas',
    labelJa: 'クリスマス サンタ',
    seasonJa: '🎄 12/18〜12/26',
    emoji: '🎄',
    available: false,
  },
]);

const state = {
  char: 'cat', // 'cat' | 'corgi'
  mood: 'study',
  tickets: 1,
  unlocked: new Set(['default']),
  equipped: 'default',
  previewCostumeId: 'new-year',
  selectedLayout: DEFAULT_WARDROBE_LAYOUT,
  note: '',
  saveStatus: '',
  saving: false,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getCharPrefix() {
  return state.char === 'corgi' ? 'komugi' : 'moko';
}

function getCharName() {
  return state.char === 'corgi' ? 'こむぎ' : 'もこ';
}

function getSpriteUrl(costumeId, mood = state.mood) {
  const costume = COSTUMES.find((c) => c.id === costumeId) || COSTUMES[0];
  const dir = costume.available ? costume.spriteDir : '/assets/mascots';
  return `${dir}/${getCharPrefix()}-${mood}.png`;
}

function getActiveCostume() {
  return COSTUMES.find((c) => c.id === state.previewCostumeId) || COSTUMES[0];
}

function renderActionButton(costume) {
  if (!costume.available) {
    return `<button type="button" class="wr-action-btn primary" disabled>じゅんびちゅう</button>`;
  }
  if (state.equipped === costume.id) {
    return `<button type="button" class="wr-action-btn success" disabled>✓ いま きてるよ！</button>`;
  }
  if (state.unlocked.has(costume.id)) {
    return `<button type="button" class="wr-action-btn primary" data-action="equip-costume" data-costume="${escapeHtml(costume.id)}">🎀 この いしょうに きがえる</button>`;
  }
  if (state.tickets > 0) {
    return `<button type="button" class="wr-action-btn gold" data-action="unlock-costume" data-costume="${escapeHtml(costume.id)}">🎟️ チケット1まいで ゲット＆きがえる！</button>`;
  }
  return `<button type="button" class="wr-action-btn primary" disabled>🔒 チケット（1,500コイン）を おうちのひとに おねがいしよう</button>`;
}

function renderCostumeStatus(costume) {
  if (!costume.available) return { cls: 'locked', label: 'じゅんび中' };
  if (state.equipped === costume.id) return { cls: 'equipped', label: '✓ きがえ中' };
  if (state.unlocked.has(costume.id)) return { cls: 'owned', label: 'もってるよ' };
  if (state.tickets > 0) return { cls: 'unlockable', label: '🎟️ 1まいでゲット' };
  return { cls: 'locked', label: '🔒 チケットひつよう' };
}

function renderCostumeCard(costume) {
  const st = renderCostumeStatus(costume);
  const isEquipped = state.equipped === costume.id;
  const isPreview = state.previewCostumeId === costume.id;
  const thumbHtml = costume.available
    ? `<img class="wr-costume-thumb" src="${escapeHtml(getSpriteUrl(costume.id, 'study'))}" alt="${escapeHtml(costume.labelJa)}" />`
    : `<div class="wr-costume-thumb" style="display:grid;place-items:center;font-size:34px;background:#F1F5F9;border-radius:12px;">${escapeHtml(costume.emoji)}</div>`;

  return `
    <div class="wr-costume-card ${isEquipped ? 'is-equipped' : ''} ${isPreview ? 'is-preview' : ''} ${costume.available ? '' : 'is-coming'}"
      ${costume.available ? `data-action="preview-costume" data-costume="${escapeHtml(costume.id)}" role="button" tabindex="0"` : ''}>
      ${thumbHtml}
      <div class="wr-costume-name">${escapeHtml(costume.labelJa)}</div>
      <div style="font-size:11px;color:#64748B;font-weight:700;">${escapeHtml(costume.seasonJa)}</div>
      <span class="wr-status-tag ${st.cls}">${escapeHtml(st.label)}</span>
    </div>`;
}

function renderAppTopbar(titleJa) {
  return `
    <div class="wr-app-topbar">
      <span class="wr-back-pill">← ホームへ もどる</span>
      <strong style="font-size:14.5px;font-weight:900;color:#0F172A;">${escapeHtml(titleJa)}</strong>
      <span class="wr-ticket-pill">🎟️ チケット ${state.tickets}まい</span>
    </div>`;
}

function renderLayoutA() {
  const active = getActiveCostume();
  const speech = state.char === 'corgi' ? active.speechCorgi : active.speechCat;
  return `
    <div class="wr-device-frame">
      ${renderAppTopbar(`🎀 ${getCharName()}の おめかしルーム`)}
      <div class="wr-a-stage ${active.id === 'new-year' ? 'is-ny' : ''}">
        <span class="wr-pill is-rec">${escapeHtml(active.seasonJa)} · ${escapeHtml(active.labelJa)}</span>
        <img class="wr-mascot-hero" src="${escapeHtml(getSpriteUrl(active.id))}" alt="${escapeHtml(getCharName())}" />
        <div class="wr-speech">「${escapeHtml(speech)}」</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:2px;">
          ${renderActionButton(active)}
        </div>
      </div>
      <div class="wr-a-shelf">
        ${COSTUMES.map(renderCostumeCard).join('')}
      </div>
    </div>`;
}

function renderLayoutB() {
  const active = getActiveCostume();
  const speech = state.char === 'corgi' ? active.speechCorgi : active.speechCat;
  return `
    <div class="wr-device-frame">
      ${renderAppTopbar(`👗 ${getCharName()}の クローゼット`)}
      <div class="wr-b-split">
        <div class="wr-b-left">
          <span class="wr-pill is-rec">${escapeHtml(active.labelJa)}</span>
          <img class="wr-mascot-hero" src="${escapeHtml(getSpriteUrl(active.id))}" alt="${escapeHtml(getCharName())}" />
          <div class="wr-speech" style="font-size:12px;">「${escapeHtml(speech)}」</div>
          <div style="margin-top:4px;">${renderActionButton(active)}</div>
        </div>
        <div class="wr-b-right">
          ${COSTUMES.map(renderCostumeCard).join('')}
        </div>
      </div>
    </div>`;
}

function renderLayoutC() {
  const active = getActiveCostume();
  const ownedCount = state.unlocked.size;
  const pct = Math.round((ownedCount / 13) * 100);
  return `
    <div class="wr-device-frame">
      ${renderAppTopbar(`📖 ${getCharName()}の きせつ いしょうずかん`)}
      <div class="wr-c-header">
        <div style="font-size:13px;font-weight:900;color:#0F172A;">
          あつめた いしょう：<strong>${ownedCount} / 13</strong>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          <div class="wr-progress-bar"><div class="wr-progress-fill" style="width:${Math.max(12, pct)}%;"></div></div>
          <span style="font-size:11.5px;font-weight:800;color:#64748B;">タップで しちゃく！</span>
        </div>
      </div>
      <div class="wr-c-grid">
        ${COSTUMES.map(renderCostumeCard).join('')}
      </div>
      <div class="wr-c-modal-card">
        <img class="wr-mascot-hero" style="width:112px;height:112px;" src="${escapeHtml(getSpriteUrl(active.id))}" alt="${escapeHtml(getCharName())}" />
        <div style="flex:1;min-width:210px;">
          <div style="font-size:11.5px;font-weight:800;color:#B45309;">拡大しちゃくプレビュー（タップ時にモーダル表示）</div>
          <div style="font-size:16px;font-weight:900;color:#0F172A;margin:2px 0 6px;">${escapeHtml(active.emoji)} ${escapeHtml(active.labelJa)}</div>
          <div style="margin-top:6px;">${renderActionButton(active)}</div>
        </div>
      </div>
    </div>`;
}

function renderLayoutPreview(id) {
  if (id === 'split-closet') return renderLayoutB();
  if (id === 'seasonal-album') return renderLayoutC();
  return renderLayoutA();
}

function renderSpriteSheetVerification() {
  const moods = ['study', 'hint', 'encourage', 'celebrate', 'hero', 'mini'];
  const labels = {
    study: 'ふだん (study)',
    hint: 'ヒント (hint)',
    encourage: 'おうえん',
    celebrate: 'おいわい',
    hero: 'ホーム (hero)',
    mini: 'ミニアイコン',
  };
  return `
    <section class="wr-section">
      <div class="wr-cand-head" style="margin-bottom:8px;">
        <div>
          <h2 style="margin:0;font-size:16px;">🎍 採用済み「案A」透過PNGスプライト確認（全12枚・15〜17KB最適化済）</h2>
          <p class="wr-cand-desc">もこ（晴れ着きもの）＆ こむぎ（紋付袴）の全5表情＋ミニアイコンを背景色付きで透過品質チェックできます。</p>
        </div>
      </div>
      <div style="font-size:12.5px;font-weight:900;color:#9D174D;margin-top:6px;">🐱 もこ 案A（華やか晴れ着・きもの）</div>
      <div class="wr-sprite-strip">
        ${moods
          .map(
            (m) => `
          <div class="wr-sprite-tile">
            <img src="/assets/mascots/new-year/moko-${m}.png" alt="もこ ${m}" style="${m === 'mini' ? 'width:48px;height:48px;margin:16px 0;' : ''}" />
            <span>${labels[m]}</span>
          </div>`
          )
          .join('')}
      </div>
      <div style="font-size:12.5px;font-weight:900;color:#1E3A8A;margin-top:14px;">🐶 こむぎ 案A（凛々しい紋付袴）</div>
      <div class="wr-sprite-strip">
        ${moods
          .map(
            (m) => `
          <div class="wr-sprite-tile" style="background:linear-gradient(135deg,#EFF6FF 0%,#FFFBEB 100%);">
            <img src="/assets/mascots/new-year/komugi-${m}.png" alt="こむぎ ${m}" style="${m === 'mini' ? 'width:48px;height:48px;margin:16px 0;' : ''}" />
            <span>${labels[m]}</span>
          </div>`
          )
          .join('')}
      </div>
    </section>`;
}

async function submitSelection() {
  state.saving = true;
  state.saveStatus = '';
  render();
  const payload = { wardrobeLayout: state.selectedLayout };
  let serverSaved = false;
  try {
    const res = await fetch('/api/ui-preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) serverSaved = true;
  } catch {
    // fallback to localStorage on preview origins without local JSON store
  }
  try {
    localStorage.setItem(
      'kazoku_kanjistep.wardrobeLayoutReview.v1',
      JSON.stringify({
        wardrobeLayout: state.selectedLayout,
        note: state.note.trim(),
        savedAt: new Date().toISOString(),
      })
    );
  } catch {
    // ignore
  }
  const picked = WARDROBE_LAYOUT_OPTIONS.find((o) => o.id === state.selectedLayout);
  state.saving = false;
  state.saveStatus = `✅ 「${picked?.labelCode}：${picked?.nameJa}」を選択・保存しました！${serverSaved ? '（サーバー設定へ反映済み）' : '（ローカルへ記録済み）'}`;
  render();
}

function render() {
  rootEl.innerHTML = `
    <header class="wr-hero">
      <div>
        <h1>🎀 こども専用「きせかえページ」レイアウト3案比較</h1>
        <p>親のごほうび交換で手に入れた <strong>🎟️ きせかえチケット（1枚 = 1,500コイン目安）</strong> を使い、子どもが親の承認なしで <strong>1チケット＝1衣装</strong> を解放＆いつでも着せ替えできる専用ページの3案です。</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a href="#wr-submit-panel" class="wr-action-btn primary" style="text-decoration:none;">👇 決定フォームへ</a>
      </div>
    </header>

    <div class="wr-sim-bar" role="region" aria-label="プレビュー条件シミュレーター">
      <div class="wr-sim-group">
        <span class="wr-sim-label">キャラ:</span>
        <button type="button" class="wr-chip ${state.char === 'cat' ? 'is-active' : ''}" data-action="set-char" data-char="cat">🐱 もこ</button>
        <button type="button" class="wr-chip ${state.char === 'corgi' ? 'is-active' : ''}" data-action="set-char" data-char="corgi">🐶 こむぎ</button>
      </div>
      <div class="wr-sim-group">
        <span class="wr-sim-label">表情:</span>
        ${MOODS.map(
          (m) =>
            `<button type="button" class="wr-chip ${state.mood === m.id ? 'is-active' : ''}" data-action="set-mood" data-mood="${m.id}">${m.label}</button>`
        ).join('')}
      </div>
      <div class="wr-sim-group">
        <span class="wr-sim-label">チケット試す:</span>
        <button type="button" class="wr-chip is-ticket ${state.tickets === 0 ? 'is-active' : ''}" data-action="set-tickets" data-tickets="0">0まい</button>
        <button type="button" class="wr-chip is-ticket ${state.tickets === 1 ? 'is-active' : ''}" data-action="set-tickets" data-tickets="1">1まい</button>
        <button type="button" class="wr-chip" data-action="reset-sim">↻ 未解放に戻す</button>
      </div>
    </div>

    ${WARDROBE_LAYOUT_OPTIONS.map((opt) => {
      const isChosen = state.selectedLayout === opt.id;
      return `
        <section class="wr-section ${isChosen ? 'is-chosen' : ''}" data-testid="wardrobe-candidate-${opt.id}">
          <div class="wr-cand-head">
            <div>
              <div class="wr-cand-title-row">
                <span class="wr-pill ${isChosen ? 'is-selected' : ''}">${escapeHtml(opt.labelCode)}</span>
                ${opt.recommended ? '<span class="wr-pill is-rec">★ おすすめ</span>' : ''}
                <h2>${escapeHtml(opt.nameJa)}</h2>
              </div>
              <p class="wr-cand-desc">${escapeHtml(opt.subtitleJa)}</p>
              <p class="wr-cand-strength">💡 ${escapeHtml(opt.strengthJa)}</p>
            </div>
            <button type="button"
              class="wr-action-btn ${isChosen ? 'success' : 'primary'}"
              data-action="pick-layout"
              data-layout="${opt.id}">
              ${isChosen ? '✓ 選択中' : `この${opt.labelCode}を選ぶ`}
            </button>
          </div>
          ${renderLayoutPreview(opt.id)}
        </section>`;
    }).join('')}

    ${renderSpriteSheetVerification()}

    <section id="wr-submit-panel" class="wr-submit-panel" data-testid="wardrobe-submit-panel">
      <h2 style="margin:0 0 4px;font-size:18px;font-weight:900;color:#0F172A;">✅ レイアウト決定・送信（チャット入力不要）</h2>
      <p style="margin:0;font-size:13px;color:#475569;">採用したい案を選んで「決定して保存」を押すだけで選択が記録されます。</p>
      <div class="wr-radio-row">
        ${WARDROBE_LAYOUT_OPTIONS.map((opt) => {
          const picked = state.selectedLayout === opt.id;
          return `
            <label class="wr-radio-card ${picked ? 'is-picked' : ''}">
              <input type="radio" name="wardrobeLayout" value="${opt.id}" ${picked ? 'checked' : ''} data-action="pick-layout" data-layout="${opt.id}" />
              <div>
                <div style="font-size:13.5px;font-weight:900;color:#0F172A;">${escapeHtml(opt.labelCode)}：${escapeHtml(opt.nameJa)}</div>
                <div style="font-size:11.5px;color:#475569;margin-top:2px;">${opt.recommended ? '★ おすすめ' : '選択肢'}</div>
              </div>
            </label>`;
        }).join('')}
      </div>
      <textarea class="wr-note-input" rows="2" placeholder="調整メモがあれば任意で入力（例：案Bに12季節の進捗バーも足したい）" data-field="note">${escapeHtml(state.note)}</textarea>
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
        <button type="button" class="wr-action-btn primary" data-action="submit-layout" data-testid="submit-wardrobe-layout-btn" ${state.saving ? 'disabled' : ''}>
          ${state.saving ? '保存中...' : '💾 このレイアウトに決定して保存'}
        </button>
      </div>
      ${state.saveStatus ? `<div class="wr-toast" data-testid="wardrobe-save-toast" role="status">${escapeHtml(state.saveStatus)}</div>` : ''}
    </section>
  `;

  wireEvents();
}

function wireEvents() {
  rootEl.querySelectorAll('[data-action="set-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.char = btn.dataset.char === 'corgi' ? 'corgi' : 'cat';
      render();
    });
  });
  rootEl.querySelectorAll('[data-action="set-mood"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mood = btn.dataset.mood || 'study';
      render();
    });
  });
  rootEl.querySelectorAll('[data-action="set-tickets"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tickets = Number(btn.dataset.tickets || 0);
      render();
    });
  });
  rootEl.querySelectorAll('[data-action="reset-sim"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tickets = 1;
      state.unlocked = new Set(['default']);
      state.equipped = 'default';
      state.previewCostumeId = 'new-year';
      render();
    });
  });
  rootEl.querySelectorAll('[data-action="preview-costume"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.previewCostumeId = el.dataset.costume || 'default';
      render();
    });
  });
  rootEl.querySelectorAll('[data-action="equip-costume"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.costume;
      if (id && state.unlocked.has(id)) {
        state.equipped = id;
        state.previewCostumeId = id;
        render();
      }
    });
  });
  rootEl.querySelectorAll('[data-action="unlock-costume"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.costume;
      if (id && state.tickets > 0 && !state.unlocked.has(id)) {
        state.tickets -= 1;
        state.unlocked.add(id);
        state.equipped = id;
        state.previewCostumeId = id;
        render();
      }
    });
  });
  rootEl.querySelectorAll('[data-action="pick-layout"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.selectedLayout = el.dataset.layout || DEFAULT_WARDROBE_LAYOUT;
      render();
    });
    el.addEventListener('change', () => {
      state.selectedLayout = el.dataset.layout || DEFAULT_WARDROBE_LAYOUT;
      render();
    });
  });
  const noteEl = rootEl.querySelector('[data-field="note"]');
  if (noteEl) {
    noteEl.addEventListener('input', () => {
      state.note = noteEl.value;
    });
  }
  const submitBtn = rootEl.querySelector('[data-action="submit-layout"]');
  if (submitBtn) {
    submitBtn.addEventListener('click', submitSelection);
  }
}

async function init() {
  try {
    const res = await fetch('/api/ui-preferences');
    if (res.ok) {
      const data = await res.json();
      if (data?.preferences?.wardrobeLayout) {
        state.selectedLayout = data.preferences.wardrobeLayout;
      }
    }
  } catch {
    // ignore
  }
  render();
}

init();
