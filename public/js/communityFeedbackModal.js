/**
 * Single-responsibility client widget: Authenticated Family Feedback Modal.
 *
 * Mounted exclusively inside the authenticated Parent Portal (`/f/:id/parent` or local `/parent`),
 * never on the child's learning page or anonymously on the public landing page.
 * Sends `X-Parent-Key` (and Cloudflare Turnstile token when enabled) to the private inbox DO.
 * Supports Japanese (`ja`) and English (`en`) via `getLang()`.
 */

import {
  COMMUNITY_FEEDBACK_CATEGORIES,
  MAX_FEEDBACK_MESSAGE_LENGTH,
  MIN_FEEDBACK_MESSAGE_LENGTH,
  TURNSTILE_FEEDBACK_ACTION,
} from '../../src/domain/communityFeedback.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function detectDeviceHint() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const touchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touchPoints > 1)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  return 'Web';
}

let turnstileScriptPromise = null;
function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileScriptPromise) return turnstileScriptPromise;
  turnstileScriptPromise = new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        turnstileScriptPromise = null;
        resolve(null);
      }
    };
    script.onerror = () => {
      script.remove();
      turnstileScriptPromise = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });
  return turnstileScriptPromise;
}

export function createCommunityFeedbackModal({
  getSubmitEndpoint,
  getParentKey,
  getContext,
  getLang,
  onSubmitted,
} = {}) {
  let backdropEl = null;
  let configCache = null;
  let turnstileWidgetId = null;
  let turnstileToken = '';
  let selectedCategory = 'usability';
  let submitting = false;

  async function fetchConfig() {
    if (configCache) return configCache;
    try {
      const res = await fetch('/api/feedback-config', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        configCache = {
          turnstileEnabled: Boolean(data?.turnstileEnabled && data?.turnstileSiteKey),
          turnstileSiteKey: String(data?.turnstileSiteKey || ''),
          maxPerFamilyPerDay: Number(data?.maxPerFamilyPerDay) || 3,
        };
        return configCache;
      }
    } catch {
      // transient offline error: do NOT cache fallback permanently
    }
    return { turnstileEnabled: false, turnstileSiteKey: '', maxPerFamilyPerDay: 3 };
  }

  function close() {
    if (turnstileWidgetId !== null && window.turnstile?.remove) {
      try {
        window.turnstile.remove(turnstileWidgetId);
      } catch {
        // ignore
      }
    }
    turnstileWidgetId = null;
    turnstileToken = '';
    if (backdropEl) {
      backdropEl.remove();
      backdropEl = null;
    }
    document.removeEventListener('keydown', onKeyDown);
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      close();
    }
  }

  async function open() {
    close();
    selectedCategory = 'usability';
    submitting = false;
    turnstileToken = '';
    const en = typeof getLang === 'function' && getLang() === 'en';
    const cfg = await fetchConfig();
    const ctx = typeof getContext === 'function' ? getContext() : {};
    const gradeLabel = ctx?.grade ? (en ? `Grade ${ctx.grade}` : `小学${ctx.grade}年生`) : '';
    const deviceHint = detectDeviceHint();
    const metaPreview = [gradeLabel, deviceHint].filter(Boolean).join(en ? ' · ' : '・');

    backdropEl = document.createElement('div');
    backdropEl.className = 'cfb-backdrop';
    backdropEl.dataset.testid = 'cfb-modal-backdrop';
    backdropEl.innerHTML = `
      <div class="cfb-modal" role="dialog" aria-modal="true" aria-labelledby="cfb-modal-title" data-testid="cfb-modal">
        <div class="cfb-modal-head">
          <div>
            <h2 id="cfb-modal-title">${en ? 'Send Feedback' : 'ご意見・ご要望を送る'}</h2>
            <p class="cfb-modal-sub">${
              en
                ? 'Your message is reviewed privately by the developer to help improve the app.'
                : 'いただいたご意見は開発者が非公開で確認し、改善の参考にさせていただきます。'
            }</p>
          </div>
          <button type="button" class="cfb-close-btn" data-action="cfb-close" aria-label="${en ? 'Close' : '閉じる'}">✕</button>
        </div>

        <form class="cfb-form" data-testid="cfb-form" autocomplete="off">
          <div class="cfb-field">
            <span class="cfb-label">${en ? 'Category' : 'カテゴリ'}</span>
            <div class="cfb-cat-grid" role="radiogroup" aria-label="${en ? 'Feedback category' : 'フィードバックのカテゴリ'}">
              ${COMMUNITY_FEEDBACK_CATEGORIES.map(
                (cat, idx) => `
                  <button type="button"
                    class="cfb-cat-btn ${idx === 0 ? 'active' : ''}"
                    role="radio"
                    aria-checked="${idx === 0 ? 'true' : 'false'}"
                    data-action="cfb-select-cat"
                    data-cat="${escapeHtml(cat.id)}"
                    data-testid="cfb-cat-${escapeHtml(cat.id)}">
                    ${escapeHtml(en ? cat.labelEn : cat.labelJa)}
                  </button>`
              ).join('')}
            </div>
          </div>

          <div class="cfb-field">
            <div class="cfb-label-row">
              <label class="cfb-label" for="cfb-message-input">${
                en
                  ? `Message (${MIN_FEEDBACK_MESSAGE_LENGTH}–${MAX_FEEDBACK_MESSAGE_LENGTH} chars)`
                  : `内容（${MIN_FEEDBACK_MESSAGE_LENGTH}〜${MAX_FEEDBACK_MESSAGE_LENGTH}文字）`
              }</label>
              <span class="cfb-char-count" data-testid="cfb-char-count">0 / ${MAX_FEEDBACK_MESSAGE_LENGTH}</span>
            </div>
            <textarea
              id="cfb-message-input"
              name="message"
              rows="4"
              minlength="${MIN_FEEDBACK_MESSAGE_LENGTH}"
              maxlength="${MAX_FEEDBACK_MESSAGE_LENGTH}"
              placeholder="${
                en
                  ? 'e.g., Handwriting grading feels a bit strict, or a feature you would love to see...'
                  : '例：書き取りの判定がもう少しやさしいとうれしいです / こんな機能がほしい など'
              }"
              data-testid="cfb-message-input"
              required></textarea>
            <p class="cfb-privacy-note">${
              en
                ? `Note: Please do not include personal info such as names, schools, or contact details (up to ${cfg.maxPerFamilyPerDay} submissions per family per day).`
                : `※ お名前・学校名・連絡先などの個人情報は書かないでください（ご家族1日${cfg.maxPerFamilyPerDay}件まで送信できます）。`
            }</p>
          </div>

          <!-- Honeypot field (hidden from humans; traps automated spambots) -->
          <div class="cfb-hp-field" aria-hidden="true">
            <label for="cfb-website-hp">Website</label>
            <input id="cfb-website-hp" type="text" name="website" tabindex="-1" autocomplete="off" value="" />
          </div>

          <label class="cfb-checkbox-row">
            <input type="checkbox" name="includeContext" checked data-testid="cfb-include-context" />
            <span>${
              en
                ? `Include device info (${escapeHtml(metaPreview || 'Device type')}) — no personal info or family code is sent`
                : `環境情報（${escapeHtml(metaPreview || '端末種別')}）を添える（個人情報・家族コードは送信されません）`
            }</span>
          </label>

          ${
            cfg.turnstileEnabled
              ? '<div class="cfb-turnstile-wrap" data-testid="cfb-turnstile-mount"></div>'
              : ''
          }

          <div class="cfb-error" role="alert" data-testid="cfb-error" hidden></div>
          <div class="cfb-success" role="status" data-testid="cfb-success" hidden></div>

          <div class="cfb-actions">
            <button type="button" class="btn" data-action="cfb-close">${en ? 'Cancel' : 'キャンセル'}</button>
            <button type="submit" class="btn btn-primary" data-testid="cfb-submit-btn">${en ? 'Send' : '送信する'}</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdropEl);
    document.addEventListener('keydown', onKeyDown);

    const formEl = backdropEl.querySelector('[data-testid="cfb-form"]');
    const textareaEl = backdropEl.querySelector('[data-testid="cfb-message-input"]');
    const countEl = backdropEl.querySelector('[data-testid="cfb-char-count"]');
    const errEl = backdropEl.querySelector('[data-testid="cfb-error"]');
    const okEl = backdropEl.querySelector('[data-testid="cfb-success"]');
    const submitBtn = backdropEl.querySelector('[data-testid="cfb-submit-btn"]');

    backdropEl.addEventListener('click', (e) => {
      if (e.target === backdropEl) close();
    });
    backdropEl.querySelectorAll('[data-action="cfb-close"]').forEach((btn) => {
      btn.addEventListener('click', () => close());
    });

    backdropEl.querySelectorAll('[data-action="cfb-select-cat"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedCategory = btn.dataset.cat || 'usability';
        backdropEl.querySelectorAll('[data-action="cfb-select-cat"]').forEach((b) => {
          const active = b.dataset.cat === selectedCategory;
          b.classList.toggle('active', active);
          b.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      });
    });

    textareaEl?.addEventListener('input', () => {
      if (countEl) countEl.textContent = `${textareaEl.value.length} / ${MAX_FEEDBACK_MESSAGE_LENGTH}`;
    });

    if (cfg.turnstileEnabled && cfg.turnstileSiteKey) {
      const mountEl = backdropEl.querySelector('[data-testid="cfb-turnstile-mount"]');
      const ts = await loadTurnstileScript();
      if (!ts && mountEl && document.body.contains(mountEl)) {
        errEl.textContent = en
          ? 'Could not load bot verification. Please check your connection and try again.'
          : 'ボット対策モジュールの読み込みに失敗しました。通信環境をご確認のうえ再度お試しください。';
        errEl.hidden = false;
      } else if (ts && mountEl && document.body.contains(mountEl)) {
        turnstileWidgetId = ts.render(mountEl, {
          sitekey: cfg.turnstileSiteKey,
          action: TURNSTILE_FEEDBACK_ACTION,
          theme: 'light',
          callback: (token) => {
            turnstileToken = String(token || '');
          },
          'expired-callback': () => {
            turnstileToken = '';
          },
          'error-callback': () => {
            turnstileToken = '';
          },
        });
      }
    }

    formEl?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      errEl.hidden = true;
      okEl.hidden = true;

      const message = String(textareaEl?.value || '').trim();
      if (message.length < MIN_FEEDBACK_MESSAGE_LENGTH) {
        errEl.textContent = en
          ? `Please enter at least ${MIN_FEEDBACK_MESSAGE_LENGTH} characters.`
          : `ご意見は ${MIN_FEEDBACK_MESSAGE_LENGTH}文字以上で入力してください。`;
        errEl.hidden = false;
        return;
      }
      if (cfg.turnstileEnabled && !turnstileToken) {
        errEl.textContent = en
          ? 'Please wait for the anti-bot check to complete before sending.'
          : 'ボット対策の確認完了を待ってから送信してください。';
        errEl.hidden = false;
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = en ? 'Sending…' : '送信中…';

      try {
        const endpoint = typeof getSubmitEndpoint === 'function' ? getSubmitEndpoint() : '/api/community-feedback';
        const parentKey = typeof getParentKey === 'function' ? getParentKey() : '';
        const includeContext = Boolean(
          backdropEl.querySelector('[data-testid="cfb-include-context"]')?.checked
        );
        const website = String(backdropEl.querySelector('#cfb-website-hp')?.value || '');
        const headers = { 'Content-Type': 'application/json' };
        if (parentKey) headers['X-Parent-Key'] = parentKey;

        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            category: selectedCategory,
            message,
            includeContext,
            website,
            ...(cfg.turnstileEnabled ? { turnstileToken } : {}),
            context: {
              sourcePage: ctx?.sourcePage || 'parent',
              tab: ctx?.tab || '',
              grade: ctx?.grade || null,
              kanji: ctx?.kanji || '',
              deviceHint,
            },
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          let errText = data?.error || '';
          if (en) {
            if (res.status === 429) {
              errText = 'Too many submissions right now. Please wait a little before trying again.';
            } else if (res.status === 409) {
              errText = 'This feedback was already submitted recently.';
            } else if (res.status === 401 || res.status === 403) {
              errText = 'Verification failed. Please reload the Parent Portal and try again.';
            } else if (!errText || /[\u3040-\u30ff\u4e00-\u9fff]/.test(errText)) {
              errText = 'Failed to send feedback. Please check your message and try again.';
            }
          } else if (!errText) {
            errText = '送信に失敗しました。しばらくしてからお試しください。';
          }
          errEl.textContent = errText;
          errEl.hidden = false;
          if (turnstileWidgetId !== null && window.turnstile?.reset) {
            window.turnstile.reset(turnstileWidgetId);
            turnstileToken = '';
          }
          submitting = false;
          submitBtn.disabled = false;
          submitBtn.textContent = en ? 'Send' : '送信する';
          return;
        }

        okEl.textContent = en
          ? 'Thank you for your feedback! We will review it carefully.'
          : data?.messageJa || 'ご意見ありがとうございます！大切に確認いたします。';
        okEl.hidden = false;
        if (textareaEl) textareaEl.value = '';
        if (countEl) countEl.textContent = `0 / ${MAX_FEEDBACK_MESSAGE_LENGTH}`;
        if (typeof onSubmitted === 'function') {
          onSubmitted(data);
        }
        setTimeout(() => close(), 1400);
      } catch {
        errEl.textContent = en
          ? 'Network error — could not send feedback. Please check your connection.'
          : '通信エラーのため送信できませんでした。通信環境をご確認ください。';
        errEl.hidden = false;
        submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = en ? 'Send' : '送信する';
      }
    });

    textareaEl?.focus();
  }

  return { open, close };
}
