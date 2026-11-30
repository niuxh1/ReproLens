import type { ExperimentPlan, Run, Verdict } from '../domain/types.js';

export const MAX_MATRIX_CELLS = 8;

export interface MatrixCell {
  cell_id: string;
  seed: number;
  dataset?: string;
  command: string;
}

export interface ExperimentMatrix {
  plan_id: string;
  cells: MatrixCell[];
}

export interface RepeatSummary {
  count: number;
  mean: number;
  min: number;
  max: number;
  stddev: number;
  ci95: [number, number];
}

export type MatrixSignificance = 'directional' | 'repeated';

export interface MatrixEvaluation {
  verdict: Verdict;
  rule: string;
  significance: MatrixSignificance;
  repeat_count: number;
  mean: number;
  spread: number;
  ci95: [number, number];
}

export interface MatrixOptions {
  seeds?: number[];
  datasets?: string[];
  repeats?: number;
}

const T_CRITICAL = { 2: 12.706, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365 };

export function buildExperimentMatrix(plan: ExperimentPlan, options: MatrixOptions = {}): ExperimentMatrix {
  const requestedSeeds = options.seeds === undefined ? [plan.seed] : options.seeds;
  if (requestedSeeds.length === 0) throw new Error('experiment matrix requires at least one seed');
  const seeds = requestedSeeds.slice(0, MAX_MATRIX_CELLS);
  const datasets = options.datasets?.length ? options.datasets.slice(0, Math.max(1, Math.floor(MAX_MATRIX_CELLS / seeds.length))) : [undefined];
  const cells: MatrixCell[] = [];
  for (const dataset of datasets) {
    for (const seed of seeds) {
      if (cells.length >= MAX_MATRIX_CELLS) break;
      cells.push({
        cell_id: `cell_${dataset ?? 'default'}_${seed}`,
        seed,
        ...(dataset ? { dataset } : {}),
        command: renderMatrixCommand(plan.command, seed, dataset),
      });
    }
  }
  return { plan_id: plan.id, cells };
}

export function renderMatrixCommand(command: string, seed: number, dataset?: string): string {
  let rendered = command;
  if (/\{seed\}/i.test(rendered)) {
    rendered = rendered.replace(/\{seed\}/gi, String(seed));
  } else {
    const seedFlag = /(--seed)(\s+|=)(-?[A-Za-z0-9_.]+)/i;
    rendered = seedFlag.test(rendered)
      ? rendered.replace(seedFlag, (_match, flag: string, sep: string) => `${flag}${sep}${seed}`)
      : `${rendered} --seed ${seed}`;
  }
  if (dataset) {
    if (/\{dataset\}/i.test(rendered)) rendered = rendered.replace(/\{dataset\}/gi, dataset);
    else {
      const dataFlag = /(--data(?:set)?)(\s+|=)(-?[A-Za-z0-9_./-]+)/i;
      rendered = dataFlag.test(rendered)
        ? rendered.replace(dataFlag, (_match, flag: string, sep: string) => `${flag}${sep}${dataset}`)
        : `${rendered} --data ${dataset}`;
    }
  }
  return rendered;
}

export function aggregateRepeats(runs: Run[]): RepeatSummary {
  const values = runs.map((run) => run.metric?.value).filter((value): value is number => Number.isFinite(value));
  if (values.length === 0) return { count: 0, mean: Number.NaN, min: Number.NaN, max: Number.NaN, stddev: Number.NaN, ci95: [Number.NaN, Number.NaN] };
  const count = values.length;
  const mean = values.reduce((sum, value) => sum + value, 0) / count;
  const variance = count > 1 ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (count - 1) : 0;
  const stddev = Math.sqrt(variance);
  const critical = T_CRITICAL[count as keyof typeof T_CRITICAL] ?? 1.96;
  const halfWidth = count > 1 ? critical * (stddev / Math.sqrt(count)) : 0;
  return { count, mean, min: Math.min(...values), max: Math.max(...values), stddev, ci95: [mean - halfWidth, mean + halfWidth] };
}

export function evaluateMatrixClaim(plan: ExperimentPlan, runs: Run[]): MatrixEvaluation {
  const bound = runs.filter((run) => run.plan_id === plan.id);
  if (bound.length !== runs.length || bound.length === 0) {
    return { verdict: 'FAILED', rule: 'no runs are bound to this experiment plan', significance: 'directional', repeat_count: 0, mean: Number.NaN, spread: Number.NaN, ci95: [Number.NaN, Number.NaN] };
  }
  const failed = bound.filter((run) => run.status !== 'succeeded' || run.exit_code !== 0);
  if (failed.length) {
    return { verdict: 'FAILED', rule: `${failed.length}/${bound.length} runs did not complete successfully`, significance: 'directional', repeat_count: bound.length, mean: Number.NaN, spread: Number.NaN, ci95: [Number.NaN, Number.NaN] };
  }
  const summary = aggregateRepeats(bound);
  if (summary.count === 0) {
    return { verdict: 'INSUFFICIENT_EVIDENCE', rule: 'no finite metric value was observed', significance: 'directional', repeat_count: 0, mean: Number.NaN, spread: Number.NaN, ci95: [Number.NaN, Number.NaN] };
  }
  const significance: MatrixSignificance = summary.count >= 3 ? 'repeated' : 'directional';
  const expected = plan.expected_value;
  const { abs, rel } = plan.tolerance;
  const boundarySlack = Math.max(1e-9, Math.abs(expected) * 1e-12);
  const within = (value: number): boolean => abs > 0 ? Math.abs(value - expected) <= abs + boundarySlack : rel > 0 && expected !== 0 ? Math.abs(value - expected) / Math.abs(expected) <= rel + 1e-12 : Math.abs(value - expected) <= boundarySlack;
  const allInside = bound.every((run) => run.metric && within(run.metric.value));
  const meanInside = within(summary.mean);
  const spread = summary.max - summary.min;
  const rule = `mean ${summary.mean.toPrecision(6)} (n=${summary.count}, spread ${spread.toPrecision(4)}) vs expected ${expected.toPrecision(6)}; significance=${significance}`;
  if (significance === 'directional') {
    return meanInside
      ? { verdict: 'PASS', rule: `${rule}; single run is directional only`, significance, repeat_count: summary.count, mean: summary.mean, spread, ci95: summary.ci95 }
      : { verdict: 'INSUFFICIENT_EVIDENCE', rule: `${rule}; a single mismatch cannot conclude NOT_REPRODUCED`, significance, repeat_count: summary.count, mean: summary.mean, spread, ci95: summary.ci95 };
  }
  if (allInside && meanInside) {
    return { verdict: 'PASS', rule: `${rule}; all ${summary.count} repeats are inside tolerance`, significance, repeat_count: summary.count, mean: summary.mean, spread, ci95: summary.ci95 };
  }
  const allOutside = bound.every((run) => run.metric && !within(run.metric.value));
  if (allOutside && !meanInside) {
    return { verdict: 'DIFFERENT', rule: `${rule}; all ${summary.count} repeats differ from the paper value`, significance, repeat_count: summary.count, mean: summary.mean, spread, ci95: summary.ci95 };
  }
  return { verdict: 'INSUFFICIENT_EVIDENCE', rule: `${rule}; repeats disagree, so the evidence is not conclusive`, significance, repeat_count: summary.count, mean: summary.mean, spread, ci95: summary.ci95 };
}

export function matrixVerdictToConclusionSignificance(verdict: Verdict, significance: MatrixSignificance): Verdict {
  return verdict === 'DIFFERENT' && significance !== 'repeated' ? 'INSUFFICIENT_EVIDENCE' : verdict;
}