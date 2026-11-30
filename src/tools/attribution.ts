import type { ExperimentPlan, Run, Verification } from '../domain/types.js';

export type DivergenceCause = 'randomness' | 'environment' | 'data' | 'hyperparameter' | 'implementation' | 'evaluation' | 'unknown';

export interface DivergenceAttribution {
  primary: DivergenceCause;
  confidence: 'high' | 'medium' | 'low';
  evidence: string[];
  candidates: Array<{ cause: DivergenceCause; confidence: 'high' | 'medium' | 'low'; reason: string }>;
}

export interface Intervention {
  id: string;
  cause: DivergenceCause;
  onlyVariable: string;
  command: string;
  expectedSignal: string;
  preserveClaim: true;
  cost: 'low' | 'medium' | 'high';
  priority: number;
  tested?: boolean;
}

export function attributeDivergence(plan: ExperimentPlan, run: Run, verification: Verification): DivergenceAttribution {
  const candidates: DivergenceAttribution['candidates'] = [];
  const evidence: string[] = [];
  const output = `${run.stderr ?? ''}\n${run.stdout ?? ''}`;
  const lower = output.toLowerCase();

  const effectiveSeed = run.effective_seed;
  if (effectiveSeed !== undefined && effectiveSeed !== plan.seed) {
    candidates.push({ cause: 'randomness', confidence: 'high', reason: `effective seed ${effectiveSeed} differs from plan seed ${plan.seed}` });
    evidence.push(`seed mismatch: plan ${plan.seed}, run ${effectiveSeed} (source ${run.seed_source ?? 'unknown'})`);
  } else if (effectiveSeed === undefined && run.requested_seed === undefined && /non-?deterministic|cudnn.*benchmark|random seed not set/i.test(output)) {
    candidates.push({ cause: 'randomness', confidence: 'low', reason: 'the run reports non-deterministic behaviour without a fixed seed' });
  }

  if (lower.includes('modulenotfounderror') || lower.includes('no module named') || lower.includes('importerror') || lower.includes('cuda') && lower.includes('error')) {
    candidates.push({ cause: 'environment', confidence: 'high', reason: 'the runtime reports a missing dependency or device error' });
    evidence.push('dependency or device error found in run output');
  }
  if (run.gpu_detected === false && /\\bcuda\\b|\\bgpu\\b/i.test(output)) {
    candidates.push({ cause: 'environment', confidence: 'medium', reason: 'the image expects a GPU but the run used a CPU device' });
    evidence.push(`gpu_detected=${String(run.gpu_detected)} device=${run.gpu_device ?? 'unknown'}`);
  }

  if (/data|dataset|split|preprocess|corrupt|missing file/i.test(lower) && !/modulenotfound/i.test(lower)) {
    candidates.push({ cause: 'data', confidence: 'medium', reason: 'the run output references data, dataset, split, or preprocessing problems' });
    evidence.push('data-related output detected');
  }

  if (/learning_rate|lr=|batch|epoch|warmup|dropout|weight_decay|optimizer/i.test(lower)) {
    candidates.push({ cause: 'hyperparameter', confidence: 'low', reason: 'the run prints hyperparameters that may differ from the paper' });
    evidence.push('hyperparameter values present in run output');
  }

  if (/metric|accuracy|bleu|evaluate|eval/i.test(lower) && verification.verdict !== 'PASS') {
    candidates.push({ cause: 'evaluation', confidence: 'low', reason: 'the evaluation pipeline may compute the metric differently' });
    evidence.push('metric mismatch with an evaluation step present in the output');
  }

  if (candidates.length === 0) {
    candidates.push({ cause: 'implementation', confidence: 'medium', reason: 'no environment, seed, or data signal explains the gap' });
    evidence.push('no deterministic divergence signal found in run output');
  } else {
    candidates.push({ cause: 'implementation', confidence: 'low', reason: 'remaining gap may come from an implementation detail' });
  }

  const primary = [...candidates].sort((a, b) => rank(b.confidence) - rank(a.confidence))[0]!;
  return { primary: primary.cause, confidence: primary.confidence, evidence, candidates };
}

function rank(confidence: 'high' | 'medium' | 'low'): number {
  return confidence === 'high' ? 3 : confidence === 'medium' ? 2 : 1;
}

export function buildInterventionPlan(plan: ExperimentPlan, attribution: DivergenceAttribution): Intervention[] {
  const interventions: Intervention[] = [];
  const push = (cause: DivergenceCause, onlyVariable: string, command: string, expectedSignal: string, cost: Intervention['cost']): void => {
    interventions.push({
      id: `intervention_${interventions.length + 1}_${cause}`, cause, onlyVariable, command, expectedSignal,
      preserveClaim: true, cost,
      priority: rank(attribution.candidates.find((item) => item.cause === cause)?.confidence ?? 'low') * 10 - (cost === 'low' ? 5 : cost === 'medium' ? 2 : 0),
    });
  };

  if (attribution.candidates.some((item) => item.cause === 'randomness')) {
    push('randomness', 'seed', withSeed(plan.command, plan.seed), 'the metric moves toward the paper value when the plan seed is enforced', 'low');
  }
  if (attribution.candidates.some((item) => item.cause === 'environment')) {
    push('environment', 'runtime', `${plan.command} --dry-run-env`, 'the dependency or device report becomes consistent with the paper setup', 'low');
  }
  if (attribution.candidates.some((item) => item.cause === 'data')) {
    push('data', 'dataset', withDataset(plan.command, 'inputs/data'), 'the metric stabilises when the staged dataset matches the paper split', 'medium');
  }
  if (attribution.candidates.some((item) => item.cause === 'hyperparameter')) {
    push('hyperparameter', 'hyperparameters', plan.command, 'the metric responds to the paper hyperparameters and nothing else', 'high');
  }
  if (attribution.candidates.some((item) => item.cause === 'evaluation')) {
    push('evaluation', 'metric definition', plan.command, 'the evaluation script agrees with the metric definition in the paper', 'medium');
  }
  if (attribution.candidates.some((item) => item.cause === 'implementation')) {
    push('implementation', 'code', plan.command, 'the implementation change alone closes the metric gap', 'high');
  }
  return interventions.sort((a, b) => b.priority - a.priority);
}

export function selectNextIntervention(interventions: Intervention[]): Intervention | null {
  return interventions.find((intervention) => !intervention.tested) ?? null;
}

function withSeed(command: string, seed: number): string {
  if (/(--seed(?:=|\s+))("?[A-Za-z0-9_.-]+"?)/i.test(command)) return command.replace(/(--seed(?:=|\s+))("?[A-Za-z0-9_.-]+"?)/i, (_match, prefix: string) => `${prefix}${seed}`);
  return `${command} --seed ${seed}`;
}

function withDataset(command: string, dataset: string): string {
  if (/(--data(?:set)?(?:=|\s+))("?[^\s"]+"?)/i.test(command)) return command.replace(/(--data(?:set)?(?:=|\s+))("?[^\s"]+"?)/i, (_match, prefix: string) => `${prefix}${dataset}`);
  return `${command} --data ${dataset}`;
}