/**
 * Single-responsibility domain module: Community Feedback validation, PII scrubbing,
 * triage transitions, GitHub Issue formatting, and Telegram alert formatting.
 *
 * Shared across Node (`src/server/*`), Cloudflare Workers (`src/worker/*`),
 * and browser clients (`public/js/*`) with zero external dependencies.
 */

export const COMMUNITY_FEEDBACK_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'usability', labelJa: '使いやすさ改善', labelEn: 'Usability', ghLabel: 'cat:usability' }),
  Object.freeze({ id: 'bug', labelJa: '不具合の報告', labelEn: 'Bug Report', ghLabel: 'cat:bug' }),
  Object.freeze({ id: 'feature', labelJa: '新機能のアイデア', labelEn: 'Feature Idea', ghLabel: 'cat:feature' }),
  Object.freeze({ id: 'kanji', labelJa: '漢字・読みの誤り', labelEn: 'Kanji Content', ghLabel: 'cat:kanji' }),
]);

export const COMMUNITY_FEEDBACK_STATUSES = Object.freeze([
  'pending',
  'approved',
  'rejected',
  'pr_opened',
  'shipped',
]);

export const COMMUNITY_FEEDBACK_PRIORITIES = Object.freeze(['P0', 'P1', 'P2']);

export const PARENT_PORTAL_TABS = Object.freeze([
  'settings',
  'progress',
  'roster',
  'kanji',
  'rewards',
  'calendar',
  'devices',
]);

const PARENT_PORTAL_TAB_SET = new Set(PARENT_PORTAL_TABS);

export function isValidParentPortalTab(raw) {
  return typeof raw === 'string' && PARENT_PORTAL_TAB_SET.has(raw);
}

export function sanitizeSingleKanjiParam(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const chars = Array.from(trimmed);
  if (chars.length !== 1) return '';
  return /^[\u3400-\u9fff\uf900-\ufaff々〆〇]$/u.test(chars[0]) ? chars[0] : '';
}

export const MAX_FEEDBACK_MESSAGE_LENGTH = 500;
export const MIN_FEEDBACK_MESSAGE_LENGTH = 4;
export const MAX_IMPLEMENTATION_PLAN_LENGTH = 2000;
export const MAX_PUBLIC_SUMMARY_LENGTH = 500;
export const MAX_REJECT_REASON_LENGTH = 500;
export const MAX_FEEDBACK_SUBMISSIONS_PER_IP_PER_DAY = 5;
export const MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY = 3;
export const TURNSTILE_FEEDBACK_ACTION = 'community_feedback';

const CATEGORIES_BY_ID = new Map(COMMUNITY_FEEDBACK_CATEGORIES.map((c) => [c.id, c]));
const STATUS_SET = new Set(COMMUNITY_FEEDBACK_STATUSES);
const PRIORITY_SET = new Set(COMMUNITY_FEEDBACK_PRIORITIES);

export function isValidFeedbackCategory(raw) {
  return typeof raw === 'string' && CATEGORIES_BY_ID.has(raw);
}

export function getFeedbackCategoryMeta(id) {
  return CATEGORIES_BY_ID.get(id) || COMMUNITY_FEEDBACK_CATEGORIES[0];
}

export function isValidFeedbackStatus(raw) {
  return typeof raw === 'string' && STATUS_SET.has(raw);
}

export function isValidFeedbackPriority(raw) {
  return typeof raw === 'string' && PRIORITY_SET.has(raw);
}

export function isValidCommunityFeedbackId(raw) {
  return typeof raw === 'string' && /^CFB-\d{8}-[0-9a-f]{6}$/.test(raw);
}

export function isValidGitHubRepo(raw) {
  return typeof raw === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw.trim());
}

export function isValidGitHubIssueUrl(raw) {
  return (
    typeof raw === 'string' &&
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/\d+$/.test(raw.trim())
  );
}

export function isValidGitHubPrUrl(raw) {
  return (
    typeof raw === 'string' &&
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(raw.trim())
  );
}

export function generateCommunityFeedbackId(nowIso = new Date().toISOString()) {
  const datePart = String(nowIso).slice(0, 10).replace(/-/g, '') || '20260101';
  const bytes = new Uint8Array(3);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `CFB-${datePart}-${hex}`;
}

