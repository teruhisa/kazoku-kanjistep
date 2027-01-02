/**
 * Single-responsibility shared domain module: UI Visual Preferences Catalog & Sanitizers.
 *
 * Shared cleanly between server (`FileStateStore` / `/api/ui-preferences`), client app,
 * and the interactive `/design-review` candidate picker page.
 */

import {
  DEFAULT_EVENT_MODE,
  isValidEventMode,
  sanitizeEventMode,
} from './seasonalEvents.js';

export const DEFAULT_COIN_ICON_STYLE = 'crown-gold';
export const DEFAULT_PARENT_KANJI_LAYOUT = 'weak-first-triage';
export const DEFAULT_KANJI_DETAIL_STYLE = 'center-modal';
export const DEFAULT_APP_LOGO_STYLE = 'grid-pencil-emblem';
export const DEFAULT_HOME_LAYOUT = 'bento-split';
export const DEFAULT_WARDROBE_LAYOUT = 'stage-shelf';
export const DEFAULT_CORGI_NAME = 'こむぎ';
export const DEFAULT_CAT_NAME = 'もこ';
export const DEFAULT_ANALYTICS_ENABLED = true;

export const KANJI_DETAIL_STYLE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'inline-section',
    labelCode: '案1',
    nameJa: '押したセクション直下にインライン展開',
    subtitleJa: '「にがて」「できた」「必修一覧」それぞれクリックしたセクションのすぐ下に詳細カードを直接展開',
    strengthJa: '上に戻らずその場で確認でき、一覧の横幅も100%広く保てる自然な操作感',
    recommended: false,
  }),
  Object.freeze({
    id: 'side-panel',
    labelCode: '案2',
    nameJa: '右サイド追従カルテ（2カラム固定）',
    subtitleJa: '左に苦手・できた・必修一覧を並べ、右側にスクロール追従する詳細カルテを常設',
    strengthJa: 'どのセクションの漢字を押しても視線を右に移すだけ！iPad横画面・PCで連続確認が最速',
    recommended: false,
  }),
  Object.freeze({
    id: 'center-modal',
    labelCode: '案3',
    nameJa: '中央ポップアップ・モーダル',
    subtitleJa: 'どの位置でタップしても今のスクロール位置のまま画面中央に大きく詳細カルテを表示',
    strengthJa: 'iPad縦画面やスマホでも見やすく、背景タップ・×ボタン・ESCキーで即元の位置へ戻れる',
    recommended: true,
  }),
]);

export const HOME_LAYOUT_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'bento-split',
    labelCode: '案1',
    nameJa: '左右2カラム・スタートダッシュ',
    subtitleJa: '左に「きょうの4かい進捗＋はじめるボタン」、右に「きょうのきろく＋マスコット」を横並び配置',
    strengthJa: 'iPad横画面でスクロールゼロ！始めるボタンと記録がひと目で並ぶ王道バランス',
    recommended: true,
  }),
  Object.freeze({
    id: 'cockpit-strip',
    labelCode: '案2',
    nameJa: '横長3ブロック・コックピット',
    subtitleJa: '上段にタイトル＆4かい進捗バーを横1列、中段に「はじめる」と「きろく」を左右分割、下段にマスコット帯',
    strengthJa: '情報密度がすっきり整理され、次にやる行動がくっきり目立つモダン構成',
    recommended: false,
  }),
  Object.freeze({
    id: 'poster-columns',
    labelCode: '案3',
    nameJa: 'ワイド2カード＋下部マスコット',
    subtitleJa: '上段に「つぎのセッション」と「きょうのきろく（大カード）」を均等2列、下部にマスコット専用エリア',
    strengthJa: '記録カードも大きく見やすく、こむぎ・もこが下部でゆったり応援するレイアウト',
    recommended: false,
  }),
]);

