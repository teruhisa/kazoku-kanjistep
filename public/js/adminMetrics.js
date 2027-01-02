/**
 * Single-responsibility client entrypoint: Owner Privacy-Preserving Metrics Dashboard (`/admin/metrics`).
 *
 * Authenticates with `X-Admin-Key` (`ADMIN_TRIAGE_KEY`), sharing sessionStorage unlock state with
 * `/admin/feedback`. Displays strictly pre-aggregated counts with `k >= 5` display suppression.
 */

const STORAGE_KEY = 'kazoku_kanjistep.adminTriageKey.v1';
const rootEl = document.getElementById('admin-metrics-root');

const FUNNEL_LABELS = Object.freeze({
  landing_view: 'ランディング表示',
  family_created: '家族スペース作成',
  kid_open: 'こども画面起動',
  parent_open: '保護者画面起動',
  first_card: '初回カード回答',
  first_session_done: '初回セット完了',
});

const ENGAGEMENT_LABELS = Object.freeze({
  mascot_pet: 'マスコットなでなで',
  wardrobe_open: 'きせかえ画面表示',
  audio_play: '音声よみあげ再生',
  companion_change: 'マスコット切り替え',
  theme_change: '季節テーマ変更',
  reward_redeemed: 'ごほうび交換',
  daily_quest_clear: 'デイリーミッション達成',
  daily_chest_open: 'たからばこ開封',
  streak_shield_used: 'おやすみチケット発動',
  parent_praise_sent: '応援スタンプ送信',
  parent_praise_opened: '応援スタンプ開封',
  kanji_zukan_open: 'かんじ図鑑表示',
});

const CLIENT_HEALTH_LABELS = Object.freeze({
  sync_409_recovered: '同期競合(409)自動復帰',
  audio_mp3_fallback_tts: 'MP3音声→WebSpeech切替',
  qr_scan_fail: 'QRスキャン失敗',
  storage_quota: '端末保存容量エラー',
});

let adminKey = '';
let unlocked = false;
let windowDays = 30;
let report = null;
let analyticsEngineBound = false;
let errorMessage = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCell(cell, k = 5) {
  if (!cell) return '0';
  if (cell.suppressed) {
    return `<span class="am-suppressed" title="k-匿名性保護（${escapeHtml(k)}件未満を非表示）">&lt;${escapeHtml(k)}</span>`;
  }
  return escapeHtml(String(cell.count ?? 0));
}

async function fetchMetrics() {
  errorMessage = '';
  try {
    const res = await fetch(`/api/admin/metrics?days=${encodeURIComponent(String(windowDays))}`, {
      headers: { 'X-Admin-Key': adminKey },
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 403 || res.status === 401) {
        unlocked = false;
        errorMessage = '管理者キーが一致しませんでした。正しい ADMIN_TRIAGE_KEY を入力してください。';
      } else if (res.status === 503) {
        unlocked = false;
        errorMessage =
          data?.setupHint
            ? `管理者キーが未設定です（${data.setupHint} を実行してください）。`
            : data?.error || '管理者キーが未設定です。';
      } else {
        errorMessage = data?.error || '指標データの取得に失敗しました。';
      }
      render();
      return;
    }
    unlocked = true;
    report = data.report || null;
    analyticsEngineBound = Boolean(data.analyticsEngineBound);
    try {
      window.sessionStorage?.setItem(STORAGE_KEY, adminKey);
    } catch {
      // ignore
    }
    render();
  } catch {
    errorMessage = '通信エラーのため取得できませんでした。';
    render();
  }
}

function renderLockView() {
  rootEl.innerHTML = `
    <div class="am-card am-lock-card" data-testid="am-lock-screen">
      <h1 style="margin:0 0 6px;font-size:20px;">オーナー専用 匿名指標ダッシュボード</h1>
      <p style="margin:0 0 14px;font-size:13px;color:#475569;">
        完全匿名・事前集計済み（k&ge;5 秘匿）の利用状況・漢字難易度・コホート継続率を確認できます。
      </p>
      ${errorMessage ? `<div class="am-error" role="alert" data-testid="am-error">${escapeHtml(errorMessage)}</div>` : ''}
      <form data-testid="am-unlock-form" autocomplete="off">
        <label style="display:block;font-size:12px;font-weight:800;margin-bottom:4px;" for="am-key-input">管理者キー（ADMIN_TRIAGE_KEY）</label>
        <input id="am-key-input" class="am-input" type="password" value="${escapeHtml(adminKey)}" placeholder="ADMIN_TRIAGE_KEY を入力" required data-testid="am-key-input" />
        <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
          <a class="am-btn" href="/admin/feedback">フィードバック管理へ</a>
          <button type="submit" class="am-btn am-btn-primary" data-testid="am-unlock-btn">ロック解除</button>
        </div>
      </form>
    </div>
  `;
  rootEl.querySelector('[data-testid="am-unlock-form"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminKey = String(rootEl.querySelector('[data-testid="am-key-input"]')?.value || '').trim();
    if (adminKey) void fetchMetrics();
  });
}

