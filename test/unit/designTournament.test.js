import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWeightedScore,
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  DESIGN_CANDIDATES,
  getCandidateBySlug,
  SCORING_RUBRIC,
  TOP_THREE_CANDIDATES,
} from '../../src/data/designCandidates.js';

test('10-to-3 Design Tournament contains 10 distinct candidates narrowed cleanly to 3 finalists', () => {
  // Rubric weights sum strictly to 1.0
  const weightSum = Object.values(SCORING_RUBRIC).reduce((s, r) => s + r.weight, 0);
  assert.ok(Math.abs(weightSum - 1.0) < 1e-9);

  assert.equal(DESIGN_CANDIDATES.length, 10);
  const ids = new Set(DESIGN_CANDIDATES.map((c) => c.id));
  assert.equal(ids.size, 10);

  assert.equal(TOP_THREE_CANDIDATES.length, 3);
  assert.deepEqual(
    TOP_THREE_CANDIDATES.map((c) => c.finalistKey),
    ['A', 'B', 'C']
  );

  for (const c of DESIGN_CANDIDATES) {
    assert.equal(c.weightedScore, computeWeightedScore(c.scores));
    if (c.status === 'finalist') {
      assert.ok(c.salvagedFromEliminated.length >= 2, `${c.id} salvages features from eliminated concepts`);
    } else {
      assert.ok(c.eliminatedReason && c.eliminatedReason.length > 10, `${c.id} explains elimination rationale`);
    }
  }

  assert.equal(DEFAULT_DESIGN_CANDIDATE_SLUG, 'pencil-workbench');
  assert.equal(getCandidateBySlug('pencil-workbench').finalistKey, 'B');
  assert.equal(getCandidateBySlug('nonexistent').slug, DEFAULT_DESIGN_CANDIDATE_SLUG);
  assert.equal(getCandidateBySlug('nonexistent').finalistKey, 'B');
});