export const WARDROBE_LAYOUT_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'stage-shelf',
    labelCode: '案A',
    nameJa: 'きせかえステージ × コレクション棚',
    subtitleJa: '上段に大きく映るマスコット＆表情ボタン、下段に集めた衣装と季節の衣装が並ぶステージ型',
    strengthJa: 'iPad縦画面・スマホでもマスコットが大きく映えて、お着替えのワクワク感が一番伝わる王道レイアウト',
    recommended: true,
  }),
  Object.freeze({
    id: 'split-closet',
    labelCode: '案B',
    nameJa: '左右2カラム・クローゼット＆試着室',
    subtitleJa: '左にライブ試着ステージ＆チケット枚数、右に2列の衣装カードを並べる横画面最適化レイアウト',
    strengthJa: 'iPad横画面・PCでスクロールせず衣装をタップした瞬間に左のキャラが着替わる快適操作（ホーム画面と統一感）',
    recommended: false,
  }),
  Object.freeze({
    id: 'seasonal-album',
    labelCode: '案C',
    nameJa: '12季節アルバムずかん × タップ試着モーダル',
    subtitleJa: 'ふだん＋年間12季節をカレンダー順のシール図鑑グリッドで表示し、タップで拡大試着＆交換モーダルを開く構成',
    strengthJa: '「あと何着でコンプリート！」のコレクション達成感が強く、イベントが12季節に増えても一覧性が崩れない',
    recommended: false,
  }),
]);

export const CORGI_NAME_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'こむぎ',
    nameJa: 'こむぎ',
    furiganaJa: 'こむぎ',
    meaningJa: 'こんがり小麦色のあかしろ毛並みにぴったり！あたたかくて優しい人気No.1の呼び名',
    vibeJa: 'やさしく親しみやすい',
    recommended: true,
  }),
  Object.freeze({
    id: 'もこ',
    nameJa: 'もこ',
    furiganaJa: 'もこ',
    meaningJa: 'ふわふわの白い胸毛とぷっくりほっぺをイメージした、ぬいぐるみみたいな愛称',
    vibeJa: 'ふわふわ・かわいい',
    recommended: false,
  }),
  Object.freeze({
    id: 'ぽんた',
    nameJa: 'ぽんた',
    furiganaJa: 'ぽんた',
    meaningJa: '元気いっぱいに応援してくれる、明るくてたのもしい相棒わんちゃんネーム',
    vibeJa: 'げんき・たのしい',
    recommended: false,
  }),
]);

