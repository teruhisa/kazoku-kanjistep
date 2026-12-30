/**
 * Single-responsibility domain module: Daily Learning Streak & Parent Calendar Tracker.
 *
 * Tracks per-day study activity keyed by local calendar date (`YYYY-MM-DD`),
 * computes current and longest learning streaks, and generates a declarative
 * monthly calendar grid highlighting:
 *  - `studied`       : Days with active kanji practice (Hanamaru stamp)
 *  - `skipped`       : Past days on/after the learner's first study day with zero activity
 *                      so parents can immediately see which days were skipped
 *  - `today_pending` : Today before practice begins
 *  - `before_start`  : Days before the learner's first recorded study date
 *  - `future`        : Upcoming calendar days
 */

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_HISTORY_DAYS = 730;

const MONTH_NAMES_EN = Object.freeze([
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]);

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function toSafeNonNegInt(val, fallback = 0) {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : fallback;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
  }
  return fallback;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function isValidDateKey(dateKey) {
  if (typeof dateKey !== 'string') return false;
  const m = dateKey.match(DATE_KEY_RE);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function toLocalDateKey(input = new Date()) {
  if (typeof input === 'string') {
    if (isValidDateKey(input)) return input;
    const parsed = new Date(input);
    if (!Number.isNaN(parsed.getTime())) {
      return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
    }
  }
  const d = input instanceof Date && !Number.isNaN(input.getTime()) ? input : new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function shiftDateKey(dateKey, deltaDays) {
  if (!isValidDateKey(dateKey) || !Number.isInteger(deltaDays)) return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function diffDateKeysDays(earlierKey, laterKey) {
  const [y1, m1, d1] = earlierKey.split('-').map(Number);
  const [y2, m2, d2] = laterKey.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86_400_000);
}

/**
 * Records study activity for a given local date key (`YYYY-MM-DD`).
 */
export function recordDailyStudyActivity(
  studyHistory,
  {
    dateKey = toLocalDateKey(),
    mode = null,
    itemsDelta = 0,
    completedSession = false,
    coinsDelta = 0,
  } = {}
) {
  const safeKey = isValidDateKey(dateKey) ? dateKey : toLocalDateKey(dateKey);
  const safeHistory = sanitizeStudyHistory(studyHistory);
  const safeItems = toSafeNonNegInt(itemsDelta, 0);
  const safeCoins = toSafeNonNegInt(coinsDelta, 0);

  if (safeItems === 0 && !completedSession && safeCoins === 0) {
    return safeHistory;
  }

  const prev = safeHistory[safeKey] || {
    date: safeKey,
    itemsAnswered: 0,
    sessionsCompleted: 0,
    coinsEarned: 0,
    readingDone: 0,
    writingDone: 0,
  };

  return {
    ...safeHistory,
    [safeKey]: {
      date: safeKey,
      itemsAnswered: prev.itemsAnswered + safeItems,
      sessionsCompleted: prev.sessionsCompleted + (completedSession ? 1 : 0),
      coinsEarned: prev.coinsEarned + safeCoins,
      readingDone: prev.readingDone + (mode === 'reading' ? safeItems : 0),
      writingDone: prev.writingDone + (mode === 'writing' ? safeItems : 0),
    },
  };
}

/**
 * Computes learning streak metrics as of `todayDateKey`.
 */
export function computeStreakStats(studyHistory, todayDateKey = toLocalDateKey()) {
  const safeToday = isValidDateKey(todayDateKey) ? todayDateKey : toLocalDateKey(todayDateKey);
  const safeHistory = sanitizeStudyHistory(studyHistory);

  const studiedDates = Object.values(safeHistory)
    .filter((entry) => entry.itemsAnswered > 0 || entry.sessionsCompleted > 0)
    .map((entry) => entry.date)
    .filter((d) => d <= safeToday)
    .sort();

  const studiedSet = new Set(studiedDates);
  const firstStudyDate = studiedDates.length > 0 ? studiedDates[0] : null;
  const studiedToday = studiedSet.has(safeToday);

  // Current streak: consecutive days ending today (or yesterday if today is still pending)
  let currentStreak = 0;
  const yesterday = shiftDateKey(safeToday, -1);
  let cursor = studiedToday ? safeToday : studiedSet.has(yesterday) ? yesterday : null;
  while (cursor && studiedSet.has(cursor)) {
    currentStreak += 1;
    cursor = shiftDateKey(cursor, -1);
  }

  // Longest streak across all recorded study dates
  let longestStreak = 0;
  let running = 0;
  for (let i = 0; i < studiedDates.length; i += 1) {
    if (i > 0 && diffDateKeysDays(studiedDates[i - 1], studiedDates[i]) === 1) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
  }

  // Total skipped days since firstStudyDate (strictly before today)
  let totalSkippedDays = 0;
  if (firstStudyDate && firstStudyDate < safeToday) {
    let dayCursor = firstStudyDate;
    while (dayCursor < safeToday) {
      if (!studiedSet.has(dayCursor)) {
        totalSkippedDays += 1;
      }
      dayCursor = shiftDateKey(dayCursor, 1);
    }
  }

  return {
    todayDateKey: safeToday,
    studiedToday,
    currentStreak,
    longestStreak,
    totalStudiedDays: studiedDates.length,
    totalSkippedDays,
    firstStudyDate,
  };
}

/**
 * Builds a declarative monthly calendar grid (`weeks` of 7 Sun–Sat cells) plus parent
 * attendance & skipped-day summary for the specified `(year, month)`.
 */
export function buildMonthCalendar(
  studyHistory,
  { year = null, month = null, todayDateKey = toLocalDateKey() } = {}
) {
  const safeToday = isValidDateKey(todayDateKey) ? todayDateKey : toLocalDateKey(todayDateKey);
  const [todayY, todayM] = safeToday.split('-').map(Number);
  const targetYear =
    Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : todayY;
  const targetMonth =
    Number.isInteger(month) && month >= 1 && month <= 12 ? month : todayM;

  const safeHistory = sanitizeStudyHistory(studyHistory);
  const stats = computeStreakStats(safeHistory, safeToday);
  const firstStudyDate = stats.firstStudyDate;

  const firstDayOfMonth = new Date(Date.UTC(targetYear, targetMonth - 1, 1));
  const startWeekday = firstDayOfMonth.getUTCDay(); // 0 = Sunday
  const daysInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();

  const cells = [];
  for (let pad = 0; pad < startWeekday; pad += 1) {
    cells.push({
      dateKey: null,
      day: null,
      inMonth: false,
      status: 'empty',
      itemsAnswered: 0,
      sessionsCompleted: 0,
      coinsEarned: 0,
      readingDone: 0,
      writingDone: 0,
    });
  }

  let studiedDays = 0;
  let skippedDays = 0;
  let totalItems = 0;
  let totalSessions = 0;
  let totalCoins = 0;
  const skippedDates = [];

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dateKey = `${targetYear}-${pad2(targetMonth)}-${pad2(day)}`;
    const entry = safeHistory[dateKey] || null;
    const hasActivity = Boolean(entry && (entry.itemsAnswered > 0 || entry.sessionsCompleted > 0));

    let status;
    if (dateKey > safeToday) {
      status = 'future';
    } else if (hasActivity) {
      status = 'studied';
      studiedDays += 1;
      totalItems += entry.itemsAnswered;
      totalSessions += entry.sessionsCompleted;
      totalCoins += entry.coinsEarned;
    } else if (dateKey === safeToday) {
      status = 'today_pending';
    } else if (firstStudyDate && dateKey >= firstStudyDate) {
      status = 'skipped';
      skippedDays += 1;
      skippedDates.push(dateKey);
    } else {
      status = 'before_start';
    }

    cells.push({
      dateKey,
      day,
      inMonth: true,
      isToday: dateKey === safeToday,
      status,
      itemsAnswered: entry?.itemsAnswered || 0,
      sessionsCompleted: entry?.sessionsCompleted || 0,
      coinsEarned: entry?.coinsEarned || 0,
      readingDone: entry?.readingDone || 0,
      writingDone: entry?.writingDone || 0,
    });
  }

  while (cells.length % 7 !== 0) {
    cells.push({
      dateKey: null,
      day: null,
      inMonth: false,
      status: 'empty',
      itemsAnswered: 0,
      sessionsCompleted: 0,
      coinsEarned: 0,
      readingDone: 0,
      writingDone: 0,
    });
  }

  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }

  const trackedPastAndToday = studiedDays + skippedDays;
  const attendancePercent =
    trackedPastAndToday > 0 ? Math.round((studiedDays / trackedPastAndToday) * 100) : 0;

  return {
    year: targetYear,
    month: targetMonth,
    labelJa: `${targetYear}年${targetMonth}月`,
    labelEn: `${MONTH_NAMES_EN[targetMonth - 1]} ${targetYear}`,
    weeks,
    summary: {
      studiedDays,
      skippedDays,
      attendancePercent,
      totalItems,
      totalSessions,
      totalCoins,
      skippedDates,
    },
  };
}

/**
 * Sanitizes persisted study history map cleanly for hydration.
 */
export function sanitizeStudyHistory(raw) {
  if (!isPlainObject(raw)) return {};
  const validEntries = [];
  for (const [key, entry] of Object.entries(raw)) {
    if (!isValidDateKey(key) || !isPlainObject(entry)) continue;
    const itemsAnswered = toSafeNonNegInt(entry.itemsAnswered, 0);
    const sessionsCompleted = toSafeNonNegInt(entry.sessionsCompleted, 0);
    const coinsEarned = toSafeNonNegInt(entry.coinsEarned, 0);
    const readingDone = toSafeNonNegInt(entry.readingDone, 0);
    const writingDone = toSafeNonNegInt(entry.writingDone, 0);
    if (itemsAnswered === 0 && sessionsCompleted === 0 && coinsEarned === 0) continue;
    validEntries.push([
      key,
      {
        date: key,
        itemsAnswered,
        sessionsCompleted,
        coinsEarned,
        readingDone,
        writingDone,
      },
    ]);
  }
  validEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const trimmed = validEntries.slice(-MAX_HISTORY_DAYS);
  const out = {};
  for (const [k, v] of trimmed) {
    out[k] = v;
  }
  return out;
}
