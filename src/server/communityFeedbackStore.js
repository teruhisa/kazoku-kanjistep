/**
 * Single-responsibility local file persistence for Community Feedback (Node server parity
 * with Cloudflare Durable Object `FeedbackInboxDO`).
 *
 * Stores private submissions, daily per-IP rate limits (using SHA-256 IP hash), and owner
 * triage decisions atomically in `<dataDir>/community-feedback.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY,
  MAX_FEEDBACK_SUBMISSIONS_PER_IP_PER_DAY,
  generateCommunityFeedbackId,
  normalizeFeedbackForDedup,
  validateCommunityFeedbackSubmission,
  validateStatusUpdate,
  validateTriageDecision,
} from '../domain/communityFeedback.js';
import { sha256Hex } from '../domain/familySpace.js';

const MAX_STORED_ITEMS = 500;

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export class FileCommunityFeedbackStore {
  constructor(filePath) {
    this.filePath = filePath;
    const loaded = readJsonSafe(filePath);
    this.items = Array.isArray(loaded?.items) ? loaded.items : [];
    this.rateLimits =
      loaded?.rateLimits && typeof loaded.rateLimits === 'object' ? loaded.rateLimits : {};
    this.familyRateLimits =
      loaded?.familyRateLimits && typeof loaded.familyRateLimits === 'object'
        ? loaded.familyRateLimits
        : {};
    this.recentContentHashes =
      loaded?.recentContentHashes && typeof loaded.recentContentHashes === 'object'
        ? loaded.recentContentHashes
        : {};
  }

  _persist() {
    if (this.items.length > MAX_STORED_ITEMS) {
      this.items = this.items.slice(0, MAX_STORED_ITEMS);
    }
    // Prune stale daily rate limit keys older than 3 days
    const cutoff = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    for (const key of Object.keys(this.rateLimits)) {
      const day = key.split(':')[0];
      if (day < cutoff) delete this.rateLimits[key];
    }
    for (const key of Object.keys(this.familyRateLimits)) {
      const day = key.split(':')[0];
      if (day < cutoff) delete this.familyRateLimits[key];
    }
    const dedupCutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    for (const [hash, ts] of Object.entries(this.recentContentHashes)) {
      if (!Number.isFinite(ts) || ts < dedupCutoffMs) delete this.recentContentHashes[hash];
    }
    writeJsonAtomic(this.filePath, {
      items: this.items,
      rateLimits: this.rateLimits,
      familyRateLimits: this.familyRateLimits,
      recentContentHashes: this.recentContentHashes,
    });
  }

  async submit(rawBody, { clientIp = 'local', familyId = null, nowIso = new Date().toISOString() } = {}) {
    const validated = validateCommunityFeedbackSubmission(rawBody);
    if (!validated.ok) {
      return { ok: false, statusCode: validated.spam ? 202 : 400, spam: Boolean(validated.spam), error: validated.error };
    }

    const dayKey = String(nowIso).slice(0, 10);
    const ipHash = (await sha256Hex(`cf-fb-ip:${clientIp || 'unknown'}`)).slice(0, 24);
    const rateKey = `${dayKey}:${ipHash}`;
    const usedToday = Number(this.rateLimits[rateKey]) || 0;
    if (usedToday >= MAX_FEEDBACK_SUBMISSIONS_PER_IP_PER_DAY) {
      return {
        ok: false,
        statusCode: 429,
        error: '本日の送信上限（5件）に達しました。また明日お試しください。',
      };
    }

    let famRateKey = null;
    if (familyId) {
      const famHash = (await sha256Hex(`cf-fb-fam:${familyId}`)).slice(0, 24);
      famRateKey = `${dayKey}:${famHash}`;
      const famUsedToday = Number(this.familyRateLimits[famRateKey]) || 0;
      if (famUsedToday >= MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY) {
        return {
          ok: false,
          statusCode: 429,
          error: 'ご家族からの本日の送信上限（3件）に達しました。また明日お試しください。',
        };
      }
    }

    // 24-hour duplicate message protection (blocks double-submits & repeated spam)
    const nowMs = Date.parse(nowIso) || Date.now();
    const contentHash = (await sha256Hex(`cf-fb-msg:${normalizeFeedbackForDedup(validated.value.message)}`)).slice(0, 32);
    const prevTs = this.recentContentHashes[contentHash];
    if (Number.isFinite(prevTs) && nowMs - prevTs < 24 * 60 * 60 * 1000) {
      return {
        ok: false,
        statusCode: 409,
        error: '同じ内容のご意見がすでに送信されています。ありがとうございます！',
      };
    }

    this.rateLimits[rateKey] = usedToday + 1;
    if (famRateKey) {
      this.familyRateLimits[famRateKey] = (Number(this.familyRateLimits[famRateKey]) || 0) + 1;
    }
    this.recentContentHashes[contentHash] = nowMs;

    const item = {
      id: generateCommunityFeedbackId(nowIso),
      status: 'pending',
      category: validated.value.category,
      message: validated.value.message,
      publicSummary: validated.value.publicSummary,
      context: validated.value.context,
      implementationPlan: '',
      rejectReason: '',
      priority: 'P1',
      githubIssueNumber: null,
      githubIssueUrl: '',
      githubPrUrl: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.items.unshift(item);
    this._persist();
    return { ok: true, statusCode: 201, item };
  }

  list({ status = 'all' } = {}) {
    const counts = { all: this.items.length, pending: 0, approved: 0, rejected: 0, pr_opened: 0, shipped: 0 };
    for (const it of this.items) {
      if (Object.prototype.hasOwnProperty.call(counts, it.status)) {
        counts[it.status] += 1;
      }
    }
    const items =
      status && status !== 'all'
        ? this.items.filter((it) => it.status === status)
        : [...this.items];
    return { items, counts };
  }

  getById(id) {
    return this.items.find((it) => it.id === id) || null;
  }

  triage(id, rawBody, nowIso = new Date().toISOString()) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0) return { ok: false, statusCode: 404, error: '対象のフィードバックが見つかりません。' };

    const validated = validateTriageDecision(rawBody);
    if (!validated.ok) return { ok: false, statusCode: 400, error: validated.error };

    const current = this.items[idx];
    const nextStatus =
      validated.value.decision === 'approve'
        ? current.status === 'pr_opened' || current.status === 'shipped'
          ? current.status
          : 'approved'
        : 'rejected';
    const next = {
      ...current,
      status: nextStatus,
      priority: validated.value.priority,
      implementationPlan:
        validated.value.decision === 'approve'
          ? validated.value.implementationPlan
          : current.implementationPlan,
      publicSummary: validated.value.publicSummary || current.publicSummary,
      rejectReason:
        validated.value.decision === 'reject'
          ? validated.value.rejectReason
          : '',
      updatedAt: nowIso,
    };
    this.items[idx] = next;
    this._persist();
    return { ok: true, statusCode: 200, item: next, createGitHubIssue: validated.value.createGitHubIssue };
  }

  updateStatus(id, rawBody, nowIso = new Date().toISOString()) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0) return { ok: false, statusCode: 404, error: '対象のフィードバックが見つかりません。' };

    const validated = validateStatusUpdate(rawBody);
    if (!validated.ok) return { ok: false, statusCode: 400, error: validated.error };

    const current = this.items[idx];
    const next = {
      ...current,
      ...(validated.value.status !== undefined ? { status: validated.value.status } : {}),
      ...(validated.value.githubIssueNumber !== undefined
        ? { githubIssueNumber: validated.value.githubIssueNumber }
        : {}),
      ...(validated.value.githubIssueUrl !== undefined
        ? { githubIssueUrl: validated.value.githubIssueUrl }
        : {}),
      ...(validated.value.githubPrUrl !== undefined
        ? { githubPrUrl: validated.value.githubPrUrl }
        : {}),
      updatedAt: nowIso,
    };
    this.items[idx] = next;
    this._persist();
    return { ok: true, statusCode: 200, item: next };
  }
}
