<div align="center">

![かぞく×かんじステップ ヒーローバナー](docs/assets/hero-banner.jpg)

# かぞく×かんじステップ (`kazoku-kanjistep`)

**小学1〜6年生（1,026字）から中学・高校の常用漢字（2,136字へ順次拡張）まで。**
**お子さまの iPad（Apple Pencil）と保護者のスマホをクラウドで自動同期する、無料・登録不要の漢字学習 Web アプリ。**

[![公開アプリをひらく](https://img.shields.io/badge/今すぐ使う-Cloudflare%20Workers-2563EB?style=for-the-badge&logo=cloudflare&logoColor=white)](https://kazoku-kanjistep.kanjistep.workers.dev/)
[![外部ランタイム依存ゼロ](https://img.shields.io/badge/外部ランタイム依存-0個-16A34A?style=for-the-badge)](#アーキテクチャ)
[![テスト全件パス](https://img.shields.io/badge/自動テスト-199%2B%20PASS-0284C7?style=for-the-badge)](#テスト検証コマンド)
[![MIT License](https://img.shields.io/badge/License-MIT-64748B?style=for-the-badge)](#ライセンス出典)

🔗 **公開 URL**: https://kazoku-kanjistep.kanjistep.workers.dev/

</div>

---

## 特長ハイライト

<table>
  <tr>
    <td width="33%" valign="top" align="center">
      <strong>小1〜小6・常用漢字ステップアップ</strong><br/><br/>
      <img src="docs/assets/feature-curriculum.svg" alt="小1〜小6・常用漢字ステップアップ" width="100%" /><br/><br/>
      <p align="left">文部科学省 2020年度版「学年別漢字配当表」（全1,026字）に準拠し、今後は中学・高校の常用漢字 2,136字へ順次拡張予定。未習漢字だけのふりがな・英語ヒント・下の学年の復習ミックスに対応しています。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <strong>iPad 手書き ＆ 読み上げ</strong><br/><br/>
      <img src="docs/assets/feature-handwriting.svg" alt="iPad手書き＆読み上げ" width="100%" /><br/><br/>
      <p align="left">Apple Pencil 対応の 4×4 点線ます目キャンバスと KanjiVG 準拠の書き順アニメーションを搭載。読み問題では対象漢字を「まるまる」と声で読み上げるため、文頭の問題でも自然に聞き取れます。</p>
    </td>
    <td width="33%" valign="top" align="center">
      <strong>親子の端末をクラウド同期</strong><br/><br/>
      <img src="docs/assets/feature-cloud-sync.svg" alt="親子の端末をクラウド同期" width="100%" /><br/><br/>
      <p align="left">ご家庭ごとに独立した Cloudflare Durable Object（SQLite）へ自動同期。本名やメールアドレスの登録は不要で、自動発行のひらがな名と QR コードから iPad と保護者スマホをすぐ連携できます。</p>
    </td>
  </tr>
</table>

---

## プライバシー重視の複数家庭アーキテクチャ

アカウント登録や本名の入力を一切求めない **ゼロ個人情報（Zero-PII）設計** です。ワンタップで 16 文字の推測不可能な家族 ID（`31^16 ≒ 7.2×10^23` 通り）と、かわいいひらがな名（例：`ぽかぽか・うさぎ`）を自動発行します。

```mermaid
flowchart LR
  Landing["トップページ<br/>QR・専用URLを自動発行"] --> DO[("FamilySpaceDO<br/>ご家庭専用 SQLite<br/>(Cloudflare Durable Object)")]
  Kid["こども用 iPad<br/>/f/&lt;家族ID&gt;/kid<br/>保護者の設定は非表示"] <-->|"学習記録・設定を<br/>楽観ロック同期"| DO
  Parent["保護者専用ポータル<br/>/f/&lt;家族ID&gt;/parent?k=...<br/>24文字キー保護・QRスキャン対応"] <-->|"進捗確認・ごほうび承認<br/>学年・マスコット設定"| DO
```

- **保護者ポータル分離＆保護**: お子さまの学習画面には保護者の設定や管理リンクを一切表示せず、保護者専用ポータルは SHA-256 ハッシュ検証＋`Referrer-Policy: no-referrer` で保護しています。
- **検索エンジン非公開保護**: 各家庭の専用 URL（`/f/*`）には `noindex, nofollow` と `robots.txt` の `Disallow: /f/` を適用し、外部検索に露出しないよう設計しています。

---

## 主な機能一覧

| カテゴリ | 機能詳細 |
|---|---|
| **読みモード** | 文章形式出題 / 学年別自動ふりがな（`<ruby>`）/ 4択・ひらがな・ローマ字入力 / 「まるまる」差し替え音声読み上げ / バイリンガル向け英語ヒント |
| **書きモード** | 熟語・文脈出題 / Apple Pencil 4×4 点線ます目キャンバス / Pencil 専用パームリジェクション / 右きき・左きき切替 / KanjiVG 書き順アニメーション＆なぞり練習 |
| **復習＆継続設計** | ミス・ヒント・スキップ項目の自動「ふくしゅう」リスト化 / 読み書き分離＆交互出題セッション / 1日上限回数管理 / 連続学習カレンダー |
| **ごほうび＆マスコット** | 学習完了コイン＆はなまるスタンプ / ご家庭オリジナルごほうび登録 / ぽっちゃりねこ **「もこ」** ＆ 赤白コーギー **「こむぎ」** の待機＆応援アニメーション |
| **保護者専用ポータル** | 全1,026字 必修漢字マップ（音読み・訓読み・書き別の習得＆にがてカルテ）/ ごほうび交換承認 / 学習カレンダー / 学年・復習ミックス・マスコット設定 / **iPad 連携 QR 表示＆カメラ QR スキャン** |

---

## ロードマップ

- [x] **小学1〜6年生（教育漢字 1,026字）** — 読み・書き・書き順・英語ヒント・復習ミックス
- [x] **保護者専用ポータル ＆ 音訓別習得カルテ** — ごほうび交換・カレンダー・設定の完全分離
- [x] **複数家庭クラウド公開（Cloudflare Workers + SQLite Durable Objects）** — QRコード連携・ゼロ個人情報設計
- [ ] **中学・高校の常用漢字（全2,136字）** — 漢検・中学／高校ステップへのカリキュラム拡張

---

## クイックスタート

### ローカルで動かす（Node.js 20+・`npm install` 不要）

```bash
git clone https://github.com/teruhisa/kazoku-kanjistep.git
cd kazoku-kanjistep
npm start
```

| 画面 | ローカル URL |
|---|---|
| 複数家庭ランディングページ（QR生成） | `http://127.0.0.1:3456/landing` |
| こども学習画面（ローカル単独モード） | `http://127.0.0.1:3456/` |
| 保護者専用ポータル（ローカル単独モード） | `http://127.0.0.1:3456/parent` |

### Cloudflare Workers へデプロイ

```bash
npm run build:cf-assets
npx wrangler deploy
```

### テスト・検証コマンド

```bash
npm run lint:syntax   # サーバー・Worker・ドメイン・クライアント全ファイルの構文チェック
npm test              # 単体テスト ＆ HTTP/SDUI 契約テスト（199件）
npm run test:e2e      # ヘッドレス Chrome によるブラウザ E2E テスト
npm run build:data    # 文科省 2020年度 1,026字配当表 ＆ KanjiVG データの再検証
```

---

## アーキテクチャ

外部ランタイム依存ライブラリを一切使わない単一責務（SRP）構成で、ブラウザ・Node.js・Cloudflare Workers のすべてで同一の純粋ドメインロジックが動作します。

- [`src/domain/`](src/domain/) — 純粋ドメインモジュール（カリキュラム・ふりがな解析・復習エンジン・手書きストローク採点・セッション管理・SDUI プレゼンター・ISO/IEC 18004 QR 生成・家族スペース管理）
- [`src/worker/index.js`](src/worker/index.js) — Cloudflare Workers エントリポイント ＆ SQLite Durable Object（`FamilySpaceDO`）
- [`src/server/`](src/server/) — ローカル開発・テスト用のゼロ依存 Node.js HTTP サーバー
- [`public/`](public/) — SDUI こども学習画面（`app.js`）、保護者専用ポータル（`parentPortal.js`）、ランディングページ（`landing.js`）、4×4 手書きキャンバス（`canvasPad.js`）、書き順アニメーター（`strokeAnimator.js`）、読み上げプレイヤー（`audioPlayer.js`）、カメラ QR スキャナー（`qrScanner.js`）
- [`docs/assets/`](docs/assets/) — README 用ベクターグラフィックアセット

---

## ライセンス・出典

- **ソースコード**: MIT License
- **漢字書き順データ**: [KanjiVG](https://kanjivg.tagaini.net/)（CC BY-SA 3.0）
- **学年別漢字配当表**: 文部科学省 2020年度版 小学校学習指導要領（全1,026字）
