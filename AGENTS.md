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
   - Include the resulting Preview URL prominently in the PR description (or PR comment). Note that Preview URLs are public by default unless Cloudflare Access is configured.