export const APP_LOGO_CANDIDATES = Object.freeze([
  // Top 3 Finalists (厳選トップ3)
  Object.freeze({
    id: 'fude-hanamaru',
    rank: 1,
    finalist: true,
    score: 96,
    nameJa: '筆もじ × はなまる紋',
    subtitleJa: '4×4ます目の「漢」を朱色のはなまる花弁が囲む、日本の学びの王道紋章',
    prosJa: 'プロ品質の教材感・小サイズでも視認性抜群・はなまる体験と統一感',
  }),
  Object.freeze({
    id: 'grid-pencil-emblem',
    rank: 2,
    finalist: true,
    score: 94,
    nameJa: '4×4マス × えんぴつバッジ',
    subtitleJa: '漢字ドリルの4×4方眼と黄金えんぴつがきらめく、iPad映えアプリアイコン',
    prosJa: '手書き学習の楽しさが一目で伝わる・ホーム画面やiPadアイコンで映える',
  }),
  Object.freeze({
    id: 'sakura-hanko',
    rank: 3,
    finalist: true,
    score: 92,
    nameJa: 'さくら朱印スクエア',
    subtitleJa: 'モダンな朱印スクワークに桜のひとひらを添えた洗練ミニマル・ロゴ',
    prosJa: '最もすっきり上品で大人・子ども両方に愛されるタイムレスな造形',
  }),
  // Additional 7 Explored Concepts (10案のうち検討案4〜10)
  Object.freeze({
    id: 'origami-book',
    rank: 4,
    finalist: false,
    score: 85,
    nameJa: 'ひらきノート紋',
    subtitleJa: '見開き国語ノートから「漢」が浮かび上がる文具モチーフ',
    prosJa: 'ノート学習らしさがあるが小サイズ時にやや細かくなる',
  }),
  Object.freeze({
    id: 'sunrise-fuji',
    rank: 5,
    finalist: false,
    score: 83,
    nameJa: 'あさひ富士かんじ',
    subtitleJa: '朝日と富士山を背にした晴れやかな日本モチーフ',
    prosJa: '縁起が良いが漢字ドリルとの直接的な結びつきが弱め',
  }),
  Object.freeze({
    id: 'brush-ribbon',
    rank: 6,
    finalist: false,
    score: 82,
    nameJa: 'すみ筆リボン',
    subtitleJa: '一筆書きの墨リボンと「漢」のスタイリッシュな構成',
    prosJa: '和モダンで美しいが低学年には少し大人っぽすぎる印象',
  }),
  Object.freeze({
    id: 'star-ribbon',
    rank: 7,
    finalist: false,
    score: 80,
    nameJa: 'きら星ごほうび紋',
    subtitleJa: 'ゴールドスターとリボンを組み合わせた表彰メダル型',
    prosJa: 'ごほうび感が強いがコインやはなまると役割が重複気味',
  }),
  Object.freeze({
    id: 'wooden-block',
    rank: 8,
    finalist: false,
    score: 79,
    nameJa: 'ひのき漢字つみき',
    subtitleJa: '温かみのある木製ブロックに「漢」を刻んだ知育トイ調',
    prosJa: 'やさしい手触り感だが高学年（小5・6）には少し幼い印象',
  }),
  Object.freeze({
    id: 'daruma-crest',
    rank: 9,
    finalist: false,
    score: 77,
    nameJa: 'がんばるだるま紋',
    subtitleJa: '応援だるまシルエットに「漢」を配した合格祈願デザイン',
    prosJa: 'ユニークだが受験色がやや強く日常の練習には重め',
  }),
  Object.freeze({
    id: 'owl-scholar',
    rank: 10,
    finalist: false,
    score: 76,
    nameJa: 'まなびフクロウ',
    subtitleJa: 'ちいさなフクロウ博士と「漢」のキャラクター型エンブレム',
    prosJa: '親しみやすいがねこ・コーギーのマスコットとキャラが競合',
  }),
]);

export const TOP_THREE_APP_LOGOS = Object.freeze(APP_LOGO_CANDIDATES.filter((c) => c.finalist));

export const COIN_ICON_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'star-gold',
    nameJa: 'きらきら星コイン',
    taglineJa: '王道ピカピカ！まんなかに星がきらめく金貨',
    vibeJa: 'ゲームみたいにワクワク',
    recommended: true,
  }),
  Object.freeze({
    id: 'hanamaru-medal',
    nameJa: 'はなまる金メダル',
    taglineJa: 'お花のかたちの日本らしいごほうびメダル',
    vibeJa: '学校のテスト・ごほうび感',
    recommended: false,
  }),
  Object.freeze({
    id: 'koban',
    nameJa: 'ピカピカ小判',
    taglineJa: 'ころんと可愛い和風の黄金こばん',
    vibeJa: '漢字アプリにぴったりの和テイスト',
    recommended: false,
  }),
  Object.freeze({
    id: 'gem-star',
    nameJa: 'キラキラ星チャーム',
    taglineJa: '星そのものが立体的にかがやくぷっくりトークン',
    vibeJa: '小学生が大好きなキラキラ感',
    recommended: false,
  }),
  Object.freeze({
    id: 'crown-gold',
    nameJa: 'おうかんコイン',
    taglineJa: 'ちいさな王冠と宝石が輝くスペシャル金貨',
    vibeJa: 'ごほうび交換の特別感',
    recommended: false,
  }),
  Object.freeze({
    id: 'clover-gold',
    nameJa: 'よつばハッピーコイン',
    taglineJa: '四つ葉のクローバーが浮かぶやさしいハニーゴールド',
    vibeJa: '文具ノート・ナチュラル調に調和',
    recommended: false,
  }),
]);

