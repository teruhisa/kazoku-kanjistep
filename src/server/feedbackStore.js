import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FEEDBACK_SCHEMA_VERSION = 'feedback-queue.v1';

export const FEEDBACK_STATUSES = Object.freeze([
  'queued',
  'dispatching',
  'implementing',
  'egm_review',
  'verifying',
  'published',
  'failed',
]);

export const ACTIVE_FEEDBACK_STATUSES = Object.freeze(
  new Set(['dispatching', 'implementing', 'egm_review', 'verifying'])
);

export const TERMINAL_FEEDBACK_STATUSES = Object.freeze(new Set(['published', 'failed']));

const ALLOWED_TRANSITIONS = Object.freeze({
  queued: new Set(['queued', 'dispatching', 'failed']),
  dispatching: new Set(['dispatching', 'implementing', 'queued', 'failed']),
  implementing: new Set(['implementing', 'egm_review', 'failed']),
  egm_review: new Set(['egm_review', 'implementing', 'verifying', 'failed']),
  verifying: new Set(['verifying', 'implementing', 'egm_review', 'published', 'failed']),
  published: new Set(['published']),
  failed: new Set(['failed']),
});

const MAX_TITLE_LEN = 120;
const MAX_DESCRIPTION_LEN = 4000;
const MAX_SHORT_TEXT_LEN = 400;
const MAX_SUMMARY_LEN = 2000;
const MAX_ELEMENTS = 8;
const MAX_HISTORY_ENTRIES = 30;
const MAX_ITEMS_STORED = 200;
const MAX_COORD_ABS = 20000;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

let tmpSaveCounter = 0;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function clampString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function toFiniteNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value * 10) / 10;
}

function sanitizeRect(raw) {
  if (!isPlainObject(raw)) return null;
  const x = toFiniteNumber(raw.x);
  const y = toFiniteNumber(raw.y);
  const width = toFiniteNumber(raw.width);
  const height = toFiniteNumber(raw.height);
  if (x === null || y === null || width === null || height === null) return null;
  if (Math.abs(x) > MAX_COORD_ABS || Math.abs(y) > MAX_COORD_ABS) return null;
  if (width <= 0 || height <= 0 || width > MAX_COORD_ABS || height > MAX_COORD_ABS) return null;
  return { x, y, width, height };
}

function sanitizeElementSummary(raw) {
  if (!isPlainObject(raw)) return null;
  const tag = clampString(raw.tag, 32).toLowerCase();
  if (!tag) return null;
  const rect = sanitizeRect(raw.rect);
  return {
    tag,
    testId: clampString(raw.testId, 80) || null,
    id: clampString(raw.id, 80) || null,
    className: clampString(raw.className, 160) || null,
    selector: clampString(raw.selector, 240).replace(/[\r\n]+/g, ' ') || null,
    text: clampString(raw.text, 160) || null,
    rect,
  };
}

export function sanitizeFeedbackRegion(raw) {
  if (!isPlainObject(raw)) return null;
  const rect = sanitizeRect(raw);
  if (!rect) return null;

  const viewportWidth = toFiniteNumber(raw.viewportWidth);
  const viewportHeight = toFiniteNumber(raw.viewportHeight);
  const selectionMode = raw.selectionMode === 'drag' ? 'drag' : 'click';
  const selector = clampString(raw.selector, 240).replace(/[\r\n]+/g, ' ') || null;
  const label = clampString(raw.label, 140).replace(/[\r\n]+/g, ' ') || null;

  const elements = [];
  if (Array.isArray(raw.elements)) {
    for (const entry of raw.elements) {
      if (elements.length >= MAX_ELEMENTS) break;
      const sanitized = sanitizeElementSummary(entry);
      if (sanitized) elements.push(sanitized);
    }
  }

  return {
    ...rect,
    viewportWidth: viewportWidth && viewportWidth > 0 && viewportWidth <= MAX_COORD_ABS ? viewportWidth : null,
    viewportHeight: viewportHeight && viewportHeight > 0 && viewportHeight <= MAX_COORD_ABS ? viewportHeight : null,
    selectionMode,
    selector,
    label,
    elements,
  };
}

