/**
 * Interactive 10→3 Product Design Prototype Studio (`/prototypes`).
 *
 * Lets the user:
 *  1. Inspect all 10 evaluated candidates (C01–C10), weighted rubric scores, and salvaged mechanics.
 *  2. Interact live with the Top 3 narrowed-down prototypes (A, B, C) in Reading or Writing 4×4 mode.
 *  3. Select and submit their winning design inline on the page (persisting to both `localStorage`
 *     and `POST /api/design-selection` without wiping learner progress).
 */

import { createLocalStateStore } from './clientStateStore.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG, isFinalistSlug } from '../../src/data/designCandidates.js';

const rootEl = document.getElementById('studio-root');
const localStore = createLocalStateStore();

let catalog = null;
let previewDesignSlug = DEFAULT_DESIGN_CANDIDATE_SLUG;
let previewMode = 'writing';
let previewGrade = 1;
let viewMode = 'single'; // 'single' | 'three-up'
let selectedChoiceSlug = DEFAULT_DESIGN_CANDIDATE_SLUG;
let notesDraft = '';
let saveBanner = null;

function sanitizeSavedSelection(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  if (!isFinalistSlug(raw.candidateSlug)) {
    return null;
  }
  return {
    candidateSlug: raw.candidateSlug,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 1000) : '',
    selectedAt: typeof raw.selectedAt === 'string' ? raw.selectedAt : null,
  };
}

