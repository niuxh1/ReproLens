import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, unlink } from 'node:fs/promises';
import { createWorkspaceArchive } from './archive.js';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import type { AgentReportSummary, Event, EvidenceRef, Project, Report, Verdict } from '../domain/types.js';
import { aggregateVerdict, assessReproducibility } from './assessment.js';
import { decideReproductionConclusion } from './conclusion.js';

const VERDICT_LABELS: Record<Verdict, string> = {
  PASS: '通过（PASS）',
  DIFFERENT: '存在差异（DIFFERENT）',
  INSUFFICIENT_EVIDENCE: '证据不足（INSUFFICIENT_EVIDENCE）',
  FAILED: '失败（FAILED）',
};

export async function buildReport(project: Project, events: Event[], agentSummary?: AgentReportSummary): Promise<Report> {
  const now = new Date().toISOString();
  const verifications = project.verifications?.length ? project.verifications : project.verification ? [project.verification] : [];
  const selectedClaimIds = project.selected_claim_ids?.length ? project.selected_claim_ids : undefined;
  const aggregate = aggregateVerdict(verifications, selectedClaimIds);
  const conclusion = project.conclusion ?? decideReproductionConclusion(project, { exhausted: false });
  const summary = aggregate
    ? `聚合规则核验结果：${VERDICT_LABELS[aggregate.verdict]}。共核验 ${verifications.length} 条主张；聚合规则为 ${aggregate.rule}。`
    : '该项目尚未产生规则核验结论。';
  const report: Report = {
    report_id: `report_${project.id}`,
    generated_at: now,
    summary,
    markdown: '',
    conclusion,
    evidence: await reportEvidence(project),
    assessment: assessReproducibility(project, events),
    ...(aggregate ? { aggregate_verdict: aggregate.verdict, aggregate_rule: aggregate.rule } : {}),
    ...(verifications.length ? { verifications } : {}),
    ...(agentSummary ? { agent_summary: agentSummary } : {}),
  };
  report.markdown = renderReportMarkdown(project, events, report);
  return report;
}

