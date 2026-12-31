/**
 * Single-responsibility domain module: Declarative Annual Seasonal Event Registry & Calendar Resolver.
 *
 * Designed for effortless addition and swapping of seasonal Home Screen decorations:
 *  - Each event is declared as a single frozen config object (`dateRule`, `themeTokens`,
 *    `slotIds`, `greetingCatJa`, `greetingCorgiJa`).
 *  - Pure functions resolve today's active event (`auto` / `off` / pinned event ID),
 *    detect day-before ("前日確認") upcoming events for the Parent Portal, and build
 *    a full chronological 1-year event schedule including lunar calendar dates (旧正月・十五夜).
 */

import { isValidDateKey, shiftDateKey, toLocalDateKey } from './streakCalendar.js';

export const DEFAULT_EVENT_MODE = 'auto';

// Official Lunar New Year (春節) Eve..Day 7 windows (2025-2035)
const LUNAR_NEW_YEAR_WINDOWS = Object.freeze({
  2025: ['01-28', '02-04'],
  2026: ['02-16', '02-23'],
  2027: ['02-05', '02-12'],
  2028: ['01-25', '02-01'],
  2029: ['02-12', '02-19'],
  2030: ['02-02', '02-09'],
  2031: ['01-22', '01-29'],
  2032: ['02-10', '02-17'],
  2033: ['01-30', '02-06'],
  2034: ['02-18', '02-25'],
  2035: ['02-07', '02-14'],
});

// Mid-Autumn / Jugoya (十五夜・お月見) 5-day windows (2025-2035)
const OTSUKIMI_WINDOWS = Object.freeze({
  2025: ['10-04', '10-08'],
  2026: ['09-23', '09-27'],
  2027: ['09-13', '09-17'],
  2028: ['10-01', '10-05'],
  2029: ['09-20', '09-24'],
  2030: ['09-10', '09-14'],
  2031: ['09-29', '10-03'],
  2032: ['09-17', '09-21'],
  2033: ['09-06', '09-10'],
  2034: ['09-25', '09-29'],
  2035: ['09-14', '09-18'],
});