export function normalizeFeedbackForDedup(message) {
  return String(message || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Redacts obvious accidental PII (emails, phone numbers, URLs with query tokens)
 * before posting sanitized summaries to public GitHub Issues.
 */
export function scrubPotentialPii(text) {
  if (typeof text !== 'string') return '';
  let out = text.trim();
  // Email addresses
  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[メール非公開]');
  // Family secret tokens (?k=...) or /f/<16-char-code>
  out = out.replace(/([?&]k=)[A-Za-z0-9_-]{8,}/gi, '$1[非公開]');
  out = out.replace(/(\/f\/)[A-Za-z0-9_-]{8,}/gi, '$1[家族コード非公開]');
  // Japanese / international phone-like digit sequences (10-13 digits with optional dashes/spaces)
  out = out.replace(/(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{2,4}\)?[-.\s]?){2}\d{3,4}/g, (match) => {
    const digits = match.replace(/\D/g, '');
    return digits.length >= 10 && digits.length <= 13 ? '[電話番号非公開]' : match;
  });
  return out;
}

function sanitizeOptionalContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { sourcePage: 'unknown', tab: '', grade: null, kanji: '', deviceHint: '' };
  }
  const allowedSources = new Set(['parent', 'landing', 'kid', 'unknown']);
  const sourcePage =
    typeof raw.sourcePage === 'string' && allowedSources.has(raw.sourcePage)
      ? raw.sourcePage
      : 'unknown';
  const tab = sourcePage === 'parent' && isValidParentPortalTab(raw.tab) ? raw.tab : '';
  const gradeNum = Number(raw.grade);
  const grade = Number.isInteger(gradeNum) && gradeNum >= 1 && gradeNum <= 6 ? gradeNum : null;
  const kanji = sanitizeSingleKanjiParam(raw.kanji);
  const deviceHint =
    typeof raw.deviceHint === 'string'
      ? raw.deviceHint.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 48)
      : '';
  return { sourcePage, tab, grade, kanji, deviceHint };
}

/**
 * Safely parses PR preview deep-link query parameters (`?review=parent&tab=kanji&grade=3&kanji=学`).
 */
export function parseReviewTargetFromSearch(search = '') {
  const params = new URLSearchParams(typeof search === 'string' ? search : '');
  const rawReview = (params.get('review') || '').trim().toLowerCase();
  const review = rawReview === 'parent' || rawReview === 'kid' ? rawReview : '';
  const rawTab = (params.get('tab') || '').trim().toLowerCase();
  const tab = isValidParentPortalTab(rawTab) ? rawTab : '';
  const gradeNum = Number(params.get('grade'));
  const grade = Number.isInteger(gradeNum) && gradeNum >= 1 && gradeNum <= 6 ? gradeNum : null;
  const kanji = sanitizeSingleKanjiParam(params.get('kanji') || '');
  return { review, tab, grade, kanji };
}

/**
 * Builds a direct deep-link URL to the exact page/tab/grade/kanji where feedback was submitted.
 * When `familyId` is omitted, produces a zero-PII landing review URL safe for public GitHub PRs.
 */
export function buildPreviewReviewUrl(previewOrigin, context = {}, { familyId = null } = {}) {
  const baseOrigin = String(previewOrigin || '').replace(/\/+$/, '');
  const sourcePage =
    context?.review === 'parent' || context?.review === 'kid'
      ? context.review
      : context?.sourcePage === 'kid'
        ? 'kid'
        : context?.sourcePage === 'parent'
          ? 'parent'
          : context?.sourcePage === 'landing'
            ? 'landing'
            : 'parent';
  const tab = sourcePage === 'parent' && isValidParentPortalTab(context?.tab) ? context.tab : '';
  const gradeNum = Number(context?.grade);
  const grade = Number.isInteger(gradeNum) && gradeNum >= 1 && gradeNum <= 6 ? gradeNum : null;
  const kanji = sanitizeSingleKanjiParam(context?.kanji);

  if (sourcePage === 'landing') {
    return `${baseOrigin}/`;
  }

  const query = new URLSearchParams();
  if (familyId) {
    if (tab) query.set('tab', tab);
    if (grade) query.set('grade', String(grade));
    if (kanji) query.set('kanji', kanji);
    const qs = query.toString();
    const rolePath = sourcePage === 'kid' ? 'kid' : 'parent';
    return `${baseOrigin}/f/${encodeURIComponent(familyId)}/${rolePath}${qs ? `?${qs}` : ''}`;
  }

  query.set('review', sourcePage);
  if (tab) query.set('tab', tab);
  if (grade) query.set('grade', String(grade));
  if (kanji) query.set('kanji', kanji);
  return `${baseOrigin}/?${query.toString()}`;
}