function renderKvTable(record, labels, k) {
  const entries = Object.entries(record || {});
  if (entries.length === 0) {
    return '<p class="am-note">まだ集計データがありません。</p>';
  }
  return `
    <div class="am-table-wrap">
      <table class="am-table">
        <thead><tr><th>項目</th><th>件数</th></tr></thead>
        <tbody>
          ${entries
            .map(
              ([key, cell]) =>
                `<tr><td>${escapeHtml(labels[key] || key)}</td><td><strong>${formatCell(cell, k)}</strong></td></tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function render() {
  if (!unlocked || !report) {
    renderLockView();
    return;
  }

  const k = Number(report.kAnonymityThreshold) || 5;
  const funnelSteps = ['landing_view', 'family_created', 'kid_open', 'parent_open', 'first_card', 'first_session_done'];

  rootEl.innerHTML = `
    <header class="am-header">
      <div>
        <h1>匿名指標ダッシュボード（Zero-PII・事前集計のみ）</h1>
        <p>${escapeHtml(report.sinceDateKey)} 〜 ${escapeHtml(report.todayDateKey)}（${escapeHtml(String(report.windowDays))}日間） / k&ge;${escapeHtml(String(k))} 以下のセルは自動秘匿</p>
      </div>
      <div class="am-pills">
        <span class="am-pill is-ok">個人データ・ID・生ログ: 0件</span>
        <span class="am-pill is-info">Analytics Engine: ${analyticsEngineBound ? '接続済み' : '未接続（集計DOのみ）'}</span>
        <select class="am-select" data-action="am-days" aria-label="集計期間">
          ${[7, 30, 90, 180].map((d) => `<option value="${d}" ${windowDays === d ? 'selected' : ''}>過去 ${d}日</option>`).join('')}
        </select>
        <a class="am-btn" href="/admin/feedback">フィードバック管理</a>
        <button type="button" class="am-btn" data-action="am-refresh">再読み込み</button>
        <button type="button" class="am-btn" data-action="am-logout">ロック</button>
      </div>
    </header>

    ${errorMessage ? `<div class="am-error" role="alert">${escapeHtml(errorMessage)}</div>` : ''}

    <section class="am-card" data-testid="am-funnel-section">
      <h2>アクティベーション・ファネル</h2>
      <div class="am-kpi-grid">
        ${funnelSteps
          .map(
            (step) => `
              <div class="am-kpi">
                <div class="am-kpi-label">${escapeHtml(FUNNEL_LABELS[step] || step)}</div>
                <div class="am-kpi-val">${formatCell(report.funnel?.[step] || { count: 0, suppressed: false }, k)}</div>
              </div>`
          )
          .join('')}
        <div class="am-kpi">
          <div class="am-kpi-label">セッション完了</div>
          <div class="am-kpi-val">${formatCell(report.sessions?.completed, k)}</div>
        </div>
        <div class="am-kpi">
          <div class="am-kpi-label">延べアクティブ家族日</div>
          <div class="am-kpi-val">${formatCell(report.dailyHealth?.activeFamilyDays, k)}</div>
        </div>
      </div>
    </section>

    <section class="am-card" data-testid="am-cohorts-section">
      <h2>ゼロID 継続率コホート（family_analytics_flags 由来）</h2>
      ${
        (report.cohorts || []).length === 0
          ? '<p class="am-note">まだコホートマイルストーンデータがありません。</p>'
          : `<div class="am-table-wrap">
              <table class="am-table">
                <thead>
                  <tr><th>作成週</th><th>D0</th><th>D1</th><th>D3</th><th>D7</th><th>D14</th><th>D30</th></tr>
                </thead>
                <tbody>
                  ${report.cohorts
                    .map(
                      (row) => `
                        <tr>
                          <td><strong>${escapeHtml(row.cohortWeek)}</strong></td>
                          <td>${formatCell(row.milestones.d0, k)}</td>
                          <td>${formatCell(row.milestones.d1, k)}</td>
                          <td>${formatCell(row.milestones.d3, k)}</td>
                          <td>${formatCell(row.milestones.d7, k)}</td>
                          <td>${formatCell(row.milestones.d14, k)}</td>
                          <td>${formatCell(row.milestones.d30, k)}</td>
                        </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>`
      }
      <p class="am-note">※ 各家庭の Durable Object 内でのみ経過日数を判定し、IDを一切含めずに週次マイルストーンのみ加算しています。</p>
    </section>

    <div class="am-grid">
      <section class="am-card">
        <h2>エンゲージメント機能利用</h2>
        ${renderKvTable(report.engagement, ENGAGEMENT_LABELS, k)}
      </section>
      <section class="am-card">
        <h2>クライアント健全性・フォールバック</h2>
        ${renderKvTable(report.clientHealth, CLIENT_HEALTH_LABELS, k)}
      </section>
    </div>

    <div class="am-grid">
      <section class="am-card">
        <h2>つまずきやすい問題 Top 25（k&ge;${escapeHtml(String(k))}）</h2>
        ${
          (report.hardestItems || []).length === 0
            ? `<p class="am-note">表示しきい値（${escapeHtml(String(k))}件）以上のデータがありません。</p>`
            : `<div class="am-table-wrap">
                <table class="am-table">
                  <thead><tr><th>ID</th><th>種別</th><th>試行</th><th>初回正解率</th><th>つまずき率</th></tr></thead>
                  <tbody>
                    ${report.hardestItems
                      .map(
                        (it) =>
                          `<tr><td><code>${escapeHtml(it.itemId)}</code></td><td>${escapeHtml(it.mode)}</td><td>${escapeHtml(String(it.total))}</td><td>${escapeHtml(String(it.cleanRatePct))}%</td><td><strong>${escapeHtml(String(it.frictionRatePct))}%</strong></td></tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
        ${report.suppressedItemCount > 0 ? `<p class="am-note">※ ${escapeHtml(String(report.suppressedItemCount))}件の問題は ${escapeHtml(String(k))}件未満のため非表示</p>` : ''}
      </section>

      <section class="am-card">
        <h2>書き取りミスの多い漢字 Top 25（k&ge;${escapeHtml(String(k))}）</h2>
        ${
          (report.writingMisses || []).length === 0
            ? `<p class="am-note">表示しきい値（${escapeHtml(String(k))}件）以上のデータがありません。</p>`
            : `<div class="am-table-wrap">
                <table class="am-table">
                  <thead><tr><th>漢字</th><th>理由</th><th>件数</th></tr></thead>
                  <tbody>
                    ${report.writingMisses
                      .map(
                        (m) =>
                          `<tr><td style="font-size:18px;font-weight:900;">${escapeHtml(m.char)}</td><td>${m.reason === 'stroke_count' ? '画数ちがい' : 'かたち'}</td><td><strong>${escapeHtml(String(m.count))}</strong></td></tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
        }
        ${report.suppressedWritingMissCount > 0 ? `<p class="am-note">※ ${escapeHtml(String(report.suppressedWritingMissCount))}件の漢字は ${escapeHtml(String(k))}件未満のため非表示</p>` : ''}
      </section>
    </div>

    <div class="am-grid">
      <section class="am-card">
        <h2>1日のセット数分布（アクティブ家族日）</h2>
        ${renderKvTable(report.dailyHealth?.sessions, { '1': '1セット', '2': '2セット', '3': '3セット', '4': '4セット（上限）' }, k)}
      </section>
      <section class="am-card">
        <h2>保護者7日以内アクセス有無</h2>
        ${renderKvTable(report.dailyHealth?.parentActive7d, { '1': '7日以内に保護者アクセスあり', '0': '7日以内に保護者アクセスなし' }, k)}
      </section>
    </div>
  `;

  rootEl.querySelector('[data-action="am-days"]')?.addEventListener('change', (e) => {
    windowDays = Number(e.currentTarget.value) || 30;
    void fetchMetrics();
  });
  rootEl.querySelector('[data-action="am-refresh"]')?.addEventListener('click', () => void fetchMetrics());
  rootEl.querySelector('[data-action="am-logout"]')?.addEventListener('click', () => {
    adminKey = '';
    unlocked = false;
    report = null;
    try {
      window.sessionStorage?.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    render();
  });
}

async function boot() {
  try {
    adminKey = window.sessionStorage?.getItem(STORAGE_KEY) || '';
  } catch {
    adminKey = '';
  }
  if (adminKey) {
    await fetchMetrics();
  } else {
    render();
  }
}

void boot();