export const PARENT_KANJI_LAYOUT_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'weak-first-triage',
    labelCode: '案A',
    nameJa: 'にがて優先・漢字カルテ',
    subtitleJa: '上段に「いま苦手な漢字」を大きく表示＋下段に学年全漢字の色分け一覧',
    strengthJa: '親モードを開いて3秒で「今夜どこを復習すべきか」が分かる最速トリアージ型',
    recommended: true,
  }),
  Object.freeze({
    id: 'kanji-atlas-grid',
    labelCode: '案B',
    nameJa: '学年別・漢字ずかんマップ',
    subtitleJa: '学校の漢字表ポスター風の大きなタイル一覧＋達成リング＆タップ詳細カード',
    strengthJa: '80〜202字の全体進捗がひと目で分かり、iPadでもタップしやすい図鑑レイアウト',
    recommended: false,
  }),
  Object.freeze({
    id: 'reading-writing-ledger',
    labelCode: '案C',
    nameJa: '読み×書き 二軸スコアボード',
    subtitleJa: '出題された漢字を「読み」「書き」それぞれの〇△✕で並べる学習帳テーブル＋未出題リスト',
    strengthJa: '「読めるけど書けない」漢字が一目で分かり、読み・書きの偏りをすぐ把握',
    recommended: false,
  }),
]);

const VALID_COIN_STYLES = new Set([
  'classic',
  DEFAULT_COIN_ICON_STYLE,
  ...COIN_ICON_OPTIONS.map((opt) => opt.id),
]);

const VALID_PARENT_KANJI_LAYOUTS = new Set(PARENT_KANJI_LAYOUT_OPTIONS.map((opt) => opt.id));
const VALID_KANJI_DETAIL_STYLES = new Set(KANJI_DETAIL_STYLE_OPTIONS.map((opt) => opt.id));
const VALID_APP_LOGO_STYLES = new Set(['classic', ...APP_LOGO_CANDIDATES.map((opt) => opt.id)]);
const VALID_HOME_LAYOUTS = new Set(HOME_LAYOUT_OPTIONS.map((opt) => opt.id));
const VALID_WARDROBE_LAYOUTS = new Set(WARDROBE_LAYOUT_OPTIONS.map((opt) => opt.id));
const VALID_CORGI_NAMES = new Set([
  'あかしろコーギー',
  DEFAULT_CORGI_NAME,
  ...CORGI_NAME_OPTIONS.map((opt) => opt.id),
]);
const VALID_CAT_NAMES = new Set(['ぽっちゃりねこ', 'もちねこ', 'もこ', DEFAULT_CAT_NAME]);

export function isValidCoinIconStyle(raw) {
  return typeof raw === 'string' && VALID_COIN_STYLES.has(raw);
}

export function sanitizeCoinIconStyle(raw, fallback = DEFAULT_COIN_ICON_STYLE) {
  if (isValidCoinIconStyle(raw)) return raw;
  return isValidCoinIconStyle(fallback) ? fallback : DEFAULT_COIN_ICON_STYLE;
}

export function isValidParentKanjiLayout(raw) {
  return typeof raw === 'string' && VALID_PARENT_KANJI_LAYOUTS.has(raw);
}

export function sanitizeParentKanjiLayout(raw, fallback = DEFAULT_PARENT_KANJI_LAYOUT) {
  if (isValidParentKanjiLayout(raw)) return raw;
  return isValidParentKanjiLayout(fallback) ? fallback : DEFAULT_PARENT_KANJI_LAYOUT;
}

export function isValidAppLogoStyle(raw) {
  return typeof raw === 'string' && VALID_APP_LOGO_STYLES.has(raw);
}

export function sanitizeAppLogoStyle(raw, fallback = DEFAULT_APP_LOGO_STYLE) {
  if (isValidAppLogoStyle(raw)) return raw;
  return isValidAppLogoStyle(fallback) ? fallback : DEFAULT_APP_LOGO_STYLE;
}

