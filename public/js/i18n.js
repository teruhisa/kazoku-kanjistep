/**
 * Single-responsibility client i18n module for the Top Landing Page and Parent Portal.
 *
 * Enables English-speaking parents to set up, monitor progress, inspect On/Kun kanji mastery
 * (with English meanings), manage rewards, and guide their children's Japanese kanji study,
 * while keeping the child's learning screen focused on Japanese study.
 */

export const SUPPORTED_UI_LANGS = Object.freeze(['ja', 'en']);
export const DEFAULT_UI_LANG = 'ja';
export const UI_LANG_STORAGE_KEY = 'jyouyou_kanji_learner.uiLang.v1';

export const EN_WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
export const JA_WEEKDAYS = Object.freeze(['日', '月', '火', '水', '木', '金', '土']);

export const EN_MONTH_NAMES = Object.freeze([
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

export const SEASONAL_EVENT_EN = Object.freeze({
  'new-year': Object.freeze({
    labelEn: 'New Year (Oshogatsu)',
    designNameEn: 'Modern Japanese · Mt. Fuji & Gold Leaf',
    shortPeriodEn: 'Jan 1–Jan 10',
  }),
  setsubun: Object.freeze({
    labelEn: 'Setsubun',
    designNameEn: 'Lucky Beans & Friendly Oni',
    shortPeriodEn: 'Feb 1–Feb 3',
  }),
  'lunar-new-year': Object.freeze({
    labelEn: 'Lunar New Year',
    designNameEn: 'Red Lanterns & Golden Knots',
    shortPeriodEn: 'Late Jan–Mid Feb',
  }),
  valentine: Object.freeze({
    labelEn: "Valentine's Day",
    designNameEn: 'Strawberry Chocolate & Ribbon',
    shortPeriodEn: 'Feb 11–Feb 15',
  }),
  hinamatsuri: Object.freeze({
    labelEn: 'Hinamatsuri (Girls’ Day)',
    designNameEn: 'Peach Blossoms & Pastel Hishimochi',
    shortPeriodEn: 'Mar 1–Mar 4',
  }),
  sakura: Object.freeze({
    labelEn: 'Sakura & New School Year',
    designNameEn: 'Cherry Blossom Petals & Fresh Grade',
    shortPeriodEn: 'Mar 25–Apr 12',
  }),
  'kodomo-no-hi': Object.freeze({
    labelEn: "Children's Day",
    designNameEn: 'Blue Sky Koinobori & Origami Helmet',
    shortPeriodEn: 'May 1–May 6',
  }),
  tanabata: Object.freeze({
    labelEn: 'Tanabata (Star Festival)',
    designNameEn: 'Milky Way & Wish Strips',
    shortPeriodEn: 'Jul 1–Jul 8',
  }),
  'summer-festival': Object.freeze({
    labelEn: 'Summer Festival',
    designNameEn: 'Paper Fans & Summer Fireworks',
    shortPeriodEn: 'Aug 1–Aug 16',
  }),
  otsukimi: Object.freeze({
    labelEn: 'Otsukimi (Moon Viewing)',
    designNameEn: 'Full Moon, Rabbit & Dango',
    shortPeriodEn: 'Mid Sep–Early Oct',
  }),
  halloween: Object.freeze({
    labelEn: 'Halloween',
    designNameEn: 'Smiling Pumpkins & Magic Stars',
    shortPeriodEn: 'Oct 25–Nov 1',
  }),
  christmas: Object.freeze({
    labelEn: 'Christmas',
    designNameEn: 'Pine Tree & Sparkling Wreath',
    shortPeriodEn: 'Dec 18–Dec 26',
  }),
});

export function sanitizeUiLang(raw, fallback = DEFAULT_UI_LANG) {
  if (typeof raw !== 'string') return fallback;
  const norm = raw.trim().toLowerCase();
  if (norm === 'en' || norm.startsWith('en-') || norm.startsWith('en_')) return 'en';
  if (norm === 'ja' || norm.startsWith('ja-') || norm.startsWith('ja_')) return 'ja';
  return fallback;
}

export function detectInitialUiLang({ search = '', storage = null } = {}) {
  const safeSearch =
    typeof search === 'string'
      ? search
      : typeof window !== 'undefined'
        ? window.location?.search || ''
        : '';

  if (safeSearch) {
    try {
      const params = new URLSearchParams(safeSearch);
      const qLang = params.get('lang');
      if (qLang) {
        const parsed = sanitizeUiLang(qLang, '');
        if (parsed) {
          saveUiLang(parsed, { storage, syncDocument: true });
          return parsed;
        }
      }
    } catch {
      // ignore malformed query strings
    }
  }

  let resolvedStorage = storage;
  if (!resolvedStorage && typeof window !== 'undefined') {
    try {
      resolvedStorage = window.localStorage || null;
    } catch {
      resolvedStorage = null;
    }
  }

  if (resolvedStorage) {
    try {
      const saved = resolvedStorage.getItem(UI_LANG_STORAGE_KEY);
      if (saved) {
        const parsed = sanitizeUiLang(saved, '');
        if (parsed) {
          syncDocumentLang(parsed);
          return parsed;
        }
      }
    } catch {
      // ignore storage read errors
    }
  }

  syncDocumentLang(DEFAULT_UI_LANG);
  return DEFAULT_UI_LANG;
}

export function syncDocumentLang(lang) {
  const safe = sanitizeUiLang(lang);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = safe;
  }
  return safe;
}

export function saveUiLang(lang, { storage = null, syncDocument = true } = {}) {
  const safe = sanitizeUiLang(lang);
  let resolvedStorage = storage;
  if (!resolvedStorage && typeof window !== 'undefined') {
    try {
      resolvedStorage = window.localStorage || null;
    } catch {
      resolvedStorage = null;
    }
  }
  if (resolvedStorage) {
    try {
      resolvedStorage.setItem(UI_LANG_STORAGE_KEY, safe);
    } catch {
      // ignore storage quota errors
    }
  }
  if (syncDocument) {
    syncDocumentLang(safe);
  }
  return safe;
}

export function subscribeUiLangCrossTab(onChange) {
  if (typeof window === 'undefined' || typeof onChange !== 'function') {
    return () => {};
  }
  const handler = (e) => {
    if (e.key === UI_LANG_STORAGE_KEY && e.newValue) {
      const next = sanitizeUiLang(e.newValue, '');
      if (next) {
        syncDocumentLang(next);
        onChange(next);
      }
    }
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}

export function renderLanguageSwitcher({ lang = DEFAULT_UI_LANG, testId = 'ui-lang-switcher' } = {}) {
  const safe = sanitizeUiLang(lang);
  const safeTestId = String(testId || 'ui-lang-switcher').replace(/[^A-Za-z0-9_-]/g, '');
  return `
    <div class="ui-lang-switch" role="group" aria-label="${safe === 'en' ? 'Display language' : '表示言語の切替'}" data-testid="${safeTestId}">
      <button
        type="button"
        class="ui-lang-btn ${safe === 'ja' ? 'active' : ''}"
        data-action="set-ui-lang"
        data-lang="ja"
        data-testid="ui-lang-ja"
        aria-pressed="${safe === 'ja' ? 'true' : 'false'}">日本語</button>
      <button
        type="button"
        class="ui-lang-btn ${safe === 'en' ? 'active' : ''}"
        data-action="set-ui-lang"
        data-lang="en"
        data-testid="ui-lang-en"
        aria-pressed="${safe === 'en' ? 'true' : 'false'}">EN</button>
    </div>`;
}

export function formatGradeLabel(grade, lang = DEFAULT_UI_LANG) {
  const g = Number(grade) || 1;
  return sanitizeUiLang(lang) === 'en' ? `Grade ${g}` : `小学${g}年生`;
}

export function formatGradeShort(grade, lang = DEFAULT_UI_LANG) {
  const g = Number(grade) || 1;
  return sanitizeUiLang(lang) === 'en' ? `G${g}` : `小${g}`;
}

export function formatMascotName(mode, uiPrefs, lang = DEFAULT_UI_LANG) {
  const isEn = sanitizeUiLang(lang) === 'en';
  if (mode === 'corgi') {
    const raw = uiPrefs?.corgiName || 'こむぎ';
    if (!isEn) return raw;
    return raw === 'こむぎ' ? 'Komugi (こむぎ)' : raw;
  }
  if (mode === 'cat') {
    const raw = uiPrefs?.catName || 'もこ';
    if (!isEn) return raw;
    return raw === 'もこ' ? 'Moko (もこ)' : raw;
  }
  return isEn ? 'None' : 'なし';
}

export function formatRewardTitle(item, lang = DEFAULT_UI_LANG) {
  if (!item) return '';
  if (sanitizeUiLang(lang) === 'en') {
    return item.titleEn || item.titleJa || '';
  }
  return item.titleJa || item.titleEn || '';
}

export function getSeasonalEventLabels(event, lang = DEFAULT_UI_LANG) {
  if (!event) {
    return { label: '', designName: '', shortPeriod: '' };
  }
  if (sanitizeUiLang(lang) === 'en') {
    const en = SEASONAL_EVENT_EN[event.id];
    if (en) {
      return {
        label: en.labelEn,
        designName: en.designNameEn,
        shortPeriod: en.shortPeriodEn,
      };
    }
  }
  return {
    label: event.labelJa || '',
    designName: event.designNameJa || '',
    shortPeriod: event.shortPeriodJa || '',
  };
}

export function formatSeasonalRange(displayRangeJa, lang = DEFAULT_UI_LANG) {
  const raw = String(displayRangeJa || '');
  if (sanitizeUiLang(lang) !== 'en') return raw;
  return raw.replace(/〜/g, '–');
}

export function formatMonthHeading(year, month, lang = DEFAULT_UI_LANG) {
  if (sanitizeUiLang(lang) === 'en') {
    const name = EN_MONTH_NAMES[(Number(month) || 1) - 1] || String(month);
    return `${name} ${year}`;
  }
  return `${year}年 ${month}月`;
}
