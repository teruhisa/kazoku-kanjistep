# かぞく×かんじステップ (Kazoku × KanjiStep)

[![Live on Cloudflare Workers](https://img.shields.io/badge/Live-Cloudflare%20Workers-F38020?logo=cloudflare)](https://jyouyou-kanji-learner.teruhisa-kanji.workers.dev/)
[![Zero Dependencies](https://img.shields.io/badge/Runtime%20Dependencies-0-16A34A)](#architecture)

A zero-dependency, family-synced Japanese **Jōyō Kanji** reading & writing web app built for kids on iPad (Apple Pencil) and parents on mobile/desktop.

- **Current Curriculum**: Official **2020 MEXT Gakunenbetsu Kanji Haitōhyō (1,026 Elementary Kanji, Grades 1–6)** with contextual reading & writing sentences, spiral lower-grade review mixing, and On-yomi / Kun-yomi / Writing mastery tracking.
- **Roadmap**: Expanding step-by-step from Elementary (1,026 kanji) into **Junior High & High School Jōyō Kanji (all 2,136 characters)**.
- **Live Cloud App**: https://jyouyou-kanji-learner.teruhisa-kanji.workers.dev/

---

## Key Features

- **Multi-Family Cloud Spaces & QR Pairing (No Sign-Up Required)**:
  - Landing page generates an isolated per-family space backed by its own **Cloudflare SQLite Durable Object** (`FamilySpaceDO`) with **Kid iPad URL + QR code** and key-protected **Parent Portal URL + QR code**.
  - Parent Portal includes an **iPad Pairing & QR/URL Scanner** tab to share or scan family QR codes across devices.
- **Reading Mode (Sentence Format + Grade-Aware Furigana + Audio)**:
  - Automatically renders `<ruby>` furigana strictly on kanji above the learner's grade level.
  - Supports 4-choice answers, hiragana/katakana/romaji input, spoken sentence audio, and **English Hint Mode** for bilingual families.
- **Writing Mode (Contextual Vocabulary + 4×4 Apple Pencil Canvas)**:
  - Free-form handwriting canvas with **Apple Pencil** pressure sensitivity, optional palm rejection, 4×4 dotted guide grid, and live stroke evaluation.
  - **Give Up → Stroke-by-Stroke Order Animation** powered by **KanjiVG** (CC BY-SA 3.0) with step/speed/trace controls.
- **Reinforcement Learning Bank & Gamification**:
  - Automatically collects missed, hinted, skipped, or given-up items for dedicated 復習 (Review) sessions.
  - Rewards daily sessions with coins, hanamaru stamps, streak calendar tracking, and encouraging companion mascots (**もこ** the chubby cat & **こむぎ** the red-and-white corgi).
- **Dedicated Parent Portal (`/f/<familyId>/parent`)**:
  - Completely separated from the child's learning screen: view all 1,026 kanji mastery & weak-kanji cards (split by On-yomi / Kun-yomi / Writing), approve custom coin rewards, inspect the streak calendar, and adjust grade/mascot/hand settings.

---

## Quick Start (Local Development)

```bash
npm start
# Kid App (local single-family):   http://127.0.0.1:3456/
# Multi-Family Landing Page:       http://127.0.0.1:3456/landing
# Parent Portal (local):           http://127.0.0.1:3456/parent
# 10->3 Design Prototype Studio:   http://127.0.0.1:3456/prototypes
```

## Deploy to Cloudflare Workers

```bash
npm run build:cf-assets
npx wrangler deploy
```

## Verification & Tests

```bash
npm run lint:syntax   # Syntax checks across server, worker, domain, and client
npm test              # 197 unit & HTTP/SDUI contract tests
npm run test:e2e      # Headless Chrome CDP E2E tests (kid, parent, multi-family QR)
npm run build:data    # Re-verify MEXT 2020 1,026 kanji table & KanjiVG strokes
```

## Architecture

- `src/domain/`: Isomorphic, zero-dependency domain modules (`curriculum.js`, `furiganaTokenizer.js`, `reinforcementEngine.js`, `strokeMatcher.js`, `sessionEngine.js`, `sduiPresenter.js`, `qrCode.js`, `familySpace.js`).
- `src/worker/index.js`: Cloudflare Worker + SQLite-backed `FamilySpaceDO` Durable Object.
- `src/server/`: Local zero-dependency Node.js HTTP server (`createAppServer.js`, `stateStore.js`, `main.js`).
- `public/`: Declarative SDUI Kid client (`app.js`), Parent Portal (`parentPortal.js`), Multi-Family Landing Page (`landing.js`), 4×4 Apple Pencil canvas (`canvasPad.js`), KanjiVG stroke animator (`strokeAnimator.js`), and camera QR scanner (`qrScanner.js`).

## License & Attribution

- Code: MIT License
- Kanji stroke order data: [KanjiVG](https://kanjivg.tagaini.net/) (CC BY-SA 3.0)
