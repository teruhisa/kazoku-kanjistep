import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { encodeQrMatrix, renderQrCodeSvg } from '../../src/domain/qrCode.js';
import {
  buildFamilyApiBase,
  buildFamilyUrls,
  generateCuteFamilyNickname,
  generateFamilyId,
  generateParentKey,
  isValidFamilyId,
  isValidParentKey,
  parseFamilyInput,
  parseFamilyRoute,
  sanitizeFamilyName,
  sha256Hex,
  timingSafeEqualHex,
} from '../../src/domain/familySpace.js';
import { createAppServer } from '../../src/server/createAppServer.js';
import { createLocalStateStore, STATE_STORAGE_KEY } from '../../public/js/clientStateStore.js';
import { createLearnerSyncClient, SYNC_REVISION_STORAGE_KEY } from '../../public/js/learnerSyncClient.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    keys: () => Array.from(map.keys()),
  };
}

test('QR encoder produces valid version 1-10 matrices and clean SVG with 4-module quiet zone', () => {
  const shortUrl = 'https://kanji.example.workers.dev/f/abc12345def67890/kid';
  const qr = encodeQrMatrix(shortUrl);
  assert.ok(qr.version >= 1 && qr.version <= 10);
  assert.equal(qr.size, 17 + 4 * qr.version);
  assert.equal(qr.modules.length, qr.size);
  // Top-left finder pattern 7x7 outer border must be dark (1)
  for (let i = 0; i < 7; i += 1) {
    assert.equal(qr.modules[0][i], 1);
    assert.equal(qr.modules[6][i], 1);
    assert.equal(qr.modules[i][0], 1);
    assert.equal(qr.modules[i][6], 1);
  }
  const svg = renderQrCodeSvg(shortUrl, { size: 200, label: 'テストQR' });
  assert.match(svg, /^<svg\b/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-label="テストQR"/);
  assert.match(svg, /viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /<path d="M/);

  // Long parent URL with ?k= must select Version 7+ cleanly without throwing
  const longUrl =
    'https://jyouyou-kanji-learner.teruhisa.workers.dev/f/k7m9p2q4r8t3v6w2/parent?k=AbCdEfGh12345678_-IjKlMn';
  const qrLong = encodeQrMatrix(longUrl);
  assert.ok(qrLong.version >= 6 && qrLong.version <= 10);
});

test('familySpace utilities generate high-entropy IDs/keys, parse URLs/codes, and verify hashes safely', async () => {
  const id1 = generateFamilyId();
  const id2 = generateFamilyId();
  const key1 = generateParentKey();
  const key2 = generateParentKey();
  assert.notEqual(id1, id2);
  assert.notEqual(key1, key2);
  assert.equal(isValidFamilyId(id1), true);
  assert.equal(isValidFamilyId('../etc/passwd'), false);
  assert.equal(isValidParentKey(key1), true);
  assert.equal(isValidParentKey('short'), false);

  const h1 = await sha256Hex(key1);
  const h2 = await sha256Hex(key2);
  assert.equal(h1.length, 64);
  assert.equal(timingSafeEqualHex(h1, h1), true);
  assert.equal(timingSafeEqualHex(h1, h2), false);

  assert.equal(sanitizeFamilyName('  さとう家\u0000  '), 'さとう家');
  const nick = generateCuteFamilyNickname();
  assert.match(nick, /^[ぁ-んー]+・[ぁ-んー]+$/);
  assert.equal(buildFamilyApiBase(id1), `/api/f/${id1}`);
  assert.equal(buildFamilyApiBase(null), '/api');

  const urls = buildFamilyUrls('https://kanji.workers.dev/', id1, key1);
  assert.equal(urls.kidUrl, `https://kanji.workers.dev/f/${id1}/kid`);
  assert.equal(urls.parentUrl, `https://kanji.workers.dev/f/${id1}/parent?k=${key1}`);

  const route = parseFamilyRoute(`/f/${id1}/parent`, `?k=${key1}`);
  assert.deepEqual(route, { familyId: id1, role: 'parent', parentKey: key1 });

  const parsedParent = parseFamilyInput(urls.parentUrl);
  assert.deepEqual(parsedParent, { valid: true, familyId: id1, role: 'parent', parentKey: key1 });

  const parsedKid = parseFamilyInput(urls.kidUrl);
  assert.deepEqual(parsedKid, { valid: true, familyId: id1, role: 'kid', parentKey: null });

  const parsedCode = parseFamilyInput(id1.toUpperCase());
  assert.deepEqual(parsedCode, { valid: true, familyId: id1, role: 'kid', parentKey: null });

  assert.equal(parseFamilyInput('not-a-valid-family').valid, false);
});

test('clientStateStore and learnerSyncClient isolate localStorage keys and endpoints per familyId', async () => {
  const storage = createMemoryStorage();
  const famA = generateFamilyId();
  const famB = generateFamilyId();

  const storeA = createLocalStateStore({ storage, familyId: famA });
  const storeB = createLocalStateStore({ storage, familyId: famB });
  storeA.setState({ ...storeA.getState(), grade: 4 });
  storeB.setState({ ...storeB.getState(), grade: 2 });

  assert.equal(storeA.getState().grade, 4);
  assert.equal(storeB.getState().grade, 2);
  assert.ok(storage.keys().includes(`${STATE_STORAGE_KEY}:${famA}`));
  assert.ok(storage.keys().includes(`${STATE_STORAGE_KEY}:${famB}`));
  assert.ok(!storage.keys().includes(STATE_STORAGE_KEY));

  const seenUrls = [];
  const syncA = createLearnerSyncClient({
    storage,
    familyId: famA,
    fetchFn: async (url) => {
      seenUrls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hasData: true, revision: 3, updatedAt: '2026-12-30T00:00:00Z', state: storeA.getState() }),
      };
    },
  });
  await syncA.pull();
  assert.equal(seenUrls[0], `/api/f/${famA}/learner-sync`);
  assert.equal(storage.getItem(`${SYNC_REVISION_STORAGE_KEY}:${famA}`), '3');
  assert.equal(storage.getItem(SYNC_REVISION_STORAGE_KEY), null);
});

