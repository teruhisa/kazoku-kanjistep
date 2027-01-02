/**
 * Single-responsibility client entrypoint: Owner Private Feedback Triage Console (`/admin/feedback`).
 *
 * Authenticates with `X-Admin-Key` (`ADMIN_TRIAGE_KEY` secret), displays private submissions
 * stored in `FeedbackInboxDO`, lets the owner sanitize the public summary, add detailed
 * implementation guidance, and either Approve (creating a clean GitHub Issue & queueing for
 * auto-PR) or Reject (never touching GitHub).
 */

import {
  COMMUNITY_FEEDBACK_PRIORITIES,
  getFeedbackCategoryMeta,
  isValidGitHubIssueUrl,
  isValidGitHubPrUrl,
} from '../../src/domain/communityFeedback.js';

const STORAGE_KEY = 'kazoku_kanjistep.adminTriageKey.v1';
const rootEl = document.getElementById('admin-feedback-root');

const STATUS_LABELS = Object.freeze({
  pending: '未確認',
  approved: '受理・実装待ち',
  pr_opened: 'PR作成済み',
  shipped: '反映済み',
  rejected: '見送り',
});

let adminKey = '';
let unlocked = false;
let activeFilter = 'pending';
let items = [];
let counts = { all: 0, pending: 0, approved: 0, rejected: 0, pr_opened: 0, shipped: 0 };
let integrations = {
  githubConfigured: false,
  githubRepo: 'teruhisa/kazoku-kanjistep',
  telegramConfigured: false,
  turnstileConfigured: false,
};
let statusMessage = '';
let errorMessage = '';
let busyItemId = '';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDateJa(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}/${mm}/${dd} ${hh}:${mi}`;
}

async function fetchInbox() {
  errorMessage = '';
  try {
    const res = await fetch(`/api/admin/feedback?status=${encodeURIComponent(activeFilter)}`, {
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
        errorMessage = data?.error || 'フィードバック一覧の取得に失敗しました。';
      }
      render();
      return false;
    }
    unlocked = true;
    items = Array.isArray(data.items) ? data.items : [];
    counts = data.counts || counts;
    integrations = data.integrations || integrations;
    try {
      window.sessionStorage?.setItem(STORAGE_KEY, adminKey);
    } catch {
      // ignore
    }
    render();
    return true;
  } catch {
    errorMessage = '通信エラーのため取得できませんでした。';
    render();
    return false;
  }
}

async function submitTriage(id, payload) {
  busyItemId = id;
  errorMessage = '';
  statusMessage = '';
  render();
  try {
    const res = await fetch(`/api/admin/feedback/${encodeURIComponent(id)}/triage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': adminKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    busyItemId = '';
    if (!res.ok) {
      errorMessage = data?.error || 'トリアージの保存に失敗しました。';
      render();
      return;
    }
    if (payload.decision === 'approve') {
      if (data?.githubIssue?.created) {
        statusMessage = `${id} を受理し、GitHub Issue #${data.githubIssue.issueNumber} を作成しました！`;
      } else if (data?.githubIssue?.configured && data?.githubIssue?.error) {
        statusMessage = `${id} を受理しました（GitHub Issue作成失敗: ${data.githubIssue.error} — ローカル同期スクリプトで再作成できます）。`;
      } else {
        statusMessage = `${id} を受理して実装キューに追加しました（ローカル同期スクリプトでGitHub Issue化＋PR自動作成できます）。`;
      }
    } else {
      statusMessage = `${id} を見送り（拒否）にしました（GitHubへは公開されません）。`;
    }
    await fetchInbox();
  } catch {
    busyItemId = '';
    errorMessage = '通信エラーのため保存できませんでした。';
    render();
  }
}

function renderLockView() {
  rootEl.innerHTML = `
    <div class="af-card af-lock-card" data-testid="af-lock-screen">
      <h1 style="margin:0 0 6px;font-size:20px;">オーナー専用フィードバック管理</h1>
      <p style="margin:0 0 14px;font-size:13px;color:#475569;">
        他家庭からの非公開フィードバックを確認し、「受理＋実装方針の追記（GitHub Issue化）」または「見送り」を行います。
      </p>
      ${errorMessage ? `<div class="af-error" role="alert" data-testid="af-error">${escapeHtml(errorMessage)}</div>` : ''}
      <form data-testid="af-unlock-form" autocomplete="off">
        <label class="af-field-label" for="af-key-input">管理者キー（ADMIN_TRIAGE_KEY）</label>
        <input id="af-key-input" class="af-input" type="password" name="adminKey" value="${escapeHtml(adminKey)}" placeholder="ADMIN_TRIAGE_KEY を入力" required data-testid="af-key-input" />
        <div style="margin-top:12px;display:flex;gap:8px;justify-content:flex-end;">
          <a class="af-btn" href="/">トップへ戻る</a>
          <button type="submit" class="af-btn af-btn-primary" data-testid="af-unlock-btn">ロック解除</button>
        </div>
      </form>
    </div>
  `;
  rootEl.querySelector('[data-testid="af-unlock-form"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    adminKey = String(rootEl.querySelector('[data-testid="af-key-input"]')?.value || '').trim();
    if (adminKey) void fetchInbox();
  });
}

function renderItemCard(item) {
  const cat = getFeedbackCategoryMeta(item.category);
  const ctx = item.context || {};
  const metaParts = [
    ctx.grade ? `小${ctx.grade}` : null,
    ctx.deviceHint || null,
    ctx.sourcePage === 'parent' ? '保護者ポータル' : ctx.sourcePage === 'landing' ? 'トップ' : null,
  ].filter(Boolean);
  const isBusy = busyItemId === item.id;

  return `
    <article class="af-card" data-testid="af-item-${escapeHtml(item.id)}" data-item-id="${escapeHtml(item.id)}">
      <div class="af-item-head">
        <div class="af-meta">
          <span class="af-status-badge af-status-${escapeHtml(item.status)}">${escapeHtml(STATUS_LABELS[item.status] || item.status)}</span>
          <strong>${escapeHtml(cat.labelJa)}</strong>
          <code>${escapeHtml(item.id)}</code>
          <span>${escapeHtml(formatDateJa(item.createdAt))}</span>
          ${metaParts.length > 0 ? `<span>・${escapeHtml(metaParts.join(' / '))}</span>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${
            isValidGitHubIssueUrl(item.githubIssueUrl) &&
            Number.isInteger(item.githubIssueNumber) &&
            item.githubIssueNumber > 0
              ? `<a class="af-btn" href="${escapeHtml(item.githubIssueUrl)}" target="_blank" rel="noopener noreferrer" data-testid="af-issue-link-${escapeHtml(item.id)}">GitHub Issue #${escapeHtml(String(item.githubIssueNumber))} →</a>`
              : ''
          }
          ${
            isValidGitHubPrUrl(item.githubPrUrl)
              ? `<a class="af-btn af-btn-primary" href="${escapeHtml(item.githubPrUrl)}" target="_blank" rel="noopener noreferrer">GitHub PR →</a>`
              : ''
          }
        </div>
      </div>

      <div class="af-raw-msg" data-testid="af-raw-msg-${escapeHtml(item.id)}">${escapeHtml(item.message)}</div>

      <div class="af-grid">
        <div>
          <label class="af-field-label" for="summary-${escapeHtml(item.id)}">公開用サマリー（個人情報除去・GitHub Issue記載用）</label>
          <textarea id="summary-${escapeHtml(item.id)}" class="af-textarea" rows="3" data-field="publicSummary">${escapeHtml(item.publicSummary || item.message)}</textarea>
        </div>
        <div>
          <label class="af-field-label" for="plan-${escapeHtml(item.id)}">実装方針・細かい指示メモ（受理時に必須）</label>
          <textarea id="plan-${escapeHtml(item.id)}" class="af-textarea" rows="3" data-field="implementationPlan" placeholder="例：ホーム画面の◯◯を調整。既存テスト維持＋E2E追加。PR作成まで自動化。">${escapeHtml(item.implementationPlan || '')}</textarea>
        </div>
      </div>

      <div class="af-actions">
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:800;">
            優先度:
            <select class="af-select" style="width:auto;min-height:36px;" data-field="priority">
              ${COMMUNITY_FEEDBACK_PRIORITIES.map(
                (p) => `<option value="${p}" ${item.priority === p ? 'selected' : ''}>${p}</option>`
              ).join('')}
            </select>
          </label>
          <input class="af-input" style="width:220px;" type="text" data-field="rejectReason" placeholder="見送り理由メモ（任意）" value="${escapeHtml(item.rejectReason || '')}" />
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button type="button" class="af-btn af-btn-reject" data-action="af-reject" data-id="${escapeHtml(item.id)}" data-testid="af-reject-${escapeHtml(item.id)}" ${isBusy ? 'disabled' : ''}>見送る（拒否）</button>
          <button type="button" class="af-btn af-btn-approve" data-action="af-approve" data-id="${escapeHtml(item.id)}" data-testid="af-approve-${escapeHtml(item.id)}" ${isBusy ? 'disabled' : ''}>
            ${item.githubIssueNumber ? '方針を更新して受理維持' : '受理してGitHub Issue化・実装キューへ'}
          </button>
        </div>
      </div>
    </article>
  `;
}

function render() {
  if (!unlocked) {
    renderLockView();
    return;
  }

  const tabs = [
    { id: 'pending', label: `未確認 (${counts.pending || 0})` },
    { id: 'approved', label: `受理・実装待ち (${counts.approved || 0})` },
    { id: 'pr_opened', label: `PR作成済み (${counts.pr_opened || 0})` },
    { id: 'shipped', label: `反映済み (${counts.shipped || 0})` },
    { id: 'rejected', label: `見送り (${counts.rejected || 0})` },
    { id: 'all', label: `すべて (${counts.all || 0})` },
  ];

  rootEl.innerHTML = `
    <header class="af-header">
      <div>
        <h1>フィードバック管理・トリアージ（非公開）</h1>
        <p>受理＋実装方針の確定後のみ、匿名化サマリーで GitHub Issue 化＆自動PRキューへ連携されます。</p>
      </div>
      <div class="af-pills">
        <span class="af-pill ${integrations.turnstileConfigured ? 'is-ok' : 'is-warn'}">Turnstile: ${integrations.turnstileConfigured ? '有効' : '未設定（家族鍵のみ）'}</span>
        <span class="af-pill ${integrations.telegramConfigured ? 'is-ok' : 'is-warn'}">Telegram通知: ${integrations.telegramConfigured ? '有効' : '未設定'}</span>
        <span class="af-pill ${integrations.githubConfigured ? 'is-ok' : 'is-warn'}">GitHub即時起票: ${integrations.githubConfigured ? '有効' : 'ローカル同期モード'}</span>
        <a class="af-btn" href="/admin/metrics">匿名指標 →</a>
        <button type="button" class="af-btn" data-action="af-refresh">再読み込み</button>
        <button type="button" class="af-btn" data-action="af-logout">ロック</button>
      </div>
    </header>

    ${statusMessage ? `<div class="af-toast" role="status" data-testid="af-toast">${escapeHtml(statusMessage)}</div>` : ''}
    ${errorMessage ? `<div class="af-error" role="alert" data-testid="af-error">${escapeHtml(errorMessage)}</div>` : ''}

    <nav class="af-tabs" role="tablist" aria-label="ステータス絞り込み">
      ${tabs
        .map(
          (t) => `<button type="button" role="tab" class="af-tab ${activeFilter === t.id ? 'active' : ''}" data-action="af-filter" data-status="${t.id}" data-testid="af-tab-${t.id}">${escapeHtml(t.label)}</button>`
        )
        .join('')}
    </nav>

    <main data-testid="af-list">
      ${
        items.length === 0
          ? '<div class="af-card" style="text-align:center;color:#64748B;font-weight:700;">該当するフィードバックはありません。</div>'
          : items.map((it) => renderItemCard(it)).join('')
      }
    </main>
  `;

  rootEl.querySelector('[data-action="af-refresh"]')?.addEventListener('click', () => void fetchInbox());
  rootEl.querySelector('[data-action="af-logout"]')?.addEventListener('click', () => {
    adminKey = '';
    unlocked = false;
    try {
      window.sessionStorage?.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    render();
  });

  rootEl.querySelectorAll('[data-action="af-filter"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.status || 'pending';
      void fetchInbox();
    });
  });

  rootEl.querySelectorAll('[data-action="af-approve"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const card = btn.closest('[data-item-id]');
      const publicSummary = card?.querySelector('[data-field="publicSummary"]')?.value || '';
      const implementationPlan = card?.querySelector('[data-field="implementationPlan"]')?.value || '';
      const priority = card?.querySelector('[data-field="priority"]')?.value || 'P1';
      void submitTriage(id, {
        decision: 'approve',
        publicSummary,
        implementationPlan,
        priority,
        createGitHubIssue: true,
      });
    });
  });

  rootEl.querySelectorAll('[data-action="af-reject"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.id;
      const card = btn.closest('[data-item-id]');
      const rejectReason = card?.querySelector('[data-field="rejectReason"]')?.value || '';
      const priority = card?.querySelector('[data-field="priority"]')?.value || 'P1';
      void submitTriage(id, {
        decision: 'reject',
        rejectReason,
        priority,
        createGitHubIssue: false,
      });
    });
  });
}

async function boot() {
  const params = new URLSearchParams(window.location.search);
  const urlKey = (params.get('key') || '').trim();
  if (urlKey) {
    adminKey = urlKey;
    try {
      window.history.replaceState(null, '', window.location.pathname);
    } catch {
      // ignore
    }
  } else {
    try {
      adminKey = window.sessionStorage?.getItem(STORAGE_KEY) || '';
    } catch {
      adminKey = '';
    }
  }

  if (adminKey) {
    await fetchInbox();
  } else {
    render();
  }
}

void boot();