export async function exportPackage(project: Project, report: Report, events: Event[]): Promise<string> {
  const exportsDir = join(project.evidence_dir, 'exports');
  await mkdir(exportsDir, { recursive: true });
  const name = `${sanitizeFileName(project.id)}-reprolens-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
  const destination = join(exportsDir, name);
  const zip = new AdmZip();
  const verifications = project.verifications?.length ? project.verifications : project.verification ? [project.verification] : [];
  zip.addFile('project.json', Buffer.from(JSON.stringify(project, null, 2)));
  zip.addFile('events.json', Buffer.from(JSON.stringify(events, null, 2)));
  zip.addFile('report.md', Buffer.from(report.markdown));
  zip.addFile('verification.json', Buffer.from(JSON.stringify(verifications.length === 1 ? verifications[0] : project.verification ?? null, null, 2)));
  zip.addFile('verifications.json', Buffer.from(JSON.stringify(verifications, null, 2)));
  if (report.agent_summary) zip.addFile('agent-summary.md', Buffer.from(report.agent_summary.markdown));
  if (project.patch?.diff) zip.addFile('patch.diff', Buffer.from(project.patch.diff));
  await addIfFile(zip, project.paper_path, `paper/original/${basename(project.paper_path)}`);
  for (const page of project.paper.pages ?? []) {
    if (!page.image_path) continue;
    await addIfFile(zip, page.image_path, `paper/pages/page-${String(page.page_number).padStart(3, '0')}.png`);
  }
  for (const visual of project.paper.visuals ?? []) {
    if (visual.kind === 'page_render') continue;
    await addIfFile(zip, visual.path, `paper/visuals/${basename(visual.path)}`);
  }
  for (const run of project.runs ?? []) {
    for (const path of [run.stdout_path, run.stderr_path]) {
      if (!path) continue;
      const rel = relative(project.evidence_dir, path);
      if (rel.startsWith('..')) continue;
      await addIfFile(zip, path, `evidence/${rel.split('\\').join('/')}`);
    }
  }
  if (project.patch?.code_agent_log_path) {
    await addIfFile(zip, project.patch.code_agent_log_path, 'evidence/codeagent/agent.log');
  }

  let workspaceSnapshotBytes = 0;
  const workspaceSnapshot = join(tmpdir(), 'reprolens-workspace-' + Date.now() + '.tar.gz');
  try {
    await createWorkspaceArchive(project.workspace_path, workspaceSnapshot);
    const snapshotInfo = await stat(workspaceSnapshot);
    if (snapshotInfo.size <= 50 * 1024 * 1024) {
      zip.addFile('workspace/workspace.tar.gz', await readFile(workspaceSnapshot));
      workspaceSnapshotBytes = snapshotInfo.size;
    }
  } catch {
    // Workspace snapshots are best-effort; verification and logs remain available.
  } finally {
    await unlink(workspaceSnapshot).catch(() => undefined);
  }

  const pageHashes = [];
  for (const page of project.paper.pages ?? []) {
    if (!page.image_path) continue;
    const data = await readFile(page.image_path).catch(() => null);
    if (data) pageHashes.push({ page_number: page.page_number, sha256: sha256(data), size: data.length });
  }
  const checksums: Record<string, { sha256: string; size: number }> = {};
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const data = entry.getData();
    checksums[entry.entryName] = { sha256: sha256(data), size: data.length };
  }
  const checksumsJSON = JSON.stringify(checksums, null, 2);
  zip.addFile('checksums.json', Buffer.from(checksumsJSON));
  const manifest = {
    package_schema_version: 3,
    project_id: project.id,
    name: project.name,
    state: project.state,
    generated_at: report.generated_at,
    snapshot: verifications,
    aggregate_verdict: report.aggregate_verdict ?? null,
    aggregate_rule: report.aggregate_rule ?? null,
    patch: project.patch ?? null,
    run_count: project.runs?.length ?? 0,
    report_summary: report.summary,
    agent_summary: report.agent_summary ? {
      model: report.agent_summary.model,
      source: report.agent_summary.source,
      generated_at: report.agent_summary.generated_at,
      verdict: report.agent_summary.verdict ?? null,
    } : null,
    reproducibility: report.assessment ? {
      score: report.assessment.score,
      grade: report.assessment.grade,
      policy_version: report.assessment.policy_version,
    } : null,
    paper_sha256: project.paper.sha256 || null,
    page_hashes: pageHashes,
    evidence_hashes: (report.evidence ?? []).map((evidence) => ({ kind: evidence.kind, path: evidence.path, sha256: evidence.sha256 ?? null, size: evidence.size ?? null })),
    rule_versions: [...new Set(verifications.map((verification) => verification.rule_version ?? 1))],
    visual_evidence_count: (project.paper.pages ?? []).filter((page) => page.image_path).length,
    workspace_snapshot_bytes: workspaceSnapshotBytes,
    checksums_sha256: sha256(Buffer.from(checksumsJSON)),
  };
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
  await mkdir(dirname(destination), { recursive: true });
  zip.writeZip(destination);
  return destination;
}

export function renderReportMarkdown(project: Project, events: Event[], report: Report): string {
  const verification = project.verification;
  const verifications = report.verifications?.length ? report.verifications : verification ? [verification] : [];
  const selectedClaims = (project.claims ?? []).filter((claim) => claim.selected);
  const candidateCount = (project.claims ?? []).length - selectedClaims.length;
  const lines: string[] = [
    `# 实验复现报告：${project.name}`,
    '',
    '| 项目信息 | 内容 |',
    '| --- | --- |',
    `| 项目 ID | \`${project.id}\` |`,
    `| 论文标题 | ${escapeMarkdown(project.paper.title || '未识别')} |`,
    `| 工作流状态 | \`${project.state}\` |`,
    `| 论文文件 | \`${basename(project.paper_path)}\` |`,
    `| 代码仓库 | \`${basename(project.repo_path)}\` |`,
    `| 论文 SHA-256 | \`${project.paper.sha256 || '未记录'}\` |`,
    `| 报告生成时间 | ${report.generated_at} |`,
    `| 主 Agent 总结模型 | \`${report.agent_summary?.model ?? '尚未生成'}\` |`,
    `| 主 Agent 总结时间 | ${report.agent_summary?.generated_at ?? '尚未生成'} |`,
    '',
    '## 一、主 Agent 总结',
    '',
  ];

  if (report.agent_summary?.markdown.trim()) {
    lines.push(stripLeadingHeading(report.agent_summary.markdown), '');
    lines.push(`> 本总结由主 Agent（\`${report.agent_summary.model}\`，${report.agent_summary.source === 'model' ? '模型生成' : '确定性回退'}）生成，仅解释证据，不参与最终核验判定。`, '');
  } else {
    lines.push('主 Agent 总结尚未生成。请在主工作区点击“重新生成主 Agent 总结”。', '');
  }

  lines.push('## 二、自主复现结论', '');
  if (report.conclusion) {
    lines.push(
      `> **${report.conclusion.label}**`,
      '',
      report.conclusion.statement,
      '',
      `- 判定依据：${report.conclusion.basis}`,
      `- 反思轮次：\`${report.conclusion.reflection_rounds}\``,
      `- 运行次数：\`${report.conclusion.attempts}\``,
      `- 是否耗尽反思/重试预算：${report.conclusion.exhausted ? '是' : '否'}`,
      '',
    );
  } else {
    lines.push('尚未形成自主复现结论。', '');
  }
  lines.push('## 三、重复核验与统计意义', '');
  if (verifications.some((item) => item.significance)) {
    lines.push('| Claim | 重复次数 | 显著性 | 均值 | 极差 | 95% 区间 |', '| --- | ---: | --- | ---: | ---: | --- |');
    for (const item of verifications) {
      const ciLow = item.ci95?.[0];
      const ciHigh = item.ci95?.[1];
      const ciText = ciLow !== undefined && ciHigh !== undefined && Number.isFinite(ciLow) && Number.isFinite(ciHigh) ? `${formatNumber(ciLow)} ~ ${formatNumber(ciHigh)}` : '—';
      const mean = item.mean;
      const spread = item.spread;
      const meanText = mean !== undefined && Number.isFinite(mean) ? formatNumber(mean) : '—';
      const spreadText = spread !== undefined && Number.isFinite(spread) ? formatNumber(spread) : '—';
      lines.push(`| ${item.claim_id} | ${item.repeat_count ?? 1} | ${item.significance === 'repeated' ? '重复验证' : '单次方向性'} | ${meanText} | ${spreadText} | ${ciText} |`);
    }
    lines.push('', '> 单次运行只能给出方向性判断；只有重复后仍稳定偏离，才支持“无法复现原始结果”的结论。', '');
  } else {
    lines.push('本次未启用重复核验，结论仅为单次方向性判断。', '');
  }
  if (project.paper.structure?.tables.length) {
    lines.push('## 四、论文结构化证据', '');
    for (const table of project.paper.structure.tables) {
      lines.push(`### ${escapeMarkdown(table.caption)}`, '', `| ${table.columns.join(' | ')} |`, `| ${table.columns.map(() => '---').join(' | ')} |`);
      for (const row of table.rows) lines.push(`| ${row.join(' | ')} |`);
      lines.push('');
    }
  }
  lines.push('## 五、规则核验结论', '');
  if (verifications.length === 0) {
    lines.push('该项目尚未记录规则核验结果。', '');
  } else {
    lines.push(
      `> **${VERDICT_LABELS[report.aggregate_verdict ?? verifications[verifications.length - 1]!.verdict]}**`,
      '',
      `- 核验主张数：\`${verifications.length}\``,
      `- 聚合规则：\`${report.aggregate_rule ?? '最后一个 claim 的规则结果'}\``,
      '',
      '| Claim | 指标 | 期望 | 观测 | 绝对误差 | 容差 | Verdict |',
      '| --- | --- | ---: | ---: | ---: | --- | --- |',
      ...verifications.map((item) => `| ${item.claim_id} | ${item.metric} | ${formatNumber(item.expected)} | ${formatNumber(item.observed)} | ${formatNumber(Math.abs(item.observed - item.expected))} | abs=${item.tolerance.abs}; rel=${item.tolerance.rel} | ${item.verdict}${item.superseded ? '（已被后续重试取代）' : ''} |`),
      '',
      `${report.summary}`,
      '',
    );
  }

  if (report.assessment) {
    const assessment = report.assessment;
    lines.push(
      '## 六、证据成熟度评估', '',
      `> **证据成熟度评分：${assessment.score}/100 · ${assessment.grade} 级**`,
      '',
      '| 维度 | 得分 | 说明 |',
      '| --- | --- | --- |',
      ...assessment.factors.map((item) => `| ${item.label} | ${item.score}/${item.max} | ${item.detail} |`),
      '',
      ...(assessment.caps.length ? [`> 评分上限：${assessment.caps.join('；')}。`] : []),
      '> 该评分用于衡量证据与执行成熟度，不替代规则 verdict，也不等同于统计意义上的可复现性。',
      '',
    );
  }

  lines.push('## 七、实验主张', '');
  if (selectedClaims.length) {
    for (const claim of selectedClaims) {
      lines.push(
        `### ${claim.claim_id} · ${claim.metric}`,
        '',
        escapeMarkdown(claim.text),
        '',
        `- 论文期望值：\`${formatNumber(claim.expected_value)}\``,
        `- 绝对容差：\`${claim.tolerance.abs}\``,
        `- 相对容差：\`${claim.tolerance.rel}\``,
        `- 论文来源：\`${basename(claim.source.path)}:${claim.source.line}\``,
        ...(claim.source.page_number ? [`- PDF 页码：\`第 ${claim.source.page_number} 页\``] : []),
        ...(claim.source.quote ? [`- 原文引文：> ${escapeMarkdown(claim.source.quote)}`] : []),
        `- 来源校验：\`${claim.source.provenance ?? 'unverified'}\`${claim.source.provenance_reason ? `（${escapeMarkdown(claim.source.provenance_reason)}）` : ''}`,
        '',
      );
    }
  } else {
    lines.push('尚未选择实验主张。', '');
  }
  if (candidateCount > 0) {
    lines.push(`> 另有 ${candidateCount} 条未选中的候选主张保留在项目 JSON 与证据包中，未用于本次规则核验。`, '');
  }

  lines.push('## 八、实验计划', '');
  if (project.plans?.length) {
    for (const plan of project.plans) {
      lines.push(
        `### ${plan.claim_id} · ${plan.expected_metric}`,
        '',
        `- 运行命令：\`${plan.command}\``,
        `- 运行镜像：\`${plan.image}\``,
        `- 工作目录：\`${plan.work_dir}\``,
        `- 随机种子：\`${plan.seed}\``,
        `- 指标来源：\`${plan.metric_source.pattern ?? plan.metric_source.kind}\``,
        ...(plan.criteria?.length ? [`- 复合条件：\`${plan.aggregation ?? 'all'}\``, ...plan.criteria.map((criterion) => `  - ${criterion.id}: ${criterion.metric} ${criterion.operator} ${criterion.expected ?? `${criterion.lower}..${criterion.upper}`}`)] : []),
        `- 计划确认：${plan.confirmed ? '已确认' : '未确认'}`,
        '',
      );
    }
  } else {
    lines.push('尚未生成实验计划。', '');
  }

  lines.push('## 九、运行记录与反思', '');
  if (project.runs?.length) {
    for (const run of project.runs) {
      lines.push(
        `### 第 ${run.attempt} 次运行`,
        '',
        `- 状态：\`${run.status}\``,
        `- 执行器：\`${run.runner}\``,
        `- 退出码：\`${run.exit_code}\``,
        `- 耗时：\`${run.duration_ms} ms\``,
        `- 命令：\`${run.command}\``,
        `- GPU：${run.gpu ? '是' : '否'}`,
        ...(run.effective_seed !== undefined ? ['- 有效 seed：' + String(run.effective_seed) + '（来源：' + (run.seed_source ?? 'unknown') + '）'] : []),
        ...(run.gpu_device ? ['- GPU 设备：' + escapeMarkdown(run.gpu_device)] : []),
      );
      if (run.metric) lines.push(`- 提取指标：\`${run.metric.name}=${formatNumber(run.metric.value)}\``);
      if (run.remote_job_id) lines.push(`- 远程 Job：\`${run.remote_job_id}\``);
      if (run.failure_class) lines.push(`- 失败分类：\`${run.failure_class}\``, `- 根因摘要：${escapeMarkdown(run.failure_summary ?? '')}`);
      lines.push('');
    }
  } else {
    lines.push('尚未记录运行。', '');
  }

  lines.push('## 十、自动反思、归因与重试', '');
  if (project.reflections?.length) {
    lines.push('| 轮次 | Claim | 触发原因 | 首要归因 | 置信度 | Agent 动作 | 根因 |', '| ---: | --- | --- | --- | --- | --- | --- |');
    for (const reflection of project.reflections) {
      lines.push(`| ${reflection.attempt} | ${reflection.claim_id} | ${reflection.trigger} | ${reflection.attribution?.primary ?? '—'} | ${reflection.attribution?.confidence ?? '—'} | ${reflection.action} | ${escapeMarkdown(reflection.root_cause)} |`);
    }
    lines.push('', `> 共进行 ${project.reflections.length} 轮反思；自动修改仅在补丁通过路径与安全校验后应用。`, '');
  } else {
    lines.push('本次流程未触发自动反思，或项目使用人工审批模式。', '');
  }
  lines.push('## 十一、补丁与自动/人工审批', '');
  if (project.patch) {
    lines.push(
      `- 补丁状态：\`${project.patch.status}\``,
      `- 审批人：\`${project.patch.approved_by ?? '未记录'}\``,
      `- 诊断：${escapeMarkdown(project.patch.diagnosis.failure_class)} — ${escapeMarkdown(project.patch.diagnosis.root_cause)}`,
    );
    if (project.patch.code_agent) {
      lines.push(`- 代码 Agent：\`${project.patch.code_agent}\`${project.patch.code_agent_version ? `（${project.patch.code_agent_version}）` : ''}`);
      if (project.patch.code_agent_log_path) lines.push(`- Agent 日志：\`${project.patch.code_agent_log_path}\``);
    }
    lines.push('', '```diff', project.patch.diff.trim(), '```', '');
  } else {
    lines.push('本次流程未产生代码补丁。', '');
  }

  const notableEvents = events.filter((event) => event.type !== 'run_output');
  const outputEvents = events.filter((event) => event.type === 'run_output');
  lines.push('## 十二、关键事件日志', '');
  if (notableEvents.length) {
    for (const event of notableEvents) lines.push(`- \`#${event.seq}\` **${event.type}** — ${escapeMarkdown(event.message)}`);
    if (outputEvents.length) lines.push('', `> 运行过程共归档 ${outputEvents.length} 个流式输出块，全文保存在证据包中，不在报告正文重复展开。`);
  } else {
    lines.push('尚无关键事件。');
  }
  lines.push('');

  lines.push('## 十三、证据索引', '');
  if (report.evidence?.length) {
    for (const evidence of report.evidence) {
      const size = evidence.size === undefined ? '' : ` · ${formatBytes(evidence.size)}`;
      lines.push(`- ${evidenceLabel(evidence.kind)}：\`${evidence.path}\`${size}`);
    }
  } else {
    lines.push('尚无证据文件。');
  }
  lines.push('');

  return lines.join('\n');
}