export const SEASONAL_EVENTS = Object.freeze([
  Object.freeze({
    id: 'new-year',
    labelJa: 'お正月',
    designNameJa: 'わモダン・富士山＆金箔ふぶき',
    shortPeriodJa: '1/1〜1/10',
    titleJa: 'はつひので・富士山モード',
    subtitleJa: '金箔きらめく 和モダンデザインで すっきり集中！',
    badgeJa: 'ことしの もくひょう：まいにち かんじ！',
    greetingCatJa: 'あけまして おめでとうにゃ！はつひのでみたいに キラキラ がんばるにゃ〜！',
    greetingCorgiJa: 'あけまして おめでとうワン！ことしも いっしょに かんじマスターを めざすワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 1, startDay: 1, endMonth: 1, endDay: 10 }),
    palette: Object.freeze({
      accent: '#B91C1C',
      secondary: '#F59E0B',
      ctaFrom: '#1E3A8A',
      ctaTo: '#B91C1C',
      cardBorder: '#F59E0B',
      bgTint: '#FFFBEB',
    }),
  }),
  Object.freeze({
    id: 'setsubun',
    labelJa: '節分',
    designNameJa: 'ふくまめ＆やさしい鬼さん',
    shortPeriodJa: '2/1〜2/3',
    titleJa: 'せつぶん・ふくはうち モード',
    subtitleJa: 'まめまきパワーで にがてな 漢字を 吹きとばそう！',
    badgeJa: 'おには そと・ふくは うち！',
    greetingCatJa: 'ふくは うち にゃ〜！まめまきパワーで にがてかんじも へっちゃらにゃ！',
    greetingCorgiJa: 'ふくは うち ワン！げんきに 4かい チャレンジするワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 2, startDay: 1, endMonth: 2, endDay: 3 }),
    palette: Object.freeze({
      accent: '#C2410C',
      secondary: '#15803D',
      ctaFrom: '#C2410C',
      ctaTo: '#15803D',
      cardBorder: '#FB923C',
      bgTint: '#FFF7ED',
    }),
  }),
  Object.freeze({
    id: 'lunar-new-year',
    labelJa: '旧正月（春節）',
    designNameJa: '赤ランタン＆金の吉祥むすび',
    shortPeriodJa: '毎年 1月下旬〜2月中旬',
    titleJa: 'きゅうしょうがつ・ランタンモード',
    subtitleJa: 'あたたかい 紅と金の ランタンが 新年の学びを照らします',
    badgeJa: 'ハッピー ルナニューイヤー！',
    greetingCatJa: 'ランタンが きらきら きれいなのにゃ！きょうも たのしく れんしゅうするにゃ！',
    greetingCorgiJa: 'あかい ランタンが かっこいいワン！いいこと いっぱい ありそうワン！',
    dateRule: Object.freeze({ type: 'lookup', windows: LUNAR_NEW_YEAR_WINDOWS, fallback: ['02-05', '02-12'] }),
    palette: Object.freeze({
      accent: '#991B1B',
      secondary: '#F59E0B',
      ctaFrom: '#991B1B',
      ctaTo: '#B45309',
      cardBorder: '#DC2626',
      bgTint: '#FEF2F2',
    }),
  }),
  Object.freeze({
    id: 'valentine',
    labelJa: 'バレンタイン',
    designNameJa: 'いちごチョコ＆ハートリボン',
    shortPeriodJa: '2/11〜2/15',
    titleJa: 'ハッピー バレンタイン モード',
    subtitleJa: 'あまい いちごチョコと リボンで ほっこり れんしゅう！',
    badgeJa: 'ハートいっぱい れんしゅうしよう！',
    greetingCatJa: 'あまい チョコの においが するにゃ〜♪ きょうも たのしく かこうにゃ！',
    greetingCorgiJa: 'ハッピー バレンタイン ワン！がんばったら すてきな ごほうび あるかなワン？',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 2, startDay: 11, endMonth: 2, endDay: 15 }),
    palette: Object.freeze({
      accent: '#78350F',
      secondary: '#BE185D',
      ctaFrom: '#78350F',
      ctaTo: '#BE185D',
      cardBorder: '#9A3412',
      bgTint: '#FDF2F8',
    }),
  }),
  Object.freeze({
    id: 'hinamatsuri',
    labelJa: 'ひなまつり',
    designNameJa: '桃の花＆ひしもちパステル',
    shortPeriodJa: '3/1〜3/4',
    titleJa: 'たのしい ひなまつり モード',
    subtitleJa: '桃・白・若草の ひしもちカラーで 春の気配を感じよう',
    badgeJa: 'ももの せっく・はるの まなび',
    greetingCatJa: 'ももの おはなが さいたにゃ〜！やさしい きもちで きれいに かこうにゃ！',
    greetingCorgiJa: 'ひしもちカラーが かわいいワン！はるも もうすぐ そこだワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 3, startDay: 1, endMonth: 3, endDay: 4 }),
    palette: Object.freeze({
      accent: '#15803D',
      secondary: '#DB2777',
      ctaFrom: '#DB2777',
      ctaTo: '#15803D',
      cardBorder: '#4ADE80',
      bgTint: '#F0FDF4',
    }),
  }),
  Object.freeze({
    id: 'sakura',
    labelJa: 'さくら・新学期',
    designNameJa: 'さくら吹雪＆あたらしい学年',
    shortPeriodJa: '3/25〜4/12',
    titleJa: 'さくら・しんがっき モード',
    subtitleJa: 'ひらひら舞う 桜といっしょに 新しい学年の漢字へステップアップ！',
    badgeJa: 'はるの ステップアップ！',
    greetingCatJa: 'さくらが ひらひら きれいなのにゃ！あたらしい がくねんも わくわくにゃ〜！',
    greetingCorgiJa: 'さくら まんかい ワン！あたらしい かんじも どんどん おぼえるワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 3, startDay: 25, endMonth: 4, endDay: 12 }),
    palette: Object.freeze({
      accent: '#DB2777',
      secondary: '#0284C7',
      ctaFrom: '#EC4899',
      ctaTo: '#0284C7',
      cardBorder: '#F472B6',
      bgTint: '#FFF1F2',
    }),
  }),
  Object.freeze({
    id: 'kodomo-no-hi',
    labelJa: 'こどもの日',
    designNameJa: '青空こいのぼり＆おりがみ兜',
    shortPeriodJa: '5/1〜5/6',
    titleJa: 'あおぞら こどもの日 モード',
    subtitleJa: '元気におよぐ こいのぼりのように すくすく漢字を伸ばそう！',
    badgeJa: 'げんきいっぱい ステップアップ！',
    greetingCatJa: 'こいのぼりが おそらを およいでるにゃ！げんきに 4かい チャレンジにゃ！',
    greetingCorgiJa: 'あおぞらが きもちいいワン！こいのぼりみたいに ぐんぐん のびるワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 5, startDay: 1, endMonth: 5, endDay: 6 }),
    palette: Object.freeze({
      accent: '#0369A1',
      secondary: '#059669',
      ctaFrom: '#0369A1',
      ctaTo: '#059669',
      cardBorder: '#38BDF8',
      bgTint: '#E0F2FE',
    }),
  }),
  Object.freeze({
    id: 'tanabata',
    labelJa: '七夕',
    designNameJa: '天の川＆たんざく星ぞら',
    shortPeriodJa: '7/1〜7/8',
    titleJa: 'たなばた・ほしぞら モード',
    subtitleJa: 'きらめく天の川と カラフルな短冊に 願いをこめて！',
    badgeJa: 'おほしさまに ねがいを こめて',
    greetingCatJa: 'たんざくに「かんじマスター」って かいたにゃ！おほしさまが みてるにゃ〜！',
    greetingCorgiJa: 'あまのがわが キラキラ ワン！ほしぞらの したで いっしょに がんばるワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 7, startDay: 1, endMonth: 7, endDay: 8 }),
    palette: Object.freeze({
      accent: '#312E81',
      secondary: '#0891B2',
      ctaFrom: '#1E1B4B',
      ctaTo: '#0284C7',
      cardBorder: '#6366F1',
      bgTint: '#EEF2FF',
    }),
  }),
  Object.freeze({
    id: 'summer-festival',
    labelJa: 'なつまつり',
    designNameJa: 'うちわ＆はなび夏休み',
    shortPeriodJa: '8/1〜8/16',
    titleJa: 'なつまつり・はなび モード',
    subtitleJa: 'パステル花火とうちわで 夏休みの毎日コツコツを楽しく！',
    badgeJa: 'なつやすみ コツコツ チャレンジ！',
    greetingCatJa: 'はなびが ドーン！って さいたにゃ！なつやすみも まいにち れんしゅうにゃ！',
    greetingCorgiJa: 'なつまつり わくわく ワン！はなびみたいに 大きな はなまる を とるワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 8, startDay: 1, endMonth: 8, endDay: 16 }),
    palette: Object.freeze({
      accent: '#0E7490',
      secondary: '#EA580C',
      ctaFrom: '#0E7490',
      ctaTo: '#EA580C',
      cardBorder: '#06B6D4',
      bgTint: '#ECFEFF',
    }),
  }),
  Object.freeze({
    id: 'otsukimi',
    labelJa: 'お月見',
    designNameJa: 'まんげつ＆うさぎとおだんご',
    shortPeriodJa: '毎年 9月中旬〜10月初旬',
    titleJa: 'おつきみ・まんげつ モード',
    subtitleJa: 'やさしい満月の光とおだんごで 秋の学びをしっとりと',
    badgeJa: 'あきの よながに かんじ れんしゅう',
    greetingCatJa: 'まんまる おつきさまが きれいなのにゃ〜！うさぎさんと いっしょに がんばるにゃ！',
    greetingCorgiJa: 'おだんご おいしそう ワン！あきの べんきょうも たのしく つづけるワン！',
    dateRule: Object.freeze({ type: 'lookup', windows: OTSUKIMI_WINDOWS, fallback: ['09-15', '09-19'] }),
    palette: Object.freeze({
      accent: '#1E293B',
      secondary: '#D97706',
      ctaFrom: '#1E293B',
      ctaTo: '#B45309',
      cardBorder: '#94A3B8',
      bgTint: '#F8FAFC',
    }),
  }),
  Object.freeze({
    id: 'halloween',
    labelJa: 'ハロウィン',
    designNameJa: 'にっこりカボチャ＆まほうの星',
    shortPeriodJa: '10/25〜11/1',
    titleJa: 'ハッピー ハロウィン モード',
    subtitleJa: 'にっこりカボチャと星あかりで トリック・オア・かんじ！',
    badgeJa: 'トリック・オア・かんじ！',
    greetingCatJa: 'ハッピー ハロウィン にゃ〜！かんじを かいたら コインを ゲットするにゃ！',
    greetingCorgiJa: 'トリック・オア・かんじ ワン！おばけも びっくりするくらい じょうずに かくワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 10, startDay: 25, endMonth: 11, endDay: 1 }),
    palette: Object.freeze({
      accent: '#581C87',
      secondary: '#EA580C',
      ctaFrom: '#581C87',
      ctaTo: '#EA580C',
      cardBorder: '#9333EA',
      bgTint: '#FAF5FF',
    }),
  }),
  Object.freeze({
    id: 'christmas',
    labelJa: 'クリスマス',
    designNameJa: 'もみの木ツリー＆きらきらリース',
    shortPeriodJa: '12/18〜12/26',
    titleJa: 'メリー クリスマス モード',
    subtitleJa: 'もみの木と雪の結晶がきらめく 冬のスペシャルホーム！',
    badgeJa: 'メリー クリスマス！',
    greetingCatJa: 'メリー クリスマス にゃ〜！サンタさんも ほめてくれるくらい がんばるにゃ！',
    greetingCorgiJa: 'メリー クリスマス ワン！きらきら ツリーの したで たのしく れんしゅうワン！',
    dateRule: Object.freeze({ type: 'fixed', startMonth: 12, startDay: 18, endMonth: 12, endDay: 26 }),
    palette: Object.freeze({
      accent: '#14532D',
      secondary: '#B91C1C',
      ctaFrom: '#14532D',
      ctaTo: '#B91C1C',
      cardBorder: '#16A34A',
      bgTint: '#ECFDF5',
    }),
  }),
]);

