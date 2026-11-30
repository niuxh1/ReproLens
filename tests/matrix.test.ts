import { describe, expect, it } from 'vitest';
import { aggregateRepeats, buildExperimentMatrix, evaluateMatrixClaim } from '../src/tools/matrix.js';
import type { Claim, ExperimentPlan, Run } from '../src/domain/types.js';

const now = '2026-11-30T00:00:00.000Z';

function plan(overrides: Partial<ExperimentPlan> = {}): ExperimentPlan {
  return {
    id: 'plan_c1', claim_id: 'C1', command: 'python run.py --seed {seed}', image: 'python:3.11-slim', work_dir: '.',
    seed: 42, expected_metric: 'accuracy', expected_value: 0.81, tolerance: { abs: 0.01, rel: 0 },
    metric_source: { kind: 'stdout_regex', pattern: 'accuracy=([0-9.]+)', key: 'accuracy' }, confirmed: true,
    ...overrides,
  };
}

function run(index: number, metric: number, seed = 42, overrides: Partial<Run> = {}): Run {
  return {
    run_id: `run_${index}`, claim_id: 'C1', plan_id: 'plan_c1', attempt: index + 1, runner: 'local',
    command: 'python run.py', work_dir: '.', status: 'succeeded', exit_code: 0, started_at: now, finished_at: now,
    duration_ms: 10, metric: { name: 'accuracy', value: metric, raw: String(metric) },
    requested_seed: seed, effective_seed: seed, ...overrides,
  };
}

describe('experiment matrix', () => {
  it('expands a plan into a seed matrix with a bounded repeat count', () => {
    const matrix = buildExperimentMatrix(plan(), { seeds: [1, 2, 3], datasets: ['main'] });
    expect(matrix.cells).toHaveLength(3);
    expect(matrix.cells.map((cell) => cell.seed)).toEqual([1, 2, 3]);
    expect(matrix.cells.every((cell) => cell.command.includes('--seed'))).toBe(true);
    expect(matrix.cells.every((cell) => cell.command !== 'python run.py --seed {seed}')).toBe(true);
  });

  it('falls back to the plan seed and refuses an empty or oversized matrix', () => {
    expect(buildExperimentMatrix(plan()).cells).toHaveLength(1);
    expect(buildExperimentMatrix(plan(), { seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9] }).cells).toHaveLength(8);
    expect(() => buildExperimentMatrix(plan(), { seeds: [], datasets: ['a', 'b'] })).toThrow(/at least one seed/i);
  });

  it('replaces an existing seed flag and dataset flag instead of appending duplicates', () => {
    const matrix = buildExperimentMatrix(plan({ command: 'python run.py --seed 7 --data toy.csv' }), { seeds: [11, 12], datasets: ['main.csv'] });
    expect(matrix.cells.map((cell) => cell.command)).toEqual([
      'python run.py --seed 11 --data main.csv',
      'python run.py --seed 12 --data main.csv',
    ]);
  });
  it('aggregates repeated metrics with mean, spread, and a confidence interval', () => {
    const summary = aggregateRepeats([run(0, 0.80), run(1, 0.82), run(2, 0.81)]);
    expect(summary.count).toBe(3);
    expect(summary.mean).toBeCloseTo(0.81, 5);
    expect(summary.min).toBeCloseTo(0.80, 5);
    expect(summary.max).toBeCloseTo(0.82, 5);
    expect(summary.stddev).toBeGreaterThan(0);
    expect(summary.ci95[0]).toBeLessThan(summary.mean);
    expect(summary.ci95[1]).toBeGreaterThan(summary.mean);
  });

  it('marks single-run claims as directional, not statistically confirmed', () => {
    const single = evaluateMatrixClaim(plan(), [run(0, 0.81)]);
    expect(single.verdict).toBe('PASS');
    expect(single.significance).toBe('directional');
    expect(single.repeat_count).toBe(1);
  });

  it('passes when every repeat is inside the tolerance', () => {
    const result = evaluateMatrixClaim(plan(), [run(0, 0.805), run(1, 0.815), run(2, 0.81)]);
    expect(result.verdict).toBe('PASS');
    expect(result.significance).toBe('repeated');
    expect(result.repeat_count).toBe(3);
  });

  it('downgrades a persistent mismatch to INCONCLUSIVE when repeats are too few', () => {
    const result = evaluateMatrixClaim(plan(), [run(0, 0.5)]);
    expect(result.verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(result.significance).toBe('directional');
    expect(result.rule).toContain('single');
  });

  it('requires the mean and the interval to support a NOT_REPRODUCED mismatch', () => {
    const result = evaluateMatrixClaim(plan(), [run(0, 0.5), run(1, 0.51), run(2, 0.49)]);
    expect(result.verdict).toBe('DIFFERENT');
    expect(result.significance).toBe('repeated');
    expect(result.mean).toBeCloseTo(0.5, 5);
    expect(result.rule).toContain('all');
  });

  it('refuses to verify a matrix when the runs do not belong to the plan', () => {
    const stray = run(0, 0.81, 42, { plan_id: 'plan_other' });
    const result = evaluateMatrixClaim(plan(), [stray]);
    expect(result.verdict).toBe('FAILED');
  });
});