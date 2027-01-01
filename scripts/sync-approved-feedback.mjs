#!/usr/bin/env node
/**
 * Syncs owner-approved community feedback items from the private FeedbackInboxDO
 * (`/api/admin/feedback?status=approved`) to GitHub Issues (using authenticated local `gh` CLI
 * for any approved items not yet linked to an Issue) and outputs a structured JSON work queue
 * ready for automated branch -> implement -> test -> EGM -> GitHub PR execution.
 *
 * Usage:
 *   ADMIN_TRIAGE_KEY=... node scripts/sync-approved-feedback.mjs [--base-url https://kazoku-kanjistep.kanjistep.workers.dev] [--sync-issues]
 *   ADMIN_TRIAGE_KEY=... node scripts/sync-approved-feedback.mjs --mark-pr <CFB-ID> --pr-url <https://github.com/.../pull/123>
 */

import { execFileSync } from 'node:child_process';
import {
  formatGitHubIssuePayload,
  isValidCommunityFeedbackId,
  isValidFeedbackStatus,
  isValidGitHubPrUrl,
  isValidGitHubRepo,
} from '../src/domain/communityFeedback.js';

const DEFAULT_BASE_URL = 'https://kazoku-kanjistep.kanjistep.workers.dev';
const DEFAULT_REPO = 'teruhisa/kazoku-kanjistep';

function parseArgs(argv) {
  const args = {
    baseUrl: process.env.FEEDBACK_ADMIN_URL || DEFAULT_BASE_URL,
    repo: process.env.GITHUB_FEEDBACK_REPO || DEFAULT_REPO,
    syncIssues: false,
    markPrId: '',
    prUrl: '',
    status: 'approved',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--base-url' && argv[i + 1]) args.baseUrl = argv[++i];
    else if (tok === '--repo' && argv[i + 1]) args.repo = argv[++i];
    else if (tok === '--sync-issues') args.syncIssues = true;
    else if (tok === '--mark-pr' && argv[i + 1]) args.markPrId = argv[++i];
    else if (tok === '--pr-url' && argv[i + 1]) args.prUrl = argv[++i];
    else if (tok === '--status' && argv[i + 1]) args.status = argv[++i];
  }
  return args;
}

function createIssueViaGhCli(repo, item) {
  const payload = formatGitHubIssuePayload(item);
  // Ensure required labels exist silently before creating the issue
  for (const label of payload.labels) {
    try {
      execFileSync('gh', ['label', 'create', label, '--repo', repo, '--force'], {
        stdio: 'ignore',
        timeout: 15_000,
      });
    } catch {
      // ignore if label already exists or cannot be created
    }
  }
  const ghArgs = [
    'issue',
    'create',
    '--repo',
    repo,
    '--title',
    payload.title,
    '--body',
    payload.body,
  ];
  for (const label of payload.labels) {
    ghArgs.push('--label', label);
  }
  const out = execFileSync('gh', ghArgs, { encoding: 'utf8', timeout: 20_000 }).trim();
  const match = out.match(/https:\/\/github\.com\/[^\s]+\/issues\/(\d+)/);
  if (!match) {
    throw new Error(`Unexpected gh issue create output: ${out}`);
  }
  return {
    issueUrl: match[0],
    issueNumber: Number(match[1]),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const adminKey = String(process.env.ADMIN_TRIAGE_KEY || '').trim();
  if (!adminKey) {
    console.error('Error: ADMIN_TRIAGE_KEY environment variable is required.');
    process.exit(1);
  }
  if (!isValidGitHubRepo(args.repo)) {
    console.error(`Invalid --repo value: ${args.repo}`);
    process.exit(1);
  }
  if (args.status !== 'all' && !isValidFeedbackStatus(args.status)) {
    console.error(`Invalid --status value: ${args.status}`);
    process.exit(1);
  }
  const baseUrl = args.baseUrl.replace(/\/+$/, '');

  if (args.markPrId) {
    if (!isValidCommunityFeedbackId(args.markPrId)) {
      console.error(`Invalid feedback ID: ${args.markPrId}`);
      process.exit(1);
    }
    if (!args.prUrl || !isValidGitHubPrUrl(args.prUrl)) {
      console.error('Error: --pr-url must be a valid GitHub PR URL (https://github.com/<owner>/<repo>/pull/<num>).');
      process.exit(1);
    }
    const res = await fetch(`${baseUrl}/api/admin/feedback/${encodeURIComponent(args.markPrId)}/status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': adminKey,
      },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        status: 'pr_opened',
        githubPrUrl: args.prUrl.trim(),
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      console.error('Failed to update feedback status:', data?.error || res.status);
      process.exit(1);
    }
    console.log(JSON.stringify({ ok: true, updated: data.item }, null, 2));
    return;
  }

  const listRes = await fetch(
    `${baseUrl}/api/admin/feedback?status=${encodeURIComponent(args.status)}`,
    {
      headers: { 'X-Admin-Key': adminKey },
      signal: AbortSignal.timeout(15_000),
    }
  );
  const listData = await listRes.json().catch(() => null);
  if (!listRes.ok || !listData?.ok) {
    console.error('Failed to fetch feedback queue:', listData?.error || listRes.status);
    process.exit(1);
  }

  const syncedItems = [];
  for (const item of listData.items || []) {
    let current = item;
    if (args.syncIssues && current.status === 'approved' && !current.githubIssueNumber) {
      const created = createIssueViaGhCli(args.repo, current);
      const updRes = await fetch(
        `${baseUrl}/api/admin/feedback/${encodeURIComponent(current.id)}/status`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Admin-Key': adminKey,
          },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            githubIssueNumber: created.issueNumber,
            githubIssueUrl: created.issueUrl,
          }),
        }
      );
      const updData = await updRes.json().catch(() => null);
      if (!updRes.ok || !updData?.item) {
        console.error(
          `Error: Created GitHub Issue #${created.issueNumber} (${created.issueUrl}) for ${current.id}, but failed to persist link back to ${baseUrl} (${updData?.error || updRes.status}).`
        );
        process.exit(1);
      }
      current = updData.item;
    }
    syncedItems.push(current);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        baseUrl,
        counts: listData.counts,
        queue: syncedItems,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
