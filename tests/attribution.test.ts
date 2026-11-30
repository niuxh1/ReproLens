import { describe, expect, it } from 'vitest';
import type { ExperimentPlan, Run, Verification } from '../src/domain/types.js';
import { attributeDivergence, buildInterventionPlan, selectNextIntervention } from '../src/tools/attribution.js';

const now = '2026-11-30T00:00:00.000Z';

function plan(overrides: Partial<ExperimentPlan> = {}): ExperimentPlan {
  return {
    id: 'plan_c1', claim_id: 'C1', command: 'python train.py --seed 42', image: 'python:3.11-slim', work_dir: '.',
    seed: 42, expected_metric: 'accuracy', expected_value: 0.81, tolerance: { abs: 0.01, rel: 0 },
    metric_source: { kind: 'stdout_regex', pattern: 'accuracy=([0-9.]+)', key: 'accuracy' }, confirmed: true, ...overrides,
  };
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    run_id: 'run_1', claim_id: 'C1', plan_id: 'plan_c1', attempt: 1, runner: 'local', command: 'python train.py',
    work_dir: '.', status: 'succeeded', exit_code: 0, started_at: now, finished_at: now, duration_ms: 10,
    metric: { name: 'accuracy', value: 0.5, raw: '0.5' }, stdout: 'seed=7\n', ...overrides,
  };
}

function verification(observed = 0.5): Verification {
  return {
    verification_id: 'v1', claim_id: 'C1', metric: 'accuracy', expected: 0.81, observed, tolerance: { abs: 0.01, rel: 0 },
    verdict: 'DIFFERENT', rule: 'abs_error 0.31 > 0.01', verified_at: now, repeat_count: 3, significance: 'repeated',
  };
}

describe('divergence attribution', () => {
  it('blames randomness when the effective seed differs from the plan', () => {
    const attribution = attributeDivergence(plan(), run({ effective_seed: 7, seed_source: 'stdout' }), verification());
    expect(attribution.primary).toBe('randomness');
    expect(attribution.confidence).toBe('high');
    expect(attribution.evidence[0]).toContain('seed');
  });

  it('blames the environment when the run reports a missing dependency or a different device', () => {
    const attribution = attributeDivergence(plan(), run({ stderr: 'ModuleNotFoundError: No module named torch' }), verification());
    expect(attribution.primary).toBe('environment');
    const gpu = attributeDivergence(plan(), run({ gpu_detected: false, gpu_device: 'cpu', stderr: 'CUDA error: no CUDA-capable device is detected' }), verification());
    expect(gpu.primary).toBe('environment');
  });

  it('treats an implementation mismatch as the default when nothing else explains the gap', () => {
    const attribution = attributeDivergence(plan(), run({ effective_seed: 42 }), verification());
    expect(attribution.primary).toBe('implementation');
    expect(attribution.confidence).toBe('medium');
  });

  it('builds one minimal intervention per plausible cause, never touching the claim or tolerance', () => {
    const interventions = buildInterventionPlan(plan(), attributeDivergence(plan(), run({ effective_seed: 7 }), verification()));
    expect(interventions.length).toBeGreaterThan(0);
    for (const intervention of interventions) {
      expect(intervention.onlyVariable).toBeTruthy();
      expect(intervention.preserveClaim).toBe(true);
      expect(intervention.command).not.toMatch(/expected|tolerance|claim/i);
    }
  });

  it('prioritises the highest-confidence, cheapest intervention', () => {
    const interventions = buildInterventionPlan(plan(), attributeDivergence(plan(), run({ effective_seed: 7 }), verification()));
    const next = selectNextIntervention(interventions);
    expect(next?.cause).toBe('randomness');
    expect(next?.priority).toBeGreaterThan(0);
  });

  it('marks the search as exhausted once every plausible cause was tested', () => {
    const attribution = attributeDivergence(plan(), run({ effective_seed: 7 }), verification());
    const interventions = buildInterventionPlan(plan(), attribution);
    const exhausted = interventions.map((intervention) => ({ ...intervention, tested: true }));
    expect(selectNextIntervention(exhausted)).toBeNull();
  });
});