const EVENTS_BY_ID = new Map(SEASONAL_EVENTS.map((ev) => [ev.id, ev]));

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatShortJaDate(dateKey) {
  const [, m, d] = dateKey.split('-').map(Number);
  return `${m}/${d}`;
}

export function isValidEventMode(raw) {
  if (typeof raw !== 'string') return false;
  return raw === 'auto' || raw === 'off' || EVENTS_BY_ID.has(raw);
}

export function sanitizeEventMode(raw, fallback = DEFAULT_EVENT_MODE) {
  if (isValidEventMode(raw)) return raw;
  return isValidEventMode(fallback) ? fallback : DEFAULT_EVENT_MODE;
}

export function getSeasonalEventById(id) {
  if (typeof id !== 'string') return null;
  return EVENTS_BY_ID.get(id) || null;
}

/**
 * Returns the concrete `{ startDateKey, endDateKey, displayRangeJa }` for an event in `year`.
 */
export function getEventDateWindowForYear(event, year) {
  if (!event || !Number.isInteger(year)) return null;
  const rule = event.dateRule;
  if (rule.type === 'fixed') {
    const startDateKey = `${year}-${pad2(rule.startMonth)}-${pad2(rule.startDay)}`;
    const endYear =
      rule.endMonth < rule.startMonth ||
      (rule.endMonth === rule.startMonth && rule.endDay < rule.startDay)
        ? year + 1
        : year;
    const endDateKey = `${endYear}-${pad2(rule.endMonth)}-${pad2(rule.endDay)}`;
    return {
      startDateKey,
      endDateKey,
      displayRangeJa: `${formatShortJaDate(startDateKey)}〜${formatShortJaDate(endDateKey)}`,
    };
  }
  if (rule.type === 'lookup') {
    const pair = rule.windows?.[year] || rule.fallback;
    if (!pair) return null;
    const startDateKey = `${year}-${pair[0]}`;
    const endDateKey = `${year}-${pair[1]}`;
    return {
      startDateKey,
      endDateKey,
      displayRangeJa: `${formatShortJaDate(startDateKey)}〜${formatShortJaDate(endDateKey)}`,
    };
  }
  return null;
}

