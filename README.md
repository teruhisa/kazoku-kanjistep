# Elementary Kanji Learner (小学生かんじ学習 — MEXT Grades 1–6)

A bilingual Japanese Elementary Kanji reading & writing webapp aligned with the **2020 MEXT Gakunenbetsu Kanji Haitōhyō (1,026 Kyōiku Kanji, Grades 1–6)**, skipping middle school and above for MVP.

## Key Features

- **MEXT Grades 1–6 Curriculum Alignment**: Official 2020 MEXT 1,026-kanji grade table (`80 / 160 / 200 / 202 / 193 / 191`) with 72 contextual Reading & Writing exercises across all 6 elementary years.
- **Reading Mode (Sentence Format + Grade-Aware Furigana)**:
  - Automatically adds `<ruby>` furigana strictly to kanji **above** the learner's selected grade level (including Grade 7+ context kanji), while keeping in-grade kanji un-annotated.
  - Supports both 4-choice tap answers and hiragana/katakana text input.
  - **English Hint Mode** translates the full sentence & target vocabulary word to help English-speaking kids understand unfamiliar Japanese vocabulary.
- **Writing Mode (Vocabulary in Context + 4×4 Apple Pencil Canvas)**:
  - Practices real vocabulary words inside contextual sentences rather than isolated characters.
  - Free-form handwriting canvas with **Apple Pencil** pressure sensitivity, optional **Apple Pencil-only palm rejection**, undo/clear, and a **square 4×4 light-dotted grid** per character.
  - **Give Up → Stroke-by-Stroke Order Animation**: Draws the character stroke-by-stroke on screen with numbered start markers using authentic **KanjiVG** (CC BY-SA 3.0) stroke paths, plus Replay/Step/Speed controls and optional Ghost Trace overlay.
- **Reinforcement Learning Bank (苦手ノート)**:
  - Independently tracks Reading and Writing items where the learner used **English Hint**, **Gave Up**, **Skipped**, or missed an answer.
  - Prioritizes weak items (`Give Up > Skip > Retry > Hint`) in dedicated Reinforcement sessions and graduates items after 2 consecutive clean unassisted recalls.
- **10→3 Product Design Prototype Studio (`/prototypes`)**:
  - Documents all 10 evaluated design concepts (`C01`–`C10`), weighted rubric scores, and salvaged mechanics, with **3 live interactive narrowed-down prototypes** (`A: Kokugo Notebook Studio`, `B: Dual-Pane iPad Pencil Workbench`, `C: Bento Focus Deck & Mastery Garden`) and inline design selection/submit directly on the page.

## Quick Start

```bash
npm start
# Main app:                   http://127.0.0.1:3456/
# 10->3 Design Studio:        http://127.0.0.1:3456/prototypes
```

## Verification

```bash
npm run lint:syntax   # Syntax checks across server, domain, and client
npm test              # Unit + HTTP/SDUI contract tests
npm run test:e2e      # Real Headless Chrome CDP E2E tests
npm run build:data    # Re-verify MEXT 2020 1,026 kanji table & KanjiVG strokes
```

## Architecture

- `src/domain/`: Single-responsibility pure modules (`curriculum.js`, `furiganaTokenizer.js`, `reinforcementEngine.js`, `strokeMatcher.js`, `sessionEngine.js`, `sduiPresenter.js` implementing locked `uibuilder.v1` SDUI contract).
- `src/server/`: Thin zero-dependency HTTP command dispatcher (`createAppServer.js`, `stateStore.js`, `main.js`).
- `public/`: Declarative SDUI client (`app.js`), 4×4 Apple Pencil canvas (`canvasPad.js`), KanjiVG stroke animator (`strokeAnimator.js`), and 10→3 Design Prototype Studio (`prototypesStudio.js`).