export function isValidCorgiName(raw) {
  return typeof raw === 'string' && VALID_CORGI_NAMES.has(raw);
}

export function sanitizeCorgiName(raw, fallback = DEFAULT_CORGI_NAME) {
  if (isValidCorgiName(raw)) return raw;
  return isValidCorgiName(fallback) ? fallback : DEFAULT_CORGI_NAME;
}

export function isValidCatName(raw) {
  return typeof raw === 'string' && VALID_CAT_NAMES.has(raw);
}

export function sanitizeCatName(raw, fallback = DEFAULT_CAT_NAME) {
  if (isValidCatName(raw)) return raw;
  return isValidCatName(fallback) ? fallback : DEFAULT_CAT_NAME;
}

export function isValidHomeLayout(raw) {
  return typeof raw === 'string' && VALID_HOME_LAYOUTS.has(raw);
}

export function sanitizeHomeLayout(raw, fallback = DEFAULT_HOME_LAYOUT) {
  if (isValidHomeLayout(raw)) return raw;
  return isValidHomeLayout(fallback) ? fallback : DEFAULT_HOME_LAYOUT;
}

export function isValidWardrobeLayout(raw) {
  return typeof raw === 'string' && VALID_WARDROBE_LAYOUTS.has(raw);
}

export function sanitizeWardrobeLayout(raw, fallback = DEFAULT_WARDROBE_LAYOUT) {
  if (isValidWardrobeLayout(raw)) return raw;
  return isValidWardrobeLayout(fallback) ? fallback : DEFAULT_WARDROBE_LAYOUT;
}

export function isValidKanjiDetailStyle(raw) {
  return typeof raw === 'string' && VALID_KANJI_DETAIL_STYLES.has(raw);
}

export function sanitizeKanjiDetailStyle(raw, fallback = DEFAULT_KANJI_DETAIL_STYLE) {
  if (isValidKanjiDetailStyle(raw)) return raw;
  return isValidKanjiDetailStyle(fallback) ? fallback : DEFAULT_KANJI_DETAIL_STYLE;
}

export { DEFAULT_EVENT_MODE, isValidEventMode, sanitizeEventMode };

export function isValidAnalyticsEnabled(raw) {
  return typeof raw === 'boolean';
}

export function sanitizeAnalyticsEnabled(raw, fallback = DEFAULT_ANALYTICS_ENABLED) {
  if (typeof raw === 'boolean') return raw;
  return typeof fallback === 'boolean' ? fallback : DEFAULT_ANALYTICS_ENABLED;
}

export function sanitizeUiPreferences(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    coinIconStyle: sanitizeCoinIconStyle(obj.coinIconStyle, DEFAULT_COIN_ICON_STYLE),
    parentKanjiLayout: sanitizeParentKanjiLayout(obj.parentKanjiLayout, DEFAULT_PARENT_KANJI_LAYOUT),
    kanjiDetailStyle: sanitizeKanjiDetailStyle(obj.kanjiDetailStyle, DEFAULT_KANJI_DETAIL_STYLE),
    appLogoStyle: sanitizeAppLogoStyle(obj.appLogoStyle, DEFAULT_APP_LOGO_STYLE),
    homeLayout: sanitizeHomeLayout(obj.homeLayout, DEFAULT_HOME_LAYOUT),
    wardrobeLayout: sanitizeWardrobeLayout(obj.wardrobeLayout, DEFAULT_WARDROBE_LAYOUT),
    corgiName: sanitizeCorgiName(obj.corgiName, DEFAULT_CORGI_NAME),
    catName: sanitizeCatName(obj.catName, DEFAULT_CAT_NAME),
    eventMode: sanitizeEventMode(obj.eventMode, DEFAULT_EVENT_MODE),
    analyticsEnabled: sanitizeAnalyticsEnabled(obj.analyticsEnabled, DEFAULT_ANALYTICS_ENABLED),
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : null,
  };
}
