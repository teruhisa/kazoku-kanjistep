/**
 * 10-to-3 Product Design Tournament Catalog for Elementary Kanji Learner (MEXT Grades 1–6).
 *
 * Weighted Rubric:
 *  - Child & Bilingual UX (30%): clarity for English-speaking kids ages 6–12, low cognitive load, natural English Hint Mode.
 *  - MEXT G1–G6 Pedagogy & Context (25%): sentence-first reading with exact out-of-grade furigana, vocab-in-context writing, reinforcement bank loop.
 *  - Apple Pencil & 4x4 Grid Ergonomics (25%): generous 4x4 dotted square grid, palm-safe layout, multi-character writing, stroke-by-stroke playback.
 *  - Engineering Modularity & SDUI Fit (20%): single-responsibility domain services + locked uibuilder.v1 SDUI contract.
 */

export const SCORING_RUBRIC = Object.freeze({
  childBilingualUx: { label: 'Child & Bilingual UX', weight: 0.30 },
  mextPedagogy: { label: 'MEXT G1–G6 Pedagogy', weight: 0.25 },
  pencilErgonomics: { label: 'Apple Pencil & 4×4 Grid', weight: 0.25 },
  engineeringModularity: { label: 'SDUI & Maintainability', weight: 0.20 },
});

export function computeWeightedScore(scores) {
  const raw =
    scores.childBilingualUx * SCORING_RUBRIC.childBilingualUx.weight +
    scores.mextPedagogy * SCORING_RUBRIC.mextPedagogy.weight +
    scores.pencilErgonomics * SCORING_RUBRIC.pencilErgonomics.weight +
    scores.engineeringModularity * SCORING_RUBRIC.engineeringModularity.weight;
  return Math.round(raw * 100) / 100;
}

