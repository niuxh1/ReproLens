import type { Project, ReproductionConclusion, ReproductionOutcome, Verdict } from '../domain/types.js';

export interface ConclusionOptions {
  exhausted?: boolean;
  executionFailed?: boolean;
}

const OUTCOME_LABELS: Record<ReproductionOutcome, string> = {
  REPRODUCED: '复现成功',
  PARTIALLY_REPRODUCED: '部分复现',
  NOT_REPRODUCED: '无法复现原始结果',
  INCONCLUSIVE: '证据不足',
  EXECUTION_FAILED: '执行失败',
};

const OUTCOME_STATEMENTS: Record<ReproductionOutcome, string> = {
  REPRODUCED: '所有选中主张均通过确定性规则核验，当前证据支持复现论文原始结果。',
  PARTIALLY_REPRODUCED: '部分选中主张复现成功，但仍有关键主张与论文原始结果存在差异；不能判定整篇论文完全复现。',
  NOT_REPRODUCED: '在重复运行与受控重试后，所有已完成核验的选中主张均稳定偏离论文原始结果，当前证据支持无法复现原始结果。',
  INCONCLUSIVE: '当前运行或核验证据不足，无法判断论文原始结果是否可以复现。',
  EXECUTION_FAILED: '实验执行在反思与重试预算耗尽后仍然失败，当前无法验证论文原始结果。',
};

export function decideReproductionConclusion(project: Project, options: ConclusionOptions = {}): ReproductionConclusion {
  const verifications = project.verifications?.length ? project.verifications : project.verification ? [project.verification] : [];
  const selectedIds = project.selected_claim_ids?.length
    ? [...new Set(project.selected_claim_ids)]
    : [...new Set(verifications.map((item) => item.claim_id))];
  const selectedSet = new Set(selectedIds);
  const current = verifications.filter((item) => !item.superseded);
  const relevant = selectedSet.size ? current.filter((item) => selectedSet.has(item.claim_id)) : current;
  const verdictCounts = countVerdicts(relevant);
  const expectedCount = selectedIds.length || relevant.length;
  const passCount = verdictCounts.PASS;
  const differentCount = verdictCounts.DIFFERENT;
  const insufficientCount = verdictCounts.INSUFFICIENT_EVIDENCE;
  const failedCount = verdictCounts.FAILED;
  const verifiedCount = relevant.length;
  const executionFailed = options.executionFailed ?? project.state === 'FAILED';
  const exhausted = Boolean(options.exhausted);

  const repeatedDifferent = relevant.filter((item) => item.verdict === 'DIFFERENT' && item.significance === 'repeated');
  const directionalDifferent = relevant.filter((item) => item.verdict === 'DIFFERENT' && item.significance !== 'repeated');
  let outcome: ReproductionOutcome;
  if (expectedCount > 0 && passCount === expectedCount) outcome = 'REPRODUCED';
  else if (verifiedCount < expectedCount || directionalDifferent.length > 0) outcome = 'INCONCLUSIVE';
  else if (passCount > 0) outcome = 'PARTIALLY_REPRODUCED';
  else if (repeatedDifferent.length > 0 && differentCount === repeatedDifferent.length && insufficientCount === 0 && failedCount === 0) outcome = 'NOT_REPRODUCED';
  else if (executionFailed) outcome = 'EXECUTION_FAILED';
  else outcome = 'INCONCLUSIVE';

  const attempts = project.runs?.length ?? 0;
  const reflectionRounds = project.reflections?.length ?? 0;
  const basis = [
    expectedCount ? `共 ${expectedCount} 条选中主张` : '尚无选中主张',
    `通过 ${passCount} 条`,
    `存在差异 ${differentCount} 条`,
    `证据不足 ${insufficientCount} 条`,
    `执行失败 ${failedCount} 条`,
    `运行 ${attempts} 次`,
    `反思 ${reflectionRounds} 轮`,
  ].join('，');

  return {
    outcome,
    label: OUTCOME_LABELS[outcome],
    statement: OUTCOME_STATEMENTS[outcome],
    basis: `${basis}。`,
    reflection_rounds: reflectionRounds,
    attempts,
    exhausted,
    decided_at: new Date().toISOString(),
  };
}

function countVerdicts(verifications: Array<{ verdict: Verdict }>): Record<Verdict, number> {
  return verifications.reduce<Record<Verdict, number>>((counts, item) => {
    counts[item.verdict] += 1;
    return counts;
  }, { PASS: 0, DIFFERENT: 0, INSUFFICIENT_EVIDENCE: 0, FAILED: 0 });
}