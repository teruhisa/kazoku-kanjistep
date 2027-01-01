# Repository Workflow Rules (`kazoku-kanjistep`)

## Branch & Worktree Isolation (Mandatory)

To prevent concurrent manual sessions, local feedback workers, and scheduled automations from colliding:

1. **Never commit or push directly to `main`.** Every task, fix, or feedback item must live on its own dedicated branch (`feat/<topic>`, `fix/<topic>`, `feedback/<id>`, `chore/<topic>`) branched from `origin/main`, and enter `main` via a Pull Request.
2. **Use an isolated `git worktree` when working concurrently or in any automated workflow:**
   ```bash
   git fetch origin main
   git worktree add -b <type>/<topic> ../jyouyou-kanji-learner-worktrees/<topic> origin/main
   ```
   Perform all edits, tests, and commits inside that worktree, open one PR per branch (`gh pr create --base main --head <type>/<topic>`), and remove the temporary worktree afterward (`git worktree remove --force ../jyouyou-kanji-learner-worktrees/<topic>`).
3. **Never touch unrelated uncommitted changes** in the primary checkout (`/Users/teruhisa/Documents/jyouyou-kanji-learner`).
4. **Enforcement:**
   - Local git hooks in `.githooks/` (`pre-commit` and `pre-push`, activated via `npm run hooks:install`) block direct commits and pushes to `main`.
   - GitHub branch rules on `main` require Pull Requests before merging.
5. **Verification & Live Preview URL before opening a PR:**
   - Run `npm run lint:syntax && npm test` (plus targeted E2E tests for UI/API changes) inside the branch worktree.
   - Deploy an isolated Cloudflare Workers Preview from the branch worktree so the reviewer can test changes live before merging (never touching production Durable Objects or production deployment):
     ```bash
     npm run build:cf-assets
     npx wrangler preview --name <branch-slug> --json
     ```
   - Include the resulting Preview URL prominently in the PR description (or PR comment) using a direct deep-link (`/?review=parent&tab=...&grade=...&kanji=...`) so the owner can test with a safe read-only prod snapshot clone. Note that Preview URLs are public by default unless Cloudflare Access is configured.
6. **Post-Merge Production Deployment (Mandatory):**
   - Merging any PR into `main` automatically triggers `.github/workflows/deploy-production.yml` (`npm run lint:syntax && npm test && npm run build:cf-assets && npx wrangler deploy`) and marks linked `CFB-*` feedback items as `shipped`.
   - Whenever an agent merges a PR manually in a session (e.g., if GitHub Actions `CLOUDFLARE_API_TOKEN` is not yet configured or when deploying manually), ALWAYS deploy `origin/main` to Cloudflare Workers right after merge from a clean detached worktree (`npm run build:cf-assets && npx wrangler deploy`) and mark any linked `CFB-*` items as `shipped`.
7. **PR Review Comment Loop:**
   - The owner (`teruhisa`) can leave regular or inline comments on any open PR to request adjustments, or comment `/merge` (or `/ship` / `/lgtm`) to accept and merge.
   - Any automated PR comment posted by a workflow or agent MUST include `<!-- kazoku-kanjistep-bot -->` so `scripts/check-pr-review-comments.mjs` distinguishes owner comments from automated replies.