/**
 * Validates an incoming public submission from a family user.
 * Enforces honeypot, category allowlist, message length bounds, and zero-PII context.
 */
export function validateCommunityFeedbackSubmission(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '送信データの形式が正しくありません。' };
  }
  // Honeypot field: must remain empty for legitimate human submissions
  if (typeof raw.website === 'string' && raw.website.trim().length > 0) {
    return { ok: false, spam: true, error: '送信を処理できませんでした。' };
  }
  const category = typeof raw.category === 'string' ? raw.category.trim() : '';
  if (!isValidFeedbackCategory(category)) {
    return { ok: false, error: 'カテゴリを選択してください。' };
  }
  const rawMessage = typeof raw.message === 'string' ? raw.message.replace(/\r\n/g, '\n').trim() : '';
  if (rawMessage.length < MIN_FEEDBACK_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: `ご意見は ${MIN_FEEDBACK_MESSAGE_LENGTH}文字以上で入力してください。`,
    };
  }
  if (rawMessage.length > MAX_FEEDBACK_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: `ご意見は ${MAX_FEEDBACK_MESSAGE_LENGTH}文字以内で入力してください。`,
    };
  }
  const includeContext = raw.includeContext !== false;
  const context = includeContext
    ? sanitizeOptionalContext(raw.context)
    : { sourcePage: 'omitted', tab: '', grade: null, kanji: '', deviceHint: '' };

  return {
    ok: true,
    value: {
      category,
      message: rawMessage,
      publicSummary: scrubPotentialPii(rawMessage).slice(0, MAX_PUBLIC_SUMMARY_LENGTH),
      context,
    },
  };
}

/**
 * Validates an owner triage decision (`approve` or `reject`).
 */
export function validateTriageDecision(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'トリアージデータの形式が正しくありません。' };
  }
  const decision = typeof raw.decision === 'string' ? raw.decision.trim() : '';
  if (decision !== 'approve' && decision !== 'reject') {
    return { ok: false, error: 'decision は approve または reject を指定してください。' };
  }

  const priority = isValidFeedbackPriority(raw.priority) ? raw.priority : 'P1';
  const implementationPlan =
    typeof raw.implementationPlan === 'string'
      ? raw.implementationPlan.replace(/\r\n/g, '\n').trim().slice(0, MAX_IMPLEMENTATION_PLAN_LENGTH)
      : '';
  const publicSummary =
    typeof raw.publicSummary === 'string'
      ? scrubPotentialPii(raw.publicSummary.replace(/\r\n/g, '\n')).slice(0, MAX_PUBLIC_SUMMARY_LENGTH)
      : '';
  const rejectReason =
    typeof raw.rejectReason === 'string'
      ? raw.rejectReason.replace(/\r\n/g, '\n').trim().slice(0, MAX_REJECT_REASON_LENGTH)
      : '';
  const createGitHubIssue = raw.createGitHubIssue !== false;

  if (decision === 'approve' && implementationPlan.length < 2) {
    return {
      ok: false,
      error: '受理する場合は、実装方針・指示メモを入力してください。',
    };
  }

  return {
    ok: true,
    value: {
      decision,
      priority,
      implementationPlan,
      publicSummary,
      rejectReason,
      createGitHubIssue,
    },
  };
}

export function validateStatusUpdate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'ステータス更新データが不正です。' };
  }
  const out = {};
  if (raw.status !== undefined) {
    if (!isValidFeedbackStatus(raw.status)) {
      return { ok: false, error: '無効なステータスです。' };
    }
    out.status = raw.status;
  }
  if (raw.githubIssueNumber !== undefined && raw.githubIssueNumber !== null) {
    const n = Number(raw.githubIssueNumber);
    if (!Number.isInteger(n) || n <= 0) {
      return { ok: false, error: 'githubIssueNumber は正の整数を指定してください。' };
    }
    out.githubIssueNumber = n;
  }
  if (raw.githubIssueUrl !== undefined) {
    const u = String(raw.githubIssueUrl || '').trim();
    if (u && !isValidGitHubIssueUrl(u)) {
      return { ok: false, error: 'githubIssueUrl の形式が不正です。' };
    }
    out.githubIssueUrl = u;
  }
  if (raw.githubPrUrl !== undefined) {
    const u = String(raw.githubPrUrl || '').trim();
    if (u && !isValidGitHubPrUrl(u)) {
      return { ok: false, error: 'githubPrUrl の形式が不正です。' };
    }
    out.githubPrUrl = u;
  }
  return { ok: true, value: out };
}