function stripLeadingHeading(markdown: string): string {
  return markdown.trim().replace(/^##\s+主 Agent 总结\s*\n+/i, '').trim();
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+.!|>-])/g, '\\$1');
}

function evidenceDisplayPath(project: Project, path: string): string {
  const rel = relative(project.evidence_dir, path);
  return rel && !rel.startsWith('..') ? rel.split('\\').join('/') : basename(path);
}

function evidenceLabel(kind: string): string {
  return ({ stdout: '标准输出日志', stderr: '标准错误日志', patch: '补丁', code_agent_log: 'CodeAgent 日志' } as Record<string, string>)[kind] ?? kind;
}

async function reportEvidence(project: Project): Promise<EvidenceRef[]> {
  const refs: EvidenceRef[] = [];
  const seen = new Set<string>();
  const add = async (kind: string, path: string | undefined): Promise<void> => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    const info = await stat(path).catch(() => null);
    const data = info?.isFile() ? await readFile(path).catch(() => null) : null;
    refs.push({ kind, path, ...(info ? { size: info.size } : {}), ...(data ? { sha256: sha256(data) } : {}) });
  };
  for (const run of project.runs ?? []) {
    await add('stdout', run.stdout_path);
    await add('stderr', run.stderr_path);
  }
  if (project.patch?.code_agent_log_path) await add('code_agent_log', project.patch.code_agent_log_path);
  return refs.sort((a, b) => a.kind.localeCompare(b.kind));
}

async function addIfFile(zip: AdmZip, source: string, destination: string): Promise<void> {
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) return;
  zip.addFile(destination, await readFile(source));
}

function sanitizeFileName(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '-') || 'project';
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(8)));
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