export function sanitizeFeedbackContext(raw) {
  if (!isPlainObject(raw)) {
    return {
      designCandidate: null,
      grade: null,
      mode: null,
      itemId: null,
      vocab: null,
      attemptStatus: null,
      pathname: null,
    };
  }
  const grade =
    Number.isInteger(raw.grade) && raw.grade >= 1 && raw.grade <= 6 ? raw.grade : null;
  return {
    designCandidate: clampString(raw.designCandidate, 60) || null,
    grade,
    mode: raw.mode === 'reading' || raw.mode === 'writing' ? raw.mode : null,
    itemId: clampString(raw.itemId, 40) || null,
    vocab: clampString(raw.vocab, 40) || null,
    attemptStatus: clampString(raw.attemptStatus, 40) || null,
    pathname: clampString(raw.pathname, 120) || null,
  };
}

function deriveTitle(title, description) {
  const cleanTitle = clampString(title, MAX_TITLE_LEN);
  if (cleanTitle) return cleanTitle;
  const singleLine = description.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 72) return singleLine;
  return `${singleLine.slice(0, 69).trimEnd()}...`;
}

function createValidationError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function toPublicItem(item) {
  const cloned = JSON.parse(JSON.stringify(item));
  delete cloned.workerToken;
  return cloned;
}

function sanitizeStoredItem(raw) {
  if (!isPlainObject(raw) || typeof raw.id !== 'string' || !/^FB-\d{3,}$/.test(raw.id)) {
    return null;
  }
  const description = clampString(raw.description, MAX_DESCRIPTION_LEN);
  const region = sanitizeFeedbackRegion(raw.region);
  if (!description || !region) return null;

  const status = FEEDBACK_STATUSES.includes(raw.status) ? raw.status : 'queued';
  const egmVerdict = raw.egmVerdict === 'PASS' || raw.egmVerdict === 'FAIL' ? raw.egmVerdict : null;
  const egmRounds =
    Number.isInteger(raw.egmRounds) && raw.egmRounds >= 0 && raw.egmRounds <= 20
      ? raw.egmRounds
      : 0;

  const history = [];
  if (Array.isArray(raw.history)) {
    for (const h of raw.history.slice(-MAX_HISTORY_ENTRIES)) {
      if (isPlainObject(h) && FEEDBACK_STATUSES.includes(h.status)) {
        history.push({
          status: h.status,
          at: typeof h.at === 'string' ? h.at : new Date().toISOString(),
          message: clampString(h.message, MAX_SHORT_TEXT_LEN),
        });
      }
    }
  }

  return {
    id: raw.id,
    title: deriveTitle(raw.title, description),
    description,
    region,
    context: sanitizeFeedbackContext(raw.context),
    status,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    conversationId: clampString(raw.conversationId, 120) || null,
    workerToken: clampString(raw.workerToken, 128) || null,
    commitSha: clampString(raw.commitSha, 64) || null,
    summary: clampString(raw.summary, MAX_SUMMARY_LEN) || null,
    egmVerdict,
    egmSummary: clampString(raw.egmSummary, MAX_SUMMARY_LEN) || null,
    egmRounds,
    error: clampString(raw.error, MAX_SUMMARY_LEN) || null,
    dispatchWarning: clampString(raw.dispatchWarning, MAX_SHORT_TEXT_LEN) || null,
    publishedBuildId: clampString(raw.publishedBuildId, 120) || null,
    history,
  };
}

function timingSafeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class FeedbackStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'feedback-queue.json');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this._db = this._load();
  }

  _defaultDb() {
    return {
      schemaVersion: FEEDBACK_SCHEMA_VERSION,
      nextId: 1,
      items: [],
    };
  }

  _backupCorruptFile() {
    try {
      if (fs.existsSync(this.filePath)) {
        const backupPath = `${this.filePath}.corrupt.${Date.now()}`;
        fs.copyFileSync(this.filePath, backupPath);
      }
    } catch {
      // Best-effort backup only
    }
  }

  _load() {
    if (!fs.existsSync(this.filePath)) {
      return this._defaultDb();
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!isPlainObject(parsed)) {
        this._backupCorruptFile();
        return this._defaultDb();
      }
      const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
      const items = [];
      let maxNum = 0;
      const seenIds = new Set();
      for (const raw of rawItems) {
        const sanitized = sanitizeStoredItem(raw);
        if (!sanitized || seenIds.has(sanitized.id)) continue;
        seenIds.add(sanitized.id);
        items.push(sanitized);
        const num = Number.parseInt(sanitized.id.slice(3), 10);
        if (Number.isFinite(num) && num > maxNum) maxNum = num;
      }
      const persistedNext =
        Number.isInteger(parsed.nextId) && parsed.nextId > maxNum ? parsed.nextId : maxNum + 1;
      return {
        schemaVersion: FEEDBACK_SCHEMA_VERSION,
        nextId: Math.max(1, persistedNext),
        items: items.slice(-MAX_ITEMS_STORED),
      };
    } catch {
      this._backupCorruptFile();
      return this._defaultDb();
    }
  }

  _save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    tmpSaveCounter += 1;
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${tmpSaveCounter}.tmp`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify(this._db, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  _findInternal(id) {
    if (typeof id !== 'string' || !/^FB-\d{3,}$/.test(id)) return null;
    return this._db.items.find((it) => it.id === id) || null;
  }

  list() {
    return [...this._db.items].reverse().map(toPublicItem);
  }

  getById(id) {
    const found = this._findInternal(id);
    return found ? toPublicItem(found) : null;
  }

  getActiveItem() {
    const found = this._db.items.find((it) => ACTIVE_FEEDBACK_STATUSES.has(it.status));
    return found ? toPublicItem(found) : null;
  }

  getNextQueuedItem() {
    const found = this._db.items.find((it) => it.status === 'queued');
    return found ? toPublicItem(found) : null;
  }

  /**
   * Issues and persists a fresh per-job bearer token for an active worker run.
   * Never exposed through public `list()` or `getById()`.
   */
  issueWorkerToken(id) {
    const item = this._findInternal(id);
    if (!item) {
      throw createValidationError(`Feedback item '${id}' not found`, 404);
    }
    const token = crypto.randomBytes(24).toString('hex');
    item.workerToken = token;
    item.updatedAt = new Date().toISOString();
    this._save();
    return token;
  }

  getWorkerToken(id) {
    const item = this._findInternal(id);
    return item?.workerToken || null;
  }

  verifyWorkerToken(id, candidateToken) {
    const item = this._findInternal(id);
    if (!item || !item.workerToken) return false;
    return timingSafeEquals(item.workerToken, candidateToken);
  }

  /**
   * Reconciles ephemeral `'dispatching'` items left behind by an abrupt server
   * restart so the single-flight queue can never deadlock across reloads.
   */
  recoverInterruptedDispatching() {
    let recoveredCount = 0;
    const now = new Date().toISOString();
    for (const item of this._db.items) {
      if (item.status === 'dispatching') {
        item.status = 'queued';
        item.updatedAt = now;
        item.history.push({
          status: 'queued',
          at: now,
          message: 'Recovered interrupted dispatch after server restart',
        });
        if (item.history.length > MAX_HISTORY_ENTRIES) {
          item.history = item.history.slice(-MAX_HISTORY_ENTRIES);
        }
        recoveredCount += 1;
      }
    }
    if (recoveredCount > 0) {
      this._save();
    }
    return recoveredCount;
  }

  create(input) {
    if (!isPlainObject(input)) {
      throw createValidationError('Feedback payload must be a JSON object', 400);
    }
    const description = clampString(input.description, MAX_DESCRIPTION_LEN);
    if (!description) {
      throw createValidationError('Feedback description is required', 400);
    }
    if (input.title !== undefined && typeof input.title !== 'string') {
      throw createValidationError('Feedback title must be a string', 400);
    }
    const region = sanitizeFeedbackRegion(input.region);
    if (!region) {
      throw createValidationError(
        'Selected region must include finite x, y, width > 0, and height > 0',
        400
      );
    }
    const context = sanitizeFeedbackContext(input.context);

    const id = `FB-${String(this._db.nextId).padStart(3, '0')}`;
    this._db.nextId += 1;

    const now = new Date().toISOString();
    const item = {
      id,
      title: deriveTitle(input.title, description),
      description,
      region,
      context,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      conversationId: null,
      workerToken: null,
      commitSha: null,
      summary: null,
      egmVerdict: null,
      egmSummary: null,
      egmRounds: 0,
      error: null,
      dispatchWarning: null,
      publishedBuildId: null,
      history: [
        {
          status: 'queued',
          at: now,
          message: 'Submitted via in-app region selector',
        },
      ],
    };

    this._db.items.push(item);
    if (this._db.items.length > MAX_ITEMS_STORED) {
      this._db.items = this._db.items.slice(-MAX_ITEMS_STORED);
    }
    this._save();
    return toPublicItem(item);
  }

  updateStatus(id, patch) {
    if (!isPlainObject(patch)) {
      throw createValidationError('Status update payload must be a JSON object', 400);
    }
    const item = this._findInternal(id);
    if (!item) {
      throw createValidationError(`Feedback item '${id}' not found`, 404);
    }

    const nextStatus = patch.status !== undefined ? patch.status : item.status;
    if (patch.status !== undefined) {
      if (typeof patch.status !== 'string' || !FEEDBACK_STATUSES.includes(patch.status)) {
        throw createValidationError(
          `Invalid feedback status. Expected one of: ${FEEDBACK_STATUSES.join(', ')}`,
          400
        );
      }
      const allowed = ALLOWED_TRANSITIONS[item.status];
      if (!allowed || !allowed.has(nextStatus)) {
        throw createValidationError(
          `Invalid feedback transition from '${item.status}' to '${nextStatus}'`,
          409
        );
      }
    }

    const nextEgmVerdict =
      patch.egmVerdict !== undefined ? patch.egmVerdict : item.egmVerdict;
    if (
      patch.egmVerdict !== undefined &&
      patch.egmVerdict !== null &&
      patch.egmVerdict !== 'PASS' &&
      patch.egmVerdict !== 'FAIL'
    ) {
      throw createValidationError('egmVerdict must be "PASS", "FAIL", or null', 400);
    }

    const nextEgmRounds =
      patch.egmRounds !== undefined ? patch.egmRounds : item.egmRounds;
    if (
      patch.egmRounds !== undefined &&
      (!Number.isInteger(patch.egmRounds) || patch.egmRounds < 0 || patch.egmRounds > 20)
    ) {
      throw createValidationError('egmRounds must be an integer between 0 and 20', 400);
    }

    const nextCommitSha =
      patch.commitSha !== undefined
        ? patch.commitSha === null
          ? null
          : clampString(patch.commitSha, 64) || null
        : item.commitSha;

    // Server-side EGM & commit gate enforcement before allowing 'published'
    if (nextStatus === 'published') {
      if (nextEgmVerdict !== 'PASS') {
        throw createValidationError(
          'Cannot mark feedback as published without egmVerdict === "PASS"',
          409
        );
      }
      if (!Number.isInteger(nextEgmRounds) || nextEgmRounds < 1) {
        throw createValidationError(
          'Cannot mark feedback as published without at least 1 Elephant-Goldfish verification round',
          409
        );
      }
      if (!nextCommitSha || !COMMIT_SHA_RE.test(nextCommitSha)) {
        throw createValidationError(
          'Cannot mark feedback as published without a valid git commitSha',
          409
        );
      }
    }

    item.status = nextStatus;
    item.egmVerdict = nextEgmVerdict;
    item.egmRounds = nextEgmRounds;
    item.commitSha = nextCommitSha;

    if (patch.conversationId !== undefined) {
      item.conversationId =
        patch.conversationId === null ? null : clampString(patch.conversationId, 120) || null;
    }
    if (patch.summary !== undefined) {
      item.summary = patch.summary === null ? null : clampString(patch.summary, MAX_SUMMARY_LEN) || null;
    }
    if (patch.egmSummary !== undefined) {
      item.egmSummary =
        patch.egmSummary === null ? null : clampString(patch.egmSummary, MAX_SUMMARY_LEN) || null;
    }
    if (patch.error !== undefined) {
      item.error = patch.error === null ? null : clampString(patch.error, MAX_SUMMARY_LEN) || null;
    }
    if (patch.dispatchWarning !== undefined) {
      item.dispatchWarning =
        patch.dispatchWarning === null
          ? null
          : clampString(patch.dispatchWarning, MAX_SHORT_TEXT_LEN) || null;
    }
    if (patch.publishedBuildId !== undefined) {
      item.publishedBuildId =
        patch.publishedBuildId === null
          ? null
          : clampString(patch.publishedBuildId, 120) || null;
    }

    const now = new Date().toISOString();
    item.updatedAt = now;

    const historyMessage =
      typeof patch.message === 'string' && patch.message.trim()
        ? clampString(patch.message, MAX_SHORT_TEXT_LEN)
        : patch.status
          ? `Stage changed to ${patch.status}`
          : '';
    if (historyMessage) {
      item.history.push({
        status: item.status,
        at: now,
        message: historyMessage,
      });
      if (item.history.length > MAX_HISTORY_ENTRIES) {
        item.history = item.history.slice(-MAX_HISTORY_ENTRIES);
      }
    }

    this._save();
    return toPublicItem(item);
  }

  cancel(id, reason = 'Cancelled by user to unblock queue') {
    const item = this._findInternal(id);
    if (!item) {
      throw createValidationError(`Feedback item '${id}' not found`, 404);
    }
    if (item.status === 'published') {
      throw createValidationError(`Feedback item '${id}' is already published`, 409);
    }
    const now = new Date().toISOString();
    item.status = 'failed';
    item.workerToken = null;
    item.error = clampString(reason, MAX_SUMMARY_LEN) || 'Cancelled by user';
    item.updatedAt = now;
    item.history.push({
      status: 'failed',
      at: now,
      message: item.error,
    });
    if (item.history.length > MAX_HISTORY_ENTRIES) {
      item.history = item.history.slice(-MAX_HISTORY_ENTRIES);
    }
    this._save();
    return toPublicItem(item);
  }

  requeue(id, message = 'Re-queued for autonomous subagent implementation') {
    const item = this._findInternal(id);
    if (!item) {
      throw createValidationError(`Feedback item '${id}' not found`, 404);
    }
    if (item.status === 'published') {
      throw createValidationError(`Feedback item '${id}' is already published`, 409);
    }
    if (ACTIVE_FEEDBACK_STATUSES.has(item.status)) {
      throw createValidationError(`Feedback item '${id}' is already actively running`, 409);
    }
    const now = new Date().toISOString();
    item.status = 'queued';
    item.error = null;
    item.dispatchWarning = null;
    item.egmVerdict = null;
    item.egmSummary = null;
    item.egmRounds = 0;
    item.commitSha = null;
    item.workerToken = null;
    item.updatedAt = now;
    item.history.push({
      status: 'queued',
      at: now,
      message: clampString(message, MAX_SHORT_TEXT_LEN) || 'Re-queued',
    });
    if (item.history.length > MAX_HISTORY_ENTRIES) {
      item.history = item.history.slice(-MAX_HISTORY_ENTRIES);
    }
    this._save();
    return toPublicItem(item);
  }
}