export function isEventActiveOnDate(event, dateKey) {
  if (!event || !isValidDateKey(dateKey)) return false;
  const year = Number(dateKey.slice(0, 4));
  // Check both current year and previous year (for cross-year windows if any)
  for (const y of [year, year - 1]) {
    const win = getEventDateWindowForYear(event, y);
    if (win && dateKey >= win.startDateKey && dateKey <= win.endDateKey) {
      return true;
    }
  }
  return false;
}

/**
 * Finds the scheduled event active on `dateKey` (if any).
 * If two events overlap (e.g., Lunar New Year overlapping Valentine's Day in some years),
 * the more specific lunar event (`lookup`) takes priority over fixed dates, then registry order.
 */
export function findScheduledEventForDate(dateKey = toLocalDateKey()) {
  const safeKey = isValidDateKey(dateKey) ? dateKey : toLocalDateKey(dateKey);
  const matches = SEASONAL_EVENTS.filter((ev) => isEventActiveOnDate(ev, safeKey));
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  const lunarMatch = matches.find((ev) => ev.dateRule.type === 'lookup');
  return lunarMatch || matches[0];
}

/**
 * Resolves the effective seasonal event for the Home Screen given `eventMode` and `dateKey`.
 */
export function resolveSeasonalEvent({
  dateKey = toLocalDateKey(),
  eventMode = DEFAULT_EVENT_MODE,
} = {}) {
  const mode = sanitizeEventMode(eventMode, DEFAULT_EVENT_MODE);
  if (mode === 'off') return null;
  if (mode !== 'auto') {
    return getSeasonalEventById(mode);
  }
  return findScheduledEventForDate(dateKey);
}

