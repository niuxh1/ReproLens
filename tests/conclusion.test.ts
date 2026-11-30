import { describe, expect, it } from 'vitest';
import type { Project, Verification, Verdict } from '../src/domain/types.js';
import { decideReproductionConclusion } from '../src/tools/conclusion.js';

function verification(claimId: string, verdict: Verdict, significance: 'directional' | 'repeated' = 'repeated'): Verification {
  return {
    verification_id: `v_${claimId}_${verdict}_${significance}`,
    claim_id: claimId,
    metric: 'accuracy',
    expected: 0.81,
    observed: verdict === 'PASS' ? 0.81 : 0.5,
    tolerance: { abs: 0.01, rel: 0 },
    verdict,
    rule: verdict,
    repeat_count: significance === 'repeated' ? 3 : 1,
    significance,
    verified_at: new Date().toISOString(),
  };
}

function project(
  verdicts: Array<[string, Verdict]>,
  runs = 1,
  reflections = 0,
  directional = false,
): Project {
  const now = new Date().toISOString();
  return {
    id: 'proj_conclusion', name: 'Conclusion', state: 'COMPLETED',
    paper_path: 'paper.md', repo_path: '.', workspace_path: '.', evidence_dir: '.',
    budget: { max_runs: 3, max_seconds: 60, max_patches: 2 },
    paper: { title: 'Paper', text: '', source_path: 'paper.md', sha256: '', claims: [], parsed_at: now },
    repo: { root: '.', files: [], command_candidates: [], scanned_at: now },
    selected_claim_ids: verdicts.map(([claimId]) => claimId),
    verifications: verdicts.map(([claimId, value]) => verification(claimId, value, directional ? 'directional' : 'repeated')),
    runs: Array.from({ length: runs }, (_, index) => ({
      run_id: `run_${index}`, claim_id: 'C1', plan_id: 'plan_c1', attempt: index + 1, runner: 'local',
      command: 'python run.py', work_dir: '.', status: 'succeeded', exit_code: 0,
      started_at: now, finished_at: now, duration_ms: 1,
    })),
    reflections: Array.from({ length: reflections }, (_, index) => ({
      reflection_id: `reflection_${index}`, claim_id: 'C1', plan_id: 'plan_c1', run_id: `run_${index}`,
      attempt: index + 1, trigger: 'run_failed' as const, failure_class: 'seed_mismatch',
      root_cause: 'seed mismatch', confidence: 'high', action: 'auto_retry' as const,
      created_at: now,
    })),
    created_at: now, updated_at: now,
  };
}

describe('autonomous reproduction conclusion', () => {
  it('marks a paper as reproduced only when every selected claim passes', () => {
    const result = decideReproductionConclusion(project([['C1', 'PASS'], ['C2', 'PASS']]), { exhausted: false });
    expect(result.outcome).toBe('REPRODUCED');
    expect(result.label).toBe('复现成功');
    expect(result.attempts).toBe(1);
  });

  it('marks a paper as partially reproduced when only some claims pass', () => {
    const result = decideReproductionConclusion(project([['C1', 'PASS'], ['C2', 'DIFFERENT']]), { exhausted: true });
    expect(result.outcome).toBe('PARTIALLY_REPRODUCED');
    expect(result.label).toContain('部分复现');
    expect(result.exhausted).toBe(true);
  });

  it('marks a paper as not reproduced when all verified claims differ', () => {
    const result = decideReproductionConclusion(project([['C1', 'DIFFERENT']], 3, 2), { exhausted: true });
    expect(result.outcome).toBe('NOT_REPRODUCED');
    expect(result.label).toBe('无法复现原始结果');
    expect(result.statement).toContain('无法复现原始结果');
    expect(result.reflection_rounds).toBe(2);
  });

  it('downgrades a single-run mismatch to inconclusive instead of claiming a failed reproduction', () => {
    const result = decideReproductionConclusion(project([['C1', 'DIFFERENT']], 1, 0, true), { exhausted: false });
    expect(result.outcome).toBe('INCONCLUSIVE');
  });

  it('marks missing evidence as inconclusive instead of claiming a failed reproduction', () => {
    const result = decideReproductionConclusion(project([['C1', 'INSUFFICIENT_EVIDENCE']], 1, 1), { exhausted: false });
    expect(result.outcome).toBe('INCONCLUSIVE');
    expect(result.statement).toContain('证据不足');
  });

  it('marks an exhausted execution failure separately from a negative reproduction result', () => {
    const result = decideReproductionConclusion(project([], 3, 2), { exhausted: true, executionFailed: true });
    expect(result.outcome).toBe('EXECUTION_FAILED');
    expect(result.exhausted).toBe(true);
  });
});