/**
 * Formats an APPROVED, sanitized community feedback item into a clean GitHub Issue payload.
 * Never posts raw un-scrubbed user text.
 */
export function formatGitHubIssuePayload(item) {
  const cat = getFeedbackCategoryMeta(item.category);
  const safeSummary = scrubPotentialPii(item.publicSummary || item.message || '').slice(
    0,
    MAX_PUBLIC_SUMMARY_LENGTH
  );
  const safePlan = scrubPotentialPii(item.implementationPlan || '');
  const firstLine = safeSummary.split('\n')[0].trim().slice(0, 64) || 'フィードバック対応';
  const title = `[Feedback][${cat.labelJa}] ${firstLine}`;

  const ctx = item.context || {};
  const ctxParts = [];
  if (ctx.sourcePage && ctx.sourcePage !== 'omitted' && ctx.sourcePage !== 'unknown') {
    const pageLabel =
      ctx.sourcePage === 'parent'
        ? '保護者専用ポータル'
        : ctx.sourcePage === 'landing'
          ? 'ランディングページ'
          : ctx.sourcePage === 'kid'
            ? 'こども学習画面'
            : ctx.sourcePage;
    ctxParts.push(`画面: ${pageLabel}${ctx.tab ? ` (${ctx.tab})` : ''}`);
  }
  if (ctx.grade) ctxParts.push(`学年: 小学${ctx.grade}年生`);
  if (ctx.kanji) ctxParts.push(`漢字: ${ctx.kanji}`);
  if (ctx.deviceHint) ctxParts.push(`端末: ${ctx.deviceHint}`);
  const reviewQuery =
    ctx.sourcePage && ctx.sourcePage !== 'omitted' && ctx.sourcePage !== 'unknown'
      ? buildPreviewReviewUrl('', ctx).replace(/^\//, '')
      : '';

  const body = [
    `## ユーザーフィードバック概要（受理済み・匿名化済み）`,
    `- **ID**: \`${item.id}\``,
    `- **カテゴリ**: ${cat.labelJa}`,
    `- **優先度**: ${item.priority || 'P1'}`,
    ...(ctxParts.length > 0 ? [`- **環境メタ情報**: ${ctxParts.join(' / ')}`] : []),
    ...(reviewQuery ? [`- **対象画面パス**: \`/${reviewQuery}\``] : []),
    '',
    '### 要望内容',
    safeSummary,
    '',
    '### オーナー実装方針',
    safePlan || '（方針メモ未記入）',
    '',
    '---',
    '_Created via かぞく×かんじステップ Private Feedback Triage Console (zero-PII sanitized)._',
  ].join('\n');

  return {
    title,
    body,
    labels: ['community-feedback', 'triage:approved', cat.ghLabel, `priority:${item.priority || 'P1'}`],
  };
}

/**
 * Formats a concise Telegram notification for a newly received private feedback item.
 */
export function formatTelegramNotificationText(item, triageUrl = '') {
  const cat = getFeedbackCategoryMeta(item.category);
  const safeText = scrubPotentialPii(item.publicSummary || item.message || '');
  const excerpt = safeText.slice(0, 180);
  const ctx = item.context || {};
  const meta = [
    ctx.grade ? `小${ctx.grade}` : null,
    ctx.kanji ? `漢字「${ctx.kanji}」` : null,
    ctx.deviceHint || null,
    ctx.sourcePage === 'parent'
      ? `保護者ポータル${ctx.tab ? `(${ctx.tab})` : ''}`
      : ctx.sourcePage === 'landing'
        ? 'トップ'
        : ctx.sourcePage === 'kid'
          ? 'こども画面'
          : null,
  ]
    .filter(Boolean)
    .join(' / ');

  const lines = [
    `📬 新しいフィードバックが届きました（${cat.labelJa}）`,
    `ID: ${item.id}`,
    ...(meta ? [`環境: ${meta}`] : []),
    '',
    `「${excerpt}${safeText.length > 180 ? '…' : ''}」`,
  ];
  if (triageUrl) {
    lines.push('', `トリアージ画面: ${triageUrl}`);
  }
  return lines.join('\n');
}