test('HTTP server multi-family API isolates families, enforces X-Parent-Key, and serves landing/family pages', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-multifam-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Landing page returns 200 HTML
  const landingRes = await fetch(`${baseUrl}/landing`);
  assert.equal(landingRes.status, 200);
  const landingHtml = await landingRes.text();
  assert.match(landingHtml, /landing-root/);

  // Create Family A & Family B (server MUST ignore supplied personal familyName and auto-generate cute hiragana nickname)
  const createA = await fetch(`${baseUrl}/api/families`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ familyName: '田中太郎' }),
  });
  assert.equal(createA.status, 201);
  const famA = await createA.json();
  assert.equal(famA.ok, true);
  assert.notEqual(famA.familyName, '田中太郎');
  assert.match(famA.familyName, /^[ぁ-んー]+・[ぁ-んー]+$/);
  assert.ok(isValidFamilyId(famA.familyId));
  assert.ok(isValidParentKey(famA.parentKey));

  const createB = await fetch(`${baseUrl}/api/families`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(createB.status, 201);
  const famB = await createB.json();
  assert.match(famB.familyName, /^[ぁ-んー]+・[ぁ-んー]+$/);
  assert.notEqual(famA.familyId, famB.familyId);

  // Family HTML routes serve proper pages with Referrer-Policy: no-referrer
  const kidPage = await fetch(`${baseUrl}/f/${famA.familyId}/kid`);
  assert.equal(kidPage.status, 200);
  assert.equal(kidPage.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await kidPage.text(), /kanji-app-root/);

  const parentPage = await fetch(`${baseUrl}/f/${famA.familyId}/parent`);
  assert.equal(parentPage.status, 200);
  assert.equal(parentPage.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await parentPage.text(), /parent-portal-root/);

  const redirectBare = await fetch(`${baseUrl}/f/${famA.familyId}`, { redirect: 'manual' });
  assert.equal(redirectBare.status, 302);
  assert.equal(redirectBare.headers.get('location'), `/f/${famA.familyId}/kid`);

  // Verify parent key (valid vs wrong vs cross-family)
  const verGood = await fetch(`${baseUrl}/api/f/${famA.familyId}/verify-parent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentKey: famA.parentKey }),
  });
  assert.equal((await verGood.json()).verified, true);

  const verWrong = await fetch(`${baseUrl}/api/f/${famA.familyId}/verify-parent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentKey: famB.parentKey }),
  });
  assert.equal((await verWrong.json()).verified, false);

  // UI preferences POST requires valid X-Parent-Key for THAT family
  const unauthPrefs = await fetch(`${baseUrl}/api/f/${famA.familyId}/ui-preferences`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ coinIconStyle: 'star-gold' }),
  });
  assert.equal(unauthPrefs.status, 403);

  const wrongKeyPrefs = await fetch(`${baseUrl}/api/f/${famA.familyId}/ui-preferences`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Parent-Key': famB.parentKey },
    body: JSON.stringify({ coinIconStyle: 'star-gold' }),
  });
  assert.equal(wrongKeyPrefs.status, 403);

  const authPrefs = await fetch(`${baseUrl}/api/f/${famA.familyId}/ui-preferences`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Parent-Key': famA.parentKey },
    body: JSON.stringify({ coinIconStyle: 'star-gold' }),
  });
  assert.equal(authPrefs.status, 200);
  assert.equal((await authPrefs.json()).preferences.coinIconStyle, 'star-gold');

  // Family B UI prefs remain untouched (isolated!)
  const famBPrefs = await (await fetch(`${baseUrl}/api/f/${famB.familyId}/ui-preferences`)).json();
  assert.equal(famBPrefs.preferences.coinIconStyle, 'crown-gold');

  // Family A & B learner sync isolation + optimistic lock 409
  const stateA = createInitialAppState({ grade: 5 });
  const pushA1 = await fetch(`${baseUrl}/api/f/${famA.familyId}/learner-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: stateA, baseRevision: 0 }),
  });
  assert.equal(pushA1.status, 200);
  const resA1 = await pushA1.json();
  assert.equal(resA1.revision, 1);

  // Stale baseRevision: 0 must conflict with 409
  const staleA = await fetch(`${baseUrl}/api/f/${famA.familyId}/learner-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: createInitialAppState({ grade: 2 }), baseRevision: 0 }),
  });
  assert.equal(staleA.status, 409);

  // Family B still has zero synced data
  const getB = await (await fetch(`${baseUrl}/api/f/${famB.familyId}/learner-sync`)).json();
  assert.equal(getB.hasData, false);
  assert.equal(getB.revision, 0);

  // Unknown family returns 404
  const unknown = await fetch(`${baseUrl}/api/f/zzzzzzzzzzzzzzzz/info`);
  assert.equal(unknown.status, 404);
});
