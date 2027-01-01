# 他家庭フィードバック収集・トリアージ・自動PRワークフロー

## 全体フロー（案3＋案A：ハイブリッド非公開受信＆保護者認証）

1. **投稿（他家庭の保護者）**
   - 認証済みの **保護者専用ポータル（`/f/<familyId>/parent`）** 上部の「ご意見・ご要望」ボタンからのみ送信可能（お子さま学習画面・匿名トップページからは送信不可）。
   - 多層スパム防御：
     - 保護者鍵（`X-Parent-Key`）の暗号検証（`FamilySpaceDO`）
     - Cloudflare Turnstile（`TURNSTILE_SITEKEY` + `TURNSTILE_SECRET` 設定時に自動有効化）
     - 1家族3件/日・1IP5件/日のSQLiteレート制限（ハッシュ化保存・ゼロPII）
     - 24時間以内の同一文面重複ブロック＋ハニーポット
2. **即時通知＆非公開保存**
   - `FeedbackInboxDO`（SQLite Durable Object）に非公開保存（Public GitHub には未公開）。
   - `TELEGRAM_BOT_TOKEN` と `TELEGRAM_CHAT_ID` 設定時は Telegram へ即時通知。
3. **オーナーによる受理／拒否＋方針追記**
   - 非公開トリアージ画面（`/admin/feedback`）に `ADMIN_TRIAGE_KEY` でサインイン。
   - 公開用サマリー（個人情報マスク済み）を確認・編集し、**実装方針・細かい指示メモ** を記入して **「受理」** または **「見送り（拒否）」** を選択。
   - **受理したものだけ** が GitHub Issue（`community-feedback`, `triage:approved`）として起票される（拒否されたものは GitHub に一切公開されない）。
4. **自動インプリメント → EGM監査 → GitHub PR作成（マージ・公開は手動確認）**
   - ローカルの同期スクリプト（または Antigravity `/schedule` 定期実行）で受理済みキューを取得：
     ```bash
     ADMIN_TRIAGE_KEY="<your-key>" node scripts/sync-approved-feedback.mjs --sync-issues
     ```
   - 各受理済みアイテムについて（**1 PR = 1 専用ブランチ＋独立 `git worktree` 厳守**、`main` への直接コミット／プッシュ禁止）：
     1. `origin/main` から独立 worktree で `feedback/<id>` ブランチを作成（`git worktree add -b feedback/<id> ../jyouyou-kanji-learner-worktrees/<id> origin/main`）
     2. オーナーの `implementationPlan` に沿って実装
     3. `npm run lint:syntax && npm test && node --test test/e2e/multiFamilyE2E.test.js test/e2e/round7FeaturesE2E.test.js` 全合格
     4. `egm-codebase-details` 監査で `VERDICT: PASS` を確認
     5. 独立 Cloudflare Workers Preview をデプロイし、事前確認用 Preview URL を取得（`npm run build:cf-assets && npx wrangler preview --name <slug> --json` — 本番 Durable Objects・本番デプロイには一切影響なし）
     6. `gh pr create --base main --head feedback/<id>` で `Closes #<issueNumber>` と **Preview URL** 付き GitHub PR を作成（自動コメントにはループ防止のため `<!-- kazoku-kanjistep-bot -->` を付与）
     7. ステータスを `pr_opened` に更新し、一時 worktree を削除：
        ```bash
        ADMIN_TRIAGE_KEY="<your-key>" node scripts/sync-approved-feedback.mjs --mark-pr <CFB-ID> --pr-url <PR-URL>
        ```
5. **PRコメントによる修正依頼 ＆ 承認（マージ）→ 本番自動デプロイ**
   - **修正フィードバック**: オープン中の PR に通常コメントまたはインラインコメントを残すと、ローカルの **KanjiStep PR Review Watcher** が検知し、**同じ PR ブランチ**に修正をコミット・テスト＆EGM再監査・Preview再デプロイして返信します。
   - **承認・本番反映**: GitHub 上で **Merge pull request** をクリックするか、PR に `/merge`（または `/ship` / `/lgtm`）とコメントすると `main` へマージされ、GitHub Actions（`.github/workflows/deploy-production.yml`）が自動でテスト → `npm run build:cf-assets` → `wrangler deploy` → 該当 `CFB-*` の `shipped` 更新まで実行します。
   - **GitHub Actions シークレット（1回のみ設定）**:
     ```bash
     gh secret set CLOUDFLARE_API_TOKEN --repo teruhisa/kazoku-kanjistep
     gh secret set CLOUDFLARE_ACCOUNT_ID --repo teruhisa/kazoku-kanjistep
     gh secret set ADMIN_TRIAGE_KEY --repo teruhisa/kazoku-kanjistep
     ```

## ブランチ分離の強制（複数ワークフロー衝突防止）

- **ローカル Git フック（`.githooks/pre-commit`, `.githooks/pre-push`）**: `npm run hooks:install`（`git config core.hooksPath .githooks`）で有効化され、`main` への直接コミットおよび直接プッシュをブロックします。
- **リポジトリルール（`AGENTS.md`）**: 全エージェント／ローカルフィードバックパイプライン（`src/server/feedbackDispatcher.js`）に対し、独立ブランチ＋`git worktree` 経由での PR 作成を必須化しています。
- **GitHub `main` ルールセット**: `main` への直接プッシュをブロックし、PR 経由でのマージを必須化しています。

## Cloudflare Workers シークレット設定

```bash
# 必須：オーナー専用トリアージ画面 (/admin/feedback) の管理者キー
npx wrangler secret put ADMIN_TRIAGE_KEY

# 任意（推奨）：新着フィードバックのTelegram即時通知（両方設定すると有効化）
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID

# 任意（推奨）：受理クリック時の即時GitHub Issue作成（単一リポ issues:write のFine-grained PAT）
npx wrangler secret put GITHUB_FEEDBACK_TOKEN

# 任意（推奨）：Cloudflare Turnstile ボット防御（設定すると保護者モーダルに自動表示）
npx wrangler secret put TURNSTILE_SITEKEY
npx wrangler secret put TURNSTILE_SECRET
```