function findFinalistBySlug(slug) {
  return (
    catalog.topThree.find((c) => c.slug === slug) ||
    catalog.topThree.find((c) => c.slug === DEFAULT_DESIGN_CANDIDATE_SLUG) ||
    catalog.topThree[0]
  );
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildEmbedUrl(slug) {
  return `/?embed=1&design=${encodeURIComponent(slug)}&grade=${previewGrade}&mode=${previewMode}`;
}

async function loadCatalog() {
  const res = await fetch('/api/design-candidates', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  catalog = await res.json();

  const serverSelection = sanitizeSavedSelection(catalog.savedSelection);
  const localSelection = sanitizeSavedSelection(localStore.getDesignSelection());
  const effectiveSelection = serverSelection || localSelection;
  const fallbackSlug = isFinalistSlug(catalog.activeDesignSlug)
    ? catalog.activeDesignSlug
    : DEFAULT_DESIGN_CANDIDATE_SLUG;

  catalog.savedSelection = effectiveSelection;
  selectedChoiceSlug = effectiveSelection?.candidateSlug || fallbackSlug;
  catalog.activeDesignSlug = selectedChoiceSlug;
  previewDesignSlug = selectedChoiceSlug;
  notesDraft = effectiveSelection?.notes || '';
  render();
}

async function submitDesignSelection() {
  try {
    const res = await fetch('/api/design-selection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidateSlug: selectedChoiceSlug,
        notes: notesDraft,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      saveBanner = { ok: false, message: data.error || `Could not save design choice (HTTP ${res.status}).` };
    } else {
      localStore.saveDesignSelection({
        candidateSlug: data.selection.candidateSlug,
        notes: data.selection.notes,
        selectedAt: data.selection.selectedAt,
      });
      catalog.savedSelection = data.selection;
      catalog.activeDesignSlug = data.selection.candidateSlug;
      saveBanner = {
        ok: true,
        message: `Saved & activated "${data.activeDesign.name}" (Finalist ${data.activeDesign.finalistKey}) at ${new Date(data.selection.selectedAt).toLocaleTimeString()}.`,
      };
    }
  } catch {
    const localRecord = localStore.saveDesignSelection({
      candidateSlug: selectedChoiceSlug,
      notes: notesDraft,
    });
    const activeDesign = findFinalistBySlug(localRecord.candidateSlug);
    catalog.savedSelection = localRecord;
    catalog.activeDesignSlug = localRecord.candidateSlug;
    saveBanner = {
      ok: true,
      message: `Saved "${activeDesign.name}" (Finalist ${activeDesign.finalistKey}) locally in this browser (offline — server sync skipped).`,
    };
  }
  render();
}

function renderTop3Cards() {
  return `
    <div class="top3-grid" data-testid="top3-cards-grid">
      ${catalog.topThree
        .map((c) => {
          const isPreview = c.slug === previewDesignSlug;
          const isSelected = c.slug === selectedChoiceSlug;
          const swatches = Object.values(c.palette)
            .map((hex) => `<span class="swatch" style="background:${esc(hex)}" title="${esc(hex)}"></span>`)
            .join('');
          const salvaged = c.salvagedFromEliminated
            .map((s) => `<li><strong>Salvaged from ${esc(s.from)}:</strong> ${esc(s.feature)}</li>`)
            .join('');
          return `
            <article class="finalist-card ${isSelected ? 'selected' : ''}" data-testid="finalist-card-${esc(c.finalistKey)}">
              <div class="finalist-top">
                <span class="finalist-badge">${esc(c.badge)}</span>
                <span class="score-pill">${c.weightedScore.toFixed(2)} / 5.0</span>
              </div>
              <div>
                <h3>Candidate ${esc(c.finalistKey)}: ${esc(c.name)}</h3>
                <div class="jp-name">${esc(c.japaneseName)}</div>
              </div>
              <div class="swatch-row">${swatches}</div>
              <p>${esc(c.tagline)}</p>
              <ul class="salvage-list">${salvaged}</ul>
              <div class="finalist-actions">
                <button type="button"
                  class="pill-btn ${isPreview && viewMode === 'single' ? 'active' : ''}"
                  data-action="preview-candidate"
                  data-slug="${esc(c.slug)}"
                  data-testid="preview-btn-${esc(c.finalistKey)}"
                  aria-pressed="${isPreview && viewMode === 'single' ? 'true' : 'false'}">
                  👁 Live Preview
                </button>
                <button type="button"
                  class="pill-btn ${isSelected ? 'primary' : ''}"
                  data-action="pick-candidate"
                  data-slug="${esc(c.slug)}"
                  data-testid="pick-btn-${esc(c.finalistKey)}"
                  aria-pressed="${isSelected ? 'true' : 'false'}">
                  ${isSelected ? '✓ Selected' : 'Select Candidate'}
                </button>
              </div>
            </article>`;
        })
        .join('')}
    </div>`;
}

function renderLivePreviewSection() {
  const activeCandidate = findFinalistBySlug(previewDesignSlug);

  const stageHtml =
    viewMode === 'three-up'
      ? `<div class="three-up-grid" data-testid="three-up-preview">
           ${catalog.topThree
             .map(
               (c) => `
             <div class="three-up-pane">
               <div class="live-preview-bar">
                 <span>Candidate ${esc(c.finalistKey)} · ${esc(c.name)}</span>
                 <span>${c.weightedScore.toFixed(2)}/5</span>
               </div>
               <iframe src="${buildEmbedUrl(c.slug)}" title="Live Prototype ${esc(c.name)}"></iframe>
             </div>`
             )
             .join('')}
         </div>`
      : `<div class="live-preview-shell" data-testid="single-live-preview">
           <div class="live-preview-bar">
             <span>Interactive Live Prototype: <strong>Candidate ${esc(activeCandidate.finalistKey)} — ${esc(activeCandidate.name)}</strong> (${previewMode === 'writing' ? 'Writing · 4×4 Apple Pencil' : 'Reading · Auto-Furigana'})</span>
             <a class="pill-btn" href="/?design=${encodeURIComponent(activeCandidate.slug)}&grade=${previewGrade}&mode=${previewMode}&preview=1" target="_blank" rel="noopener" data-testid="open-fullscreen-preview-link">Open Fullscreen ↗</a>
           </div>
           <iframe class="live-iframe" src="${buildEmbedUrl(activeCandidate.slug)}" title="Live Prototype ${esc(activeCandidate.name)}" data-testid="prototype-live-iframe"></iframe>
         </div>`;

  return `
    <section class="studio-card">
      <div class="section-head">
        <div>
          <h2>Interactive Top-3 Prototype Sandbox</h2>
          <span style="font-size:13px;color:var(--muted);">Try Reading furigana, English Hint Mode, 4×4 Apple Pencil writing, and Give-Up stroke order live below.</span>
        </div>
        <div class="pill-bar">
          <button type="button" class="pill-btn ${previewMode === 'reading' ? 'active' : ''}" data-action="set-preview-mode" data-mode="reading" aria-pressed="${previewMode === 'reading' ? 'true' : 'false'}">📖 Reading</button>
          <button type="button" class="pill-btn ${previewMode === 'writing' ? 'active' : ''}" data-action="set-preview-mode" data-mode="writing" aria-pressed="${previewMode === 'writing' ? 'true' : 'false'}">✏️ Writing (4×4)</button>
          <select id="preview-grade-select" class="pill-btn" aria-label="Preview Grade">
            ${[1, 2, 3, 4, 5, 6]
              .map((g) => `<option value="${g}" ${g === previewGrade ? 'selected' : ''}>Grade ${g} (小${g})</option>`)
              .join('')}
          </select>
          <button type="button" class="pill-btn ${viewMode === 'single' ? 'active' : ''}" data-action="set-view-mode" data-view="single" aria-pressed="${viewMode === 'single' ? 'true' : 'false'}">Focused View</button>
          <button type="button" class="pill-btn ${viewMode === 'three-up' ? 'active' : ''}" data-action="set-view-mode" data-view="three-up" aria-pressed="${viewMode === 'three-up' ? 'true' : 'false'}">3-Up Compare</button>
        </div>
      </div>
      ${stageHtml}
    </section>`;
}

function renderInlineSelectionForm() {
  return `
    <section class="studio-card selection-panel" data-testid="inline-design-selection-panel">
      <div class="section-head">
        <div>
          <h2>Select & Submit Your Preferred Product Design</h2>
          <span style="font-size:13px;color:var(--muted);">Choose directly here — no need to type your selection in chat. Submitting persists your choice and activates it in the main app.</span>
        </div>
      </div>

      <form id="design-selection-form" data-testid="design-selection-form">
        <div class="selection-radios">
          ${catalog.topThree
            .map((c) => {
              const checked = c.slug === selectedChoiceSlug;
              return `
                <label class="radio-card ${checked ? 'checked' : ''}" data-testid="radio-card-${esc(c.finalistKey)}">
                  <input type="radio"
                    name="candidateSlug"
                    value="${esc(c.slug)}"
                    ${checked ? 'checked' : ''}
                    data-testid="radio-input-${esc(c.finalistKey)}" />
                  <div>
                    <strong>Candidate ${esc(c.finalistKey)}: ${esc(c.name)}</strong>
                    <div style="font-size:12px;color:var(--muted);">${esc(c.japaneseName)} · Score ${c.weightedScore.toFixed(2)}</div>
                  </div>
                </label>`;
            })
            .join('')}
        </div>

        <label for="design-notes" style="display:block;font-size:12.5px;font-weight:700;margin-bottom:6px;">
          Optional design iteration notes (e.g., mix features from A + B, grid spacing, color preferences):
        </label>
        <textarea id="design-notes"
          class="notes-textarea"
          placeholder="Optional feedback for the next product design iteration…"
          data-testid="design-notes-input">${esc(notesDraft)}</textarea>

        <div class="submit-row">
          <button type="submit" class="submit-btn" data-testid="submit-design-selection-btn">
            ✓ Submit & Activate Selected Design
          </button>
          <a class="pill-btn primary" href="/" data-testid="launch-active-app-link">
            Launch Active Kanji App →
          </a>
        </div>
      </form>

      ${
        saveBanner
          ? `<div class="selection-status"
               data-testid="selection-confirmation"
               role="${saveBanner.ok ? 'status' : 'alert'}"${saveBanner.ok ? ' aria-live="polite"' : ''}
               style="${saveBanner.ok ? '' : 'background:#FEF2F2;color:#B91C1C;'}">
               ${esc(saveBanner.message)}
             </div>`
          : catalog.savedSelection
            ? `<div class="selection-status" data-testid="selection-confirmation" role="status" aria-live="polite">
                 Currently saved selection: <strong>${esc(catalog.savedSelection.candidateSlug)}</strong>
                 ${catalog.savedSelection.notes ? ` — "${esc(catalog.savedSelection.notes)}"` : ''}
               </div>`
            : ''
      }
    </section>`;
}

function render10CandidateMatrix() {
  const rows = catalog.allCandidates
    .map((c) => {
      const isFinalist = c.status === 'finalist';
      const rationale = isFinalist
        ? `Advanced as <strong>Candidate ${esc(c.finalistKey)}</strong> · Salvaged ${c.salvagedFromEliminated.length} mechanics from eliminated concepts.`
        : esc(c.eliminatedReason);
      return `
        <tr class="${isFinalist ? 'finalist-row' : ''}" data-testid="matrix-row-${esc(c.id)}">
          <td><strong>#${c.rank}</strong></td>
          <td><code>${esc(c.id)}</code></td>
          <td>
            <strong>${esc(c.name)}</strong><br/>
            <span style="font-size:12px;color:var(--muted);">${esc(c.japaneseName)}</span>
          </td>
          <td>${c.scores.childBilingualUx.toFixed(1)}</td>
          <td>${c.scores.mextPedagogy.toFixed(1)}</td>
          <td>${c.scores.pencilErgonomics.toFixed(1)}</td>
          <td>${c.scores.engineeringModularity.toFixed(1)}</td>
          <td><strong>${c.weightedScore.toFixed(2)}</strong></td>
          <td><span class="status-chip ${c.status}">${isFinalist ? `Top 3 (${esc(c.finalistKey)})` : 'Eliminated'}</span></td>
          <td style="max-width:310px;font-size:12.5px;color:var(--muted);">${rationale}</td>
        </tr>`;
    })
    .join('');

  return `
    <section class="studio-card" data-testid="ten-candidate-matrix">
      <div class="section-head">
        <div>
          <h2>Full 10-Candidate → Top-3 Narrowing Matrix</h2>
          <span style="font-size:13px;color:var(--muted);">
            Rubric weights: Child & Bilingual UX (30%) · MEXT G1–G6 Pedagogy (25%) · Apple Pencil & 4×4 Grid (25%) · SDUI Maintainability (20%)
          </span>
        </div>
      </div>
      <div class="matrix-table-wrap">
        <table class="matrix-table">
          <thead>
            <tr>
              <th>Rank</th>
              <th>ID</th>
              <th>Product Design Candidate</th>
              <th>Child UX</th>
              <th>MEXT</th>
              <th>4×4 Pencil</th>
              <th>SDUI</th>
              <th>Weighted</th>
              <th>Status</th>
              <th>Decision & Salvaged Mechanics</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
}

function wireEvents() {
  rootEl.querySelectorAll('[data-action="preview-candidate"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewDesignSlug = btn.dataset.slug;
      viewMode = 'single';
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pick-candidate"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedChoiceSlug = btn.dataset.slug;
      previewDesignSlug = btn.dataset.slug;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="set-preview-mode"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      previewMode = btn.dataset.mode;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="set-view-mode"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewMode = btn.dataset.view;
      render();
    });
  });

  const gradeSel = rootEl.querySelector('#preview-grade-select');
  if (gradeSel) {
    gradeSel.addEventListener('change', () => {
      previewGrade = Number(gradeSel.value);
      render();
    });
  }

  rootEl.querySelectorAll('input[name="candidateSlug"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      selectedChoiceSlug = radio.value;
      previewDesignSlug = radio.value;
      render();
    });
  });

  const notesEl = rootEl.querySelector('#design-notes');
  if (notesEl) {
    notesEl.addEventListener('input', () => {
      notesDraft = notesEl.value;
    });
  }

  const form = rootEl.querySelector('#design-selection-form');
  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submitDesignSelection();
    });
  }
}

function render() {
  rootEl.innerHTML = `
    <header class="studio-header">
      <div>
        <h1>Elementary Kanji Learner — 10→3 Product Design Prototype Studio</h1>
        <p>Generated 10 distinct product design concepts (C01–C10), scored & salvaged mechanics across 4 lenses, and built 3 live interactive prototypes for design iteration.</p>
      </div>
      <div class="pill-bar">
        <a class="pill-btn primary" href="/">← Open Active Kanji App</a>
      </div>
    </header>

    ${renderTop3Cards()}
    ${renderLivePreviewSection()}
    ${renderInlineSelectionForm()}
    ${render10CandidateMatrix()}
  `;

  wireEvents();
}

loadCatalog().catch((err) => {
  rootEl.innerHTML = `<div class="studio-card" role="alert"><h2>Failed to load design studio</h2><p>${esc(err.message)}</p></div>`;
});
