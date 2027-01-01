#!/usr/bin/env node
/**
 * Detects unaddressed owner comments and review requests on open Pull Requests.
 *
 * Uses an HTML marker (`<!-- kazoku-kanjistep-bot -->`) on automated replies so
 * single-account repos (`teruhisa`) never enter comment loops.
 *
 * Usage:
 *   node scripts/check-pr-review-comments.mjs [--repo teruhisa/kazoku-kanjistep] [--owner teruhisa] [--exit-code]
 *
 * Exit codes (when --exit-code is passed):
 *   0  - One or more open PRs have unaddressed owner comments (/merge or revision feedback)
 *   10 - No actionable PR comments found (zero-token no-op for polling gate scripts)
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BOT_REPLY_MARKER = '<!-- kazoku-kanjistep-bot -->';

const DEFAULT_REPO = 'teruhisa/kazoku-kanjistep';
const DEFAULT_OWNER = 'teruhisa';

export function isBotMarkedBody(body) {
  return typeof body === 'string' && body.includes(BOT_REPLY_MARKER);
}

/**
 * Classifies an owner comment as either `merge` (accept & deploy) or `revise` (feedback/changes).
 */
export function classifyOwnerPrComment(body) {
  const text = String(body || '').trim();
  if (!text) return 'ignore';
  if (
    /^\s*(?:\/(?:merge|ship|lgtm|accept)\b|(?:lgtm|merge|ship(?:\s+it)?|approve(?:d)?)\s*[!.]?\s*$)/i.test(
      text
    )
  ) {
    return 'merge';
  }
  return 'revise';
}

function parseIsoMs(iso) {
  const ms = Date.parse(String(iso || ''));
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Extracts unaddressed owner comments/reviews on a single open PR.
 * Returns null if all owner comments have already been answered by a bot-marked reply.
 */
export function extractActionablePrComments({
  pr,
  issueComments = [],
  reviewComments = [],
  reviews = [],
  ownerLogin = DEFAULT_OWNER,
}) {
  const ownerLower = String(ownerLogin || '').toLowerCase();
  const entries = [];

  for (const c of issueComments || []) {
    const login = String(c?.user?.login || c?.author?.login || '').toLowerCase();
    const body = String(c?.body || '').trim();
    const createdAt = c?.created_at || c?.createdAt || '';
    if (!body || !createdAt) continue;
    entries.push({
      kind: 'issue_comment',
      id: c?.id ?? null,
      login,
      body,
      createdAt,
      createdMs: parseIsoMs(createdAt),
      isBot: isBotMarkedBody(body),
    });
  }

  for (const c of reviewComments || []) {
    const login = String(c?.user?.login || '').toLowerCase();
    const body = String(c?.body || '').trim();
    const createdAt = c?.created_at || '';
    if (!body || !createdAt) continue;
    entries.push({
      kind: 'inline_review_comment',
      id: c?.id ?? null,
      login,
      body,
      path: c?.path || '',
      line: c?.line ?? c?.original_line ?? null,
      createdAt,
      createdMs: parseIsoMs(createdAt),
      isBot: isBotMarkedBody(body),
    });
  }

  for (const r of reviews || []) {
    const login = String(r?.user?.login || '').toLowerCase();
    const body = String(r?.body || '').trim();
    const state = String(r?.state || '').toUpperCase();
    const createdAt = r?.submitted_at || '';
    if (!createdAt) continue;
    if (!body && state !== 'CHANGES_REQUESTED') continue;
    entries.push({
      kind: 'review',
      id: r?.id ?? null,
      login,
      state,
      body: body || `[${state}]`,
      createdAt,
      createdMs: parseIsoMs(createdAt),
      isBot: isBotMarkedBody(body),
    });
  }

  let latestBotMs = 0;
  for (const e of entries) {
    if (e.isBot && e.createdMs > latestBotMs) {
      latestBotMs = e.createdMs;
    }
  }

  const pendingHuman = entries
    .filter((e) => !e.isBot && e.login === ownerLower && e.createdMs > latestBotMs)
    .sort((a, b) => a.createdMs - b.createdMs);

  if (pendingHuman.length === 0) return null;

  const latest = pendingHuman[pendingHuman.length - 1];
  const latestAction = classifyOwnerPrComment(latest.body);
  const action = latestAction === 'merge' ? 'merge' : 'revise';

  return {
    number: Number(pr.number),
    title: String(pr.title || ''),
    headRefName: String(pr.headRefName || ''),
    url: String(pr.url || ''),
    action,
    latestCommentAt: latest.createdAt,
    comments: pendingHuman.map((c) => ({
      kind: c.kind,
      createdAt: c.createdAt,
      ...(c.path ? { path: c.path } : {}),
      ...(c.line ? { line: c.line } : {}),
      body: c.body,
    })),
  };
}

function ghJson(args) {
  const out = execFileSync('gh', args, { encoding: 'utf8', timeout: 20_000 }).trim();
  return out ? JSON.parse(out) : [];
}

function parseArgs(argv) {
  const args = { repo: DEFAULT_REPO, owner: DEFAULT_OWNER, exitCode: false };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--repo' && argv[i + 1]) args.repo = argv[++i];
    else if (tok === '--owner' && argv[i + 1]) args.owner = argv[++i];
    else if (tok === '--exit-code') args.exitCode = true;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const openPrs = ghJson([
    'pr',
    'list',
    '--repo',
    args.repo,
    '--state',
    'open',
    '--json',
    'number,title,headRefName,url',
  ]);

  const actionable = [];
  for (const pr of openPrs) {
    const issueComments = ghJson(['api', `repos/${args.repo}/issues/${pr.number}/comments`]);
    const reviewComments = ghJson(['api', `repos/${args.repo}/pulls/${pr.number}/comments`]);
    const reviews = ghJson(['api', `repos/${args.repo}/pulls/${pr.number}/reviews`]);
    const found = extractActionablePrComments({
      pr,
      issueComments,
      reviewComments,
      reviews,
      ownerLogin: args.owner,
    });
    if (found) actionable.push(found);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        repo: args.repo,
        owner: args.owner,
        openPrCount: openPrs.length,
        actionableCount: actionable.length,
        actionable,
      },
      null,
      2
    )
  );

  if (args.exitCode && actionable.length === 0) {
    process.exit(10);
  }
}

const isDirectRun =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(err?.message || err);
    process.exit(1);
  }
}