const RAW_CANDIDATES = [
  {
    id: 'C01',
    slug: 'kokugo-notebook',
    finalistKey: 'A',
    status: 'finalist',
    rank: 1,
    badge: 'Finalist A · Recommended #1',
    name: 'Kokugo Notebook Studio',
    japaneseName: '国語ノート・スタジオ',
    tagline: 'Authentic Japanese kanji drill notebook (漢字練習帳) with warm paper, 4×4 dotted drill squares, slide-down English hint ribbon, and red-stamp Hanamaru feedback.',
    layoutMetaphor: 'Top sentence strip + tactile cream notebook drill sheet + vermilion teacher stamp + Nigate Note (Learning Bank) tab.',
    palette: {
      bg: '#FAF6EE',
      surface: '#FFFDF8',
      ink: '#1E2430',
      accent: '#C94A38',
      grid: '#3A7D7C',
    },
    scores: {
      childBilingualUx: 4.8,
      mextPedagogy: 4.9,
      pencilErgonomics: 4.6,
      engineeringModularity: 4.7,
    },
    strengths: [
      'Immediately familiar to Japanese elementary schoolers (mirrors real kokugo drill sheets).',
      'Warm cream paper reduces eye fatigue during extended Apple Pencil practice.',
      'Slide-down English translation ribbon keeps Japanese front-and-center while supporting bilingual comprehension on demand.',
      'Vermilion Hanamaru (花丸) stamp and Nigate Note (苦手ノート) make reinforcement warm and encouraging.',
    ],
    tradeoffs: [
      'Stacked vertical rhythm leaves slightly less side-by-side writing space on narrow landscape tablets than Candidate B.',
    ],
    salvagedFromEliminated: [
      { from: 'C08', feature: 'Compound morpheme character tiles ([小][学][校]) showing each character’s MEXT grade badge.' },
      { from: 'C05', feature: 'Grade 1→6 curriculum progress rail showing exact mastered count per year.' },
      { from: 'C10', feature: 'Calm mastery ring without noisy arcade distractions.' },
    ],
    eliminatedReason: null,
  },
  {
    id: 'C02',
    slug: 'pencil-workbench',
    finalistKey: 'B',
    status: 'finalist',
    rank: 2,
    badge: 'Finalist B · Apple Pencil Ergonomics',
    name: 'Dual-Pane iPad Pencil Workbench',
    japaneseName: 'デュアル・ペンシル工房',
    tagline: 'Landscape 2-column iPad studio with 1-tap Left/Right-Hand swap so the learner’s palm never hides the sentence, furigana, or English hint while writing in an oversized 4×4 dotted grid.',
    layoutMetaphor: '42% calm reading/context + hint pane beside a 58% distraction-free 4×4 Apple Pencil canvas with palm-rejection toggle and stroke scrubber.',
    palette: {
      bg: '#F2F5F9',
      surface: '#FFFFFF',
      ink: '#0F172A',
      accent: '#2563EB',
      grid: '#64748B',
    },
    scores: {
      childBilingualUx: 4.5,
      mextPedagogy: 4.6,
      pencilErgonomics: 5.0,
      engineeringModularity: 4.6,
    },
    strengths: [
      'Best-in-class Apple Pencil ergonomics: Left/Right-hand pane swap prevents palm occlusion on iPad.',
      'Oversized 4×4 dotted square grid with Pencil-only mode (palm rejection) and stroke-order scrubber right inside the box.',
      'Always-visible context sentence & vocabulary gloss alongside the writing canvas.',
    ],
    tradeoffs: [
      'Cool studio aesthetic feels slightly more tool-like for Grade 1–2 kids compared to Candidate A or C.',
    ],
    salvagedFromEliminated: [
      { from: 'C07', feature: 'Zero-latency keyboard/tap answer flow and rapid review shortcuts for Reading drills.' },
      { from: 'C08', feature: 'Per-character grade pills highlighting which kanji in a compound are target vs review.' },
    ],
    eliminatedReason: null,
  },
  {
    id: 'C04',
    slug: 'bento-garden',
    finalistKey: 'C',
    status: 'finalist',
    rank: 3,
    badge: 'Finalist C · Playful Modular Bento',
    name: 'Bento Focus Deck & Mastery Garden',
    japaneseName: 'べんとう学習デッキ',
    tagline: 'Friendly rounded Japanese bento cards with distinct soft seasonal colors per Grade (G1 Sakura → G6 Wisteria), compound-word tile blocks, and a serene botanical mastery meter.',
    layoutMetaphor: 'Compact Grade 1–6 ribbon + single-focus floating bento card + bottom action dock + pulsing Learning Bank review badge.',
    palette: {
      bg: '#F5F7F2',
      surface: '#FFFFFF',
      ink: '#1F2937',
      accent: '#2F855A',
      grid: '#689F77',
    },
    scores: {
      childBilingualUx: 4.7,
      mextPedagogy: 4.5,
      pencilErgonomics: 4.3,
      engineeringModularity: 4.4,
    },
    strengths: [
      'Highly approachable for younger elementary kids (Grades 1–3) with gentle grade-color identities.',
      'Compound vocabulary tile blocks make multi-kanji words intuitive for English-speaking kids.',
      'Serene botanical mastery growth motivates regular Learning Bank reinforcement without loud gamification.',
    ],
    tradeoffs: [
      'Card chrome uses more vertical margin than Candidate B on compact screens.',
    ],
    salvagedFromEliminated: [
      { from: 'C10', feature: 'Botanical grade specimen progress (Sakura G1 → Wisteria G6) tied to mastered kanji.' },
      { from: 'C08', feature: 'Interlocking compound word tile breakdown above the 4×4 writing squares.' },
      { from: 'C05', feature: 'Short 5-card sprint pacing with clear end-of-sprint Learning Bank summary.' },
    ],
    eliminatedReason: null,
  },
  {
    id: 'C08',
    slug: 'morpheme-tiles',
    finalistKey: null,
    status: 'eliminated',
    rank: 4,
    badge: 'Eliminated · Salvaged into A, B, C',
    name: 'Morpheme Compound Builder',
    japaneseName: '熟語タイル工房',
    tagline: 'Deconstructs every vocabulary word into interlocking color-coded kanji tiles with grade tags and etymology cards.',
    layoutMetaphor: 'Tile tray + sentence strip + drop-in 4×4 writing slot.',
    palette: { bg: '#FFF9F0', surface: '#FFFFFF', ink: '#1E293B', accent: '#D97706', grid: '#94A3B8' },
    scores: { childBilingualUx: 4.2, mextPedagogy: 4.6, pencilErgonomics: 3.9, engineeringModularity: 4.2 },
    strengths: ['Teaches kanji compound structure cleanly.', 'Great for bilingual kids connecting English meanings to each root.'],
    tradeoffs: ['Overly analytical for Grade 1 single-kanji concrete words (山, 川, 日).'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Strongest mechanic (compound morpheme tiles with MEXT grade badges) was cleanly salvaged into Finalists A, B, and C without forcing a heavy tile-centric shell.',
  },
  {
    id: 'C10',
    slug: 'zen-dojo-garden',
    finalistKey: null,
    status: 'eliminated',
    rank: 5,
    badge: 'Eliminated · Salvaged into A & C',
    name: 'Guided Dojo & Mastery Garden',
    japaneseName: '漢字道場・ことばの庭',
    tagline: 'Minimalist calligraphy studio where each mastered kanji waters a seasonal Japanese plant per elementary grade.',
    layoutMetaphor: 'Centered brush canvas + botanical progress banner + Weak-Spot Dojo queue.',
    palette: { bg: '#F4F5F0', surface: '#FFFFFF', ink: '#1C2520', accent: '#3D6B59', grid: '#7A998C' },
    scores: { childBilingualUx: 4.3, mextPedagogy: 4.1, pencilErgonomics: 4.2, engineeringModularity: 4.0 },
    strengths: ['Calm, low-stress atmosphere.', 'Botanical growth provides gentle intrinsic motivation.'],
    tradeoffs: ['Calligraphy brush metaphor emphasizes single-character artistry over reading sentences in context.'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Botanical mastery garden and calm pacing were salvaged directly into Finalist C (Bento Focus Deck & Mastery Garden).',
  },
  {
    id: 'C05',
    slug: 'shinkansen-map',
    finalistKey: null,
    status: 'eliminated',
    rank: 6,
    badge: 'Eliminated · Salvaged into A & C',
    name: 'Shinkansen Curriculum Map',
    japaneseName: '新幹線かんじ路線図',
    tagline: 'Turns Grades 1–6 into 6 bullet-train lines where each vocabulary set is a station and weak kanji become Maintenance Stops.',
    layoutMetaphor: 'Horizontal railway station map opening 5-item modal drills.',
    palette: { bg: '#EEF6FF', surface: '#FFFFFF', ink: '#172554', accent: '#0284C7', grid: '#64748B' },
    scores: { childBilingualUx: 4.1, mextPedagogy: 3.9, pencilErgonomics: 3.6, engineeringModularity: 3.7 },
    strengths: ['Playful Japan-authentic theme kids immediately recognize.', 'Clear visual sense of curriculum progression.'],
    tradeoffs: ['Adds extra map-navigation clicks before reaching the actual reading sentence or 4×4 writing grid.'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Map chrome delayed core practice; its compact Grade 1→6 milestone strip and 5-item sprint pacing were salvaged into Finalists A and C.',
  },
  {
    id: 'C07',
    slug: 'flashcard-drill',
    finalistKey: null,
    status: 'eliminated',
    rank: 7,
    badge: 'Eliminated · Salvaged into B',
    name: 'Speed-Drill Flashcard Carousel',
    japaneseName: 'スピード暗記カード',
    tagline: 'Anki-style flip cards with rapid reading recall, inline English flip, and a compact mini scratchpad beneath.',
    layoutMetaphor: 'Single flip card + swipe controls + compact bottom pad.',
    palette: { bg: '#F8FAFC', surface: '#FFFFFF', ink: '#0F172A', accent: '#6366F1', grid: '#94A3B8' },
    scores: { childBilingualUx: 3.5, mextPedagogy: 3.9, pencilErgonomics: 3.3, engineeringModularity: 4.5 },
    strengths: ['Fast review velocity and clean Leitner queue integration.'],
    tradeoffs: ['Cramped writing surface hurts 4×4 character proportion practice; feels clinical for 6–9 year olds.'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Fast keyboard/tap review shortcuts were salvaged into Finalist B, while rejecting the cramped flashcard writing surface.',
  },
  {
    id: 'C03',
    slug: 'manga-storyboard',
    finalistKey: null,
    status: 'eliminated',
    rank: 8,
    badge: 'Eliminated · High Visual Clutter',
    name: 'Manga Speech-Bubble Reader',
    japaneseName: 'まんが吹き出しリーダー',
    tagline: 'Frames every sentence inside comic-strip panels with illustrated scenes and tap-to-flip bilingual speech bubbles.',
    layoutMetaphor: '2-panel comic frame + speech-bubble furigana + caption writing box.',
    palette: { bg: '#FFFDF5', surface: '#FFFFFF', ink: '#111827', accent: '#E11D48', grid: '#6B7280' },
    scores: { childBilingualUx: 3.8, mextPedagogy: 3.7, pencilErgonomics: 3.0, engineeringModularity: 2.9 },
    strengths: ['High storytelling appeal for elementary readers.'],
    tradeoffs: ['Heavy visual borders compete with furigana legibility; requires custom illustration assets per sentence; cramps 4×4 writing grid.'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Visual chrome impaired furigana readability and squeezed the 4×4 Apple Pencil writing area while creating unsustainable illustration maintenance.',
  },
  {
    id: 'C06',
    slug: 'sensei-chalkboard',
    finalistKey: null,
    status: 'eliminated',
    rank: 9,
    badge: 'Eliminated · Low Pencil Contrast',
    name: 'Sensei Classroom Chalkboard',
    japaneseName: 'せんせいの黒板ドリル',
    tagline: 'Dark green classroom chalkboard aesthetic with white chalk furigana and glowing yellow stroke-order demos.',
    layoutMetaphor: 'Dark blackboard header + chalk-grid writing slate.',
    palette: { bg: '#1D352B', surface: '#234034', ink: '#F8FAFC', accent: '#FBBF24', grid: '#94B8A8' },
    scores: { childBilingualUx: 3.3, mextPedagogy: 3.5, pencilErgonomics: 3.2, engineeringModularity: 3.8 },
    strengths: ['Nostalgic Japanese classroom vibe.'],
    tradeoffs: ['Dark writing canvas feels unnatural compared to paper notebooks; high glare on glossy iPad screens in daylight.'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Daylight iPad glare and lower handwriting precision on dark surfaces lost clearly to paper-inspired Finalists A, B, and C.',
  },
  {
    id: 'C09',
    slug: 'tabletop-costudy',
    finalistKey: null,
    status: 'eliminated',
    rank: 10,
    badge: 'Eliminated · Solo-Study Friction',
    name: 'Parent-Child Tabletop Split View',
    japaneseName: 'おやこ対面スタディ',
    tagline: 'Splits the screen 180° so a parent across the table sees English hints and stroke guides while the child writes on their half.',
    layoutMetaphor: 'Inverted top parent control deck + bottom child writing half.',
    palette: { bg: '#F8F6F2', surface: '#FFFFFF', ink: '#1F2937', accent: '#7C3AED', grid: '#9CA3AF' },
    scores: { childBilingualUx: 3.0, mextPedagogy: 3.4, pencilErgonomics: 2.8, engineeringModularity: 3.4 },
    strengths: ['Thoughtful co-learning mode for non-Japanese-speaking parents helping Grade 1 kids.'],
    tradeoffs: ['Cuts usable screen space in half and breaks independent study for Grades 2–6 students.'],
    salvagedFromEliminated: [],
    eliminatedReason: 'Halving the viewport for inverted co-study undermined solo daily practice and cramped the 4×4 writing grid.',
  },
];

export const DESIGN_CANDIDATES = Object.freeze(
  RAW_CANDIDATES.map((candidate) =>
    Object.freeze({
      ...candidate,
      weightedScore: computeWeightedScore(candidate.scores),
    })
  ).sort((a, b) => a.rank - b.rank)
);

export const TOP_THREE_CANDIDATES = Object.freeze(
  DESIGN_CANDIDATES.filter((c) => c.status === 'finalist')
);

export const DEFAULT_DESIGN_CANDIDATE_SLUG = 'pencil-workbench';

const FINALIST_SLUGS = new Set(TOP_THREE_CANDIDATES.map((c) => c.slug));
const DEFAULT_DESIGN_CANDIDATE =
  TOP_THREE_CANDIDATES.find((c) => c.slug === DEFAULT_DESIGN_CANDIDATE_SLUG) || TOP_THREE_CANDIDATES[0];

export function isFinalistSlug(slug) {
  return typeof slug === 'string' && FINALIST_SLUGS.has(slug);
}

export function getCandidateBySlug(slug) {
  return TOP_THREE_CANDIDATES.find((c) => c.slug === slug) || DEFAULT_DESIGN_CANDIDATE;
}
