import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_EVENT_MODE,
  SEASONAL_EVENTS,
  findDayBeforeEvent,
  findScheduledEventForDate,
  getAnnualEventSchedule,
  getEventDateWindowForYear,
  getNextScheduledEvent,
  getSeasonalEventById,
  isEventActiveOnDate,
  isValidEventMode,
  resolveSeasonalEvent,
  sanitizeEventMode,
} from '../../src/domain/seasonalEvents.js';
import {
  getSeasonalCompanionGreeting,
  renderSeasonalHeroCorner,
  renderSeasonalTopBanner,
} from '../../public/js/seasonalDecor.js';
import { sanitizeUiPreferences } from '../../src/domain/uiPreferences.js';
import { createAppServer } from '../../src/server/createAppServer.js';

test('annual seasonal event registry defines 12 distinct chronological events with complete metadata', () => {
  assert.equal(SEASONAL_EVENTS.length, 12);
  const ids = new Set(SEASONAL_EVENTS.map((ev) => ev.id));
  assert.equal(ids.size, 12);

  const schedule2027 = getAnnualEventSchedule(2027);
  assert.equal(schedule2027.length, 12);
  for (let i = 1; i < schedule2027.length; i += 1) {
    assert.ok(
      schedule2027[i - 1].startDateKey <= schedule2027[i].startDateKey,
      `Schedule not chronological: ${schedule2027[i - 1].event.id} (${schedule2027[i - 1].startDateKey}) > ${schedule2027[i].event.id} (${schedule2027[i].startDateKey})`
    );
  }
  assert.equal(schedule2027[0].event.id, 'new-year');
  assert.equal(schedule2027[schedule2027.length - 1].event.id, 'christmas');

  for (const ev of SEASONAL_EVENTS) {
    assert.ok(ev.labelJa && ev.designNameJa && ev.titleJa && ev.subtitleJa && ev.badgeJa);
    assert.ok(ev.greetingCatJa && ev.greetingCorgiJa);
    assert.ok(isValidEventMode(ev.id));
    const banner = renderSeasonalTopBanner(ev, { year: 2027 });
    assert.ok(banner.includes(`data-seasonal-event="${ev.id}"`));
    assert.ok(!banner.includes('<script') && !banner.includes('onclick='));
    const corner = renderSeasonalHeroCorner(ev);
    assert.ok(corner.includes('se-hero-corner'));
    assert.equal(getSeasonalCompanionGreeting(ev, 'cat'), ev.greetingCatJa);
    assert.equal(getSeasonalCompanionGreeting(ev, 'corgi'), ev.greetingCorgiJa);
    assert.equal(getSeasonalCompanionGreeting(ev, 'none'), '');
  }
});

test('fixed and lunar calendar date rules resolve accurately across years', () => {
  assert.equal(findScheduledEventForDate('2026-12-31'), null);
  assert.equal(findScheduledEventForDate('2027-01-01')?.id, 'new-year');
  assert.equal(findScheduledEventForDate('2027-01-10')?.id, 'new-year');
  assert.equal(findScheduledEventForDate('2027-01-11'), null);

  // Setsubun (2/1..2/3) & Lunar New Year 2027 (2/5..2/12) & Valentine (2/11..2/15)
  assert.equal(findScheduledEventForDate('2027-02-03')?.id, 'setsubun');
  assert.equal(findScheduledEventForDate('2027-02-06')?.id, 'lunar-new-year');
  assert.equal(findScheduledEventForDate('2027-02-14')?.id, 'valentine');

  // 2026 Lunar New Year window is 2026-02-16..2026-02-23
  const lny2026 = getEventDateWindowForYear(getSeasonalEventById('lunar-new-year'), 2026);
  assert.equal(lny2026.startDateKey, '2026-02-16');
  assert.equal(lny2026.endDateKey, '2026-02-23');
  assert.equal(findScheduledEventForDate('2026-02-17')?.id, 'lunar-new-year');

  // Otsukimi 2027 (2027-09-13..2027-09-17) vs 2026 (2026-09-23..2026-09-27)
  assert.equal(findScheduledEventForDate('2027-09-15')?.id, 'otsukimi');
  assert.equal(findScheduledEventForDate('2026-09-25')?.id, 'otsukimi');

  // Halloween & Christmas (12/18..12/26)
  assert.equal(findScheduledEventForDate('2027-10-31')?.id, 'halloween');
  assert.equal(findScheduledEventForDate('2027-12-25')?.id, 'christmas');
  assert.equal(isEventActiveOnDate(getSeasonalEventById('christmas'), '2027-12-26'), true);
  assert.equal(isEventActiveOnDate(getSeasonalEventById('christmas'), '2027-12-27'), false);
});

test('day-before preview detects tomorrow start across year boundary and ignores active event', () => {
  const newYearEve = findDayBeforeEvent('2026-12-31');
  assert.ok(newYearEve);
  assert.equal(newYearEve.event.id, 'new-year');
  assert.equal(newYearEve.startDateKey, '2027-01-01');
  assert.equal(newYearEve.displayRangeJa, '1/1〜1/10');

  // On Jan 1 itself, new-year is already active, so day-before should be null
  assert.equal(findDayBeforeEvent('2027-01-01'), null);

  // Day before Setsubun
  const beforeSetsubun = findDayBeforeEvent('2027-01-31');
  assert.equal(beforeSetsubun?.event.id, 'setsubun');
  assert.equal(beforeSetsubun?.startDateKey, '2027-02-01');

  // Next scheduled event from Dec 31 is New Year in 1 day
  const nextEv = getNextScheduledEvent('2026-12-31');
  assert.equal(nextEv?.event.id, 'new-year');
  assert.equal(nextEv?.daysUntil, 1);
});

test('resolveSeasonalEvent handles auto, off, pinned override, and invalid modes safely', () => {
  assert.equal(DEFAULT_EVENT_MODE, 'auto');
  assert.equal(sanitizeEventMode('invalid-value'), 'auto');
  assert.equal(sanitizeEventMode('valentine'), 'valentine');
  assert.equal(sanitizeEventMode('off'), 'off');

  // Off suppresses even on Jan 1
  assert.equal(resolveSeasonalEvent({ dateKey: '2027-01-01', eventMode: 'off' }), null);
  // Auto activates on Jan 1, normal on Dec 31
  assert.equal(resolveSeasonalEvent({ dateKey: '2027-01-01', eventMode: 'auto' })?.id, 'new-year');
  assert.equal(resolveSeasonalEvent({ dateKey: '2026-12-31', eventMode: 'auto' }), null);
  // Pinned mode overrides any date
  assert.equal(resolveSeasonalEvent({ dateKey: '2026-06-15', eventMode: 'halloween' })?.id, 'halloween');

  // uiPreferences sanitizer keeps eventMode safe
  assert.equal(sanitizeUiPreferences({ eventMode: 'sakura' }).eventMode, 'sakura');
  assert.equal(sanitizeUiPreferences({ eventMode: '<script>' }).eventMode, 'auto');
});

test('POST /api/ui-preferences validates and persists eventMode', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-event-api-'));
  const srv = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const validRes = await fetch(`${baseUrl}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventMode: 'new-year' }),
    });
    assert.equal(validRes.status, 200);
    const validData = await validRes.json();
    assert.equal(validData.preferences.eventMode, 'new-year');

    const getRes = await fetch(`${baseUrl}/api/ui-preferences`);
    const getData = await getRes.json();
    assert.equal(getData.preferences.eventMode, 'new-year');

    const badRes = await fetch(`${baseUrl}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventMode: 'totally-invalid' }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