/**
 * Detects if TOMORROW (`dateKey + 1 day`) begins a seasonal event that is not active today,
 * enabling the Parent Portal "前日確認（あした開始のイベントをプレビュー）" feature.
 */
export function findDayBeforeEvent(dateKey = toLocalDateKey()) {
  const safeToday = isValidDateKey(dateKey) ? dateKey : toLocalDateKey(dateKey);
  const todayEvent = findScheduledEventForDate(safeToday);
  const tomorrowKey = shiftDateKey(safeToday, 1);
  const tomorrowEvent = findScheduledEventForDate(tomorrowKey);
  if (!tomorrowEvent) return null;
  if (todayEvent && todayEvent.id === tomorrowEvent.id) return null;
  const win = getEventDateWindowForYear(tomorrowEvent, Number(tomorrowKey.slice(0, 4)));
  return {
    event: tomorrowEvent,
    startDateKey: tomorrowKey,
    displayRangeJa: win?.displayRangeJa || tomorrowEvent.shortPeriodJa,
  };
}

/**
 * Returns the next upcoming scheduled event strictly after `dateKey`, along with days until start.
 */
export function getNextScheduledEvent(dateKey = toLocalDateKey()) {
  const safeToday = isValidDateKey(dateKey) ? dateKey : toLocalDateKey(dateKey);
  const year = Number(safeToday.slice(0, 4));
  const candidates = [];
  for (const y of [year, year + 1]) {
    for (const ev of SEASONAL_EVENTS) {
      const win = getEventDateWindowForYear(ev, y);
      if (win && win.startDateKey > safeToday) {
        candidates.push({ event: ev, ...win });
      }
    }
  }
  candidates.sort((a, b) => a.startDateKey.localeCompare(b.startDateKey));
  if (candidates.length === 0) return null;
  const next = candidates[0];
  const [y1, m1, d1] = safeToday.split('-').map(Number);
  const [y2, m2, d2] = next.startDateKey.split('-').map(Number);
  const daysUntil = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
  return {
    event: next.event,
    startDateKey: next.startDateKey,
    endDateKey: next.endDateKey,
    displayRangeJa: next.displayRangeJa,
    daysUntil,
  };
}

/**
 * Builds the full 1-year chronological schedule of all 12 seasonal events for `year`.
 */
export function getAnnualEventSchedule(year = new Date().getFullYear()) {
  const safeYear = Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : new Date().getFullYear();
  return SEASONAL_EVENTS.map((event) => {
    const win = getEventDateWindowForYear(event, safeYear);
    return {
      event,
      startDateKey: win?.startDateKey || `${safeYear}-01-01`,
      endDateKey: win?.endDateKey || `${safeYear}-01-01`,
      displayRangeJa: win?.displayRangeJa || event.shortPeriodJa,
    };
  }).sort((a, b) => a.startDateKey.localeCompare(b.startDateKey));
}
