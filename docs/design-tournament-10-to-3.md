# Elementary Kanji Learner — 10-to-3 Product Design Tournament

This document records the product design exploration that generated **10 distinct prototype concepts (`C01`–`C10`)** for a MEXT Grades 1–6 bilingual Japanese Kanji reading & writing webapp, evaluated them across 4 weighted criteria, salvaged top mechanics from eliminated concepts, and narrowed down to **3 live interactive prototypes (`A`, `B`, `C`)** for side-by-side product design iteration.

## Evaluation Rubric

| Lens | Weight | What It Measures |
| :--- | :---: | :--- |
| **Child & Bilingual UX** | 30% | Clarity for English-speaking elementary students (ages 6–12), low cognitive load, effortless English Hint Mode |
| **MEXT G1–G6 Pedagogy** | 25% | Contextual reading sentences with exact out-of-grade furigana, vocabulary-in-context writing, Reinforcement Learning Bank |
| **Apple Pencil & 4×4 Grid** | 25% | Generous 4×4 light-dotted square grid per character, palm-safe iPad ergonomics, clear stroke-by-stroke animation on give-up |
| **SDUI & Maintainability** | 20% | Clean alignment with single-responsibility domain services and a declarative `uibuilder.v1` SDUI presenter |

## Full 10-Candidate Tournament Bracket

| Rank | ID | Candidate | Child UX (30%) | Pedagogy (25%) | Pencil & 4×4 (25%) | SDUI (20%) | Weighted | Outcome |
| :---: | :---: | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| 1 | `C01` | **Kokugo Notebook Studio (国語ノート)** | 4.8 | 4.9 | 4.6 | 4.7 | **4.76** | **Finalist A (#1 Recommended)** |
| 2 | `C02` | **Dual-Pane iPad Pencil Workbench** | 4.5 | 4.6 | 5.0 | 4.6 | **4.67** | **Finalist B** |
| 3 | `C04` | **Bento Focus Deck & Mastery Garden** | 4.7 | 4.5 | 4.3 | 4.4 | **4.49** | **Finalist C** |
| 4 | `C08` | Morpheme Compound Builder | 4.2 | 4.6 | 3.9 | 4.2 | 4.23 | Eliminated *(tiles salvaged → A, B, C)* |
| 5 | `C10` | Guided Dojo & Mastery Garden | 4.3 | 4.1 | 4.2 | 4.0 | 4.17 | Eliminated *(botanical progress → C)* |
| 6 | `C05` | Shinkansen Curriculum Map | 4.1 | 3.9 | 3.6 | 3.7 | 3.85 | Eliminated *(grade rail & sprints → A, C)* |
| 7 | `C07` | Speed-Drill Flashcard Carousel | 3.5 | 3.9 | 3.3 | 4.5 | 3.75 | Eliminated *(quick review keys → B)* |
| 8 | `C03` | Manga Speech-Bubble Reader | 3.8 | 3.7 | 3.0 | 2.9 | 3.40 | Eliminated *(clutter hurts furigana & grid)* |
| 9 | `C06` | Sensei Classroom Chalkboard | 3.3 | 3.5 | 3.2 | 3.8 | 3.43 | Eliminated *(glare & low ink contrast)* |
| 10 | `C09` | Parent-Child Tabletop Split View | 3.0 | 3.4 | 2.8 | 3.4 | 3.13 | Eliminated *(halves grid & blocks solo use)* |

## Narrowed Top 3 Live Interactive Prototypes

All three finalists are implemented as **live interactive experiences** sharing one verified domain + `uibuilder.v1` SDUI engine, available side-by-side with inline selection & submit at `/prototypes`:

1. **Candidate A — `kokugo-notebook` (Kokugo Notebook Studio)**: Warm cream *kanji renshūchō* paper aesthetic, authentic teal 4×4 dotted drill squares, slide-down English hint bookmark ribbon, compound morpheme tiles, vermilion *Hanamaru* (花丸) stamp, and *Nigate Note* Learning Bank.
2. **Candidate B — `pencil-workbench` (Dual-Pane iPad Pencil Workbench)**: Landscape 2-column split workbench with **1-tap Left/Right-Hand swap**, oversized 4×4 Apple Pencil canvas with Pencil-only palm rejection toggle, stroke-by-stroke scrubber, and live stroke-match diagnostics.
3. **Candidate C — `bento-garden` (Bento Focus Deck & Mastery Garden)**: Soft seasonal Grade 1–6 color identities (Sakura → Wisteria), interlocking compound-word tile blocks, botanical grade mastery tracker, and friendly single-focus card deck.
