import type { State } from '../domain/state.js';
import type { Event, Verdict } from '../domain/types.js';

export type TuiCommandName =
  | 'help' | 'quit' | 'open' | 'next' | 'start' | 'claims' | 'confirm'
  | 'approve' | 'reject' | 'stop' | 'report' | 'refresh' | 'message';

export interface TuiCommand {
  name: TuiCommandName | (string & {});
  args: string[];
  raw: string;
}

export type StateTone = 'success' | 'danger' | 'warning' | 'info' | 'neutral';

export function parseCommand(input: string): TuiCommand | null {
  const raw = input.trim();
  if (!raw) return null;
  if (!raw.startsWith('/')) return { name: 'message', args: [raw], raw };
  const parts = raw.slice(1).trim().split(/\s+/);
  const name = (parts.shift() ?? '').toLowerCase();
  return { name, args: parts, raw };
}

export function normalizeTerminalText(value: string): string {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.split('\r').filter(Boolean).pop() ?? '')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function eventPreview(value: string, maxLines = 4, maxChars = 700): string {
  const normalized = normalizeTerminalText(value);
  if (!normalized) return '';
  let preview = normalized.split('\n').slice(-maxLines).join('\n');
  if (preview.length > maxChars) preview = `...${preview.slice(-maxChars)}`;
  return preview;
}

export function stateTone(state: string): StateTone {
  if (state === 'COMPLETED') return 'success';
  if (state === 'FAILED' || state === 'STOPPED') return 'danger';
  if (state === 'AWAITING_PATCH' || state === 'AWAITING_CLAIMS' || state === 'AWAITING_PLAN') return 'warning';
  if (state === 'EXECUTING' || state === 'RETRYING' || state === 'VERIFYING' || state === 'REPORTING') return 'info';
  return 'neutral';
}

const STATE_LABELS: Record<State, string> = {
  CREATED: '已创建',
  INITIALIZED: '工作区已初始化',
  INGESTED: '论文与仓库已摄取',
  AWAITING_CLAIMS: '等待选择主张',
  AWAITING_PLAN: '等待确认实验计划',
  SANDBOX_READY: '隔离环境已就绪',
  EXECUTING: '正在执行实验',
  AWAITING_PATCH: '等待审批代码补丁',
  RETRYING: '正在应用补丁并重试',
  VERIFYING: '正在执行规则核验',
  REPORTING: '正在生成证据报告',
  COMPLETED: '复现已完成',
  FAILED: '复现失败',
  STOPPED: '已停止',
};

export function stateLabelZh(state: string): string {
  return STATE_LABELS[state as State] ?? state;
}

const EVENT_LABELS: Record<string, string> = {
  project_created: '项目创建',
  state_changed: '状态变更',
  repository_copied: '代码仓库已复制',
  data_staged: '数据已暂存',
  claims_extracted: '主张已提取',
  claim_provenance_checked: '主张来源核验',
  claim_updated: '主张已确认',
  plans_ready: '实验计划已生成',
  sandbox_ready: '隔离环境已就绪',
  run_started: '实验运行开始',
  run_output: '实验运行输出',
  run_completed: '实验运行完成',
  metric_unavailable: '指标读取失败',
  metric_verified: '规则核验完成',
  diagnosis_completed: '失败诊断完成',
  code_agent_started: '代码 Agent 已启动',
  code_agent_output: '代码 Agent 输出',
  code_agent_finished: '代码 Agent 已完成',
  code_agent_failed: '代码 Agent 执行失败',
  code_agent_proposed: '代码 Agent 已生成实现',
  patch_proposed: '代码补丁待审批',
  patch_auto_approved: '代码补丁已自动批准',
  reflection_started: '自主反思开始',
  reflection_completed: '自主反思完成',
  conclusion_decided: '复现结论确定',
  divergence_attributed: '差异归因完成',
  intervention_started: '最小干预实验开始',
  intervention_completed: '最小干预实验结束',
  patch_approved: '代码补丁已批准',
  patch_applied: '代码补丁已应用',
  patch_rejected: '代码补丁已拒绝',
  stop_requested: '收到停止请求',
  workflow_interrupted: '工作流已中断',
  workflow_failed: '工作流失败',
  workflow_stopped: '工作流已停止',
  report_summary_started: '主 Agent 开始总结',
  report_summary_generated: '主 Agent 总结完成',
  report_summary_fallback: '主 Agent 回退到确定性总结',
  report_generated: '证据报告已生成',
};

export function eventTypeLabel(type: string): string {
  return EVENT_LABELS[type] ?? type;
}

export function runStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    succeeded: '成功',
    failed: '失败',
    stopped: '已停止',
    running: '运行中',
  };
  return labels[status] ?? status;
}

export function significanceLabel(significance: string | undefined): string {
  return significance === 'repeated' ? '重复验证' : '单次方向性';
}

export function verdictLabel(verdict: Verdict | string | undefined): string {
  if (!verdict) return '—';
  const labels: Record<string, string> = {
    PASS: '通过',
    DIFFERENT: '存在差异',
    INSUFFICIENT_EVIDENCE: '证据不足',
    FAILED: '失败',
  };
  return labels[verdict] ?? verdict;
}

export function patchStatusLabel(status: string | undefined): string {
  if (!status) return '—';
  const labels: Record<string, string> = {
    proposed: '待审批',
    approved: '已批准',
    applied: '已应用',
    rejected: '已拒绝',
  };
  return labels[status] ?? status;
}

function textField(data: Record<string, unknown> | undefined, key: string): string {
  const value = data?.[key];
  return typeof value === 'string' ? value : '';
}

function numberField(data: Record<string, unknown> | undefined, key: string): string {
  const value = data?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

export function eventMessageZh(event: Pick<Event, 'type' | 'message' | 'data'>): string {
  const { type, message, data } = event;
  switch (type) {
    case 'project_created': return '项目已创建，准备初始化隔离工作区。';
    case 'state_changed': {
      const next = textField(data, 'to');
      return next ? `状态已切换为「${stateLabelZh(next)}」。` : message;
    }
    case 'repository_copied': return '代码仓库已复制到隔离工作区。';
    case 'data_staged': return '数据集已暂存到隔离工作区。';
    case 'claims_extracted': {
      const count = numberField(data, 'count');
      return count ? `已提取 ${count} 条可测量主张。` : '论文主张已提取。';
    }
    case 'claim_provenance_checked': return '已核对主张引文与论文页面来源。';
    case 'claim_updated': {
      const claimId = textField(data, 'claim_id');
      return claimId ? `研究者已确认主张 ${claimId}。` : '研究者已确认论文主张。';
    }
    case 'plans_ready': {
      const count = numberField(data, 'plans');
      return count ? `已生成 ${count} 个实验计划。` : '实验计划已生成。';
    }
    case 'sandbox_ready': {
      const runner = textField(data, 'runner');
      return runner ? `隔离执行环境已准备完成，执行器：${runner}。` : '隔离执行环境已准备完成。';
    }
    case 'run_started': {
      const attempt = numberField(data, 'attempt');
      return attempt ? `开始第 ${attempt} 次实验运行。` : '实验运行已开始。';
    }
    case 'run_completed': {
      const attempt = numberField(data, 'attempt');
      const status = runStatusLabel(textField(data, 'status'));
      const exitCode = numberField(data, 'exit_code');
      return `${attempt ? `第 ${attempt} 次运行` : '实验运行'}结束：${status || message}${exitCode ? `，退出码 ${exitCode}` : ''}。`;
    }
    case 'metric_unavailable': return `无法从运行输出中读取目标指标：${message}`;
    case 'metric_verified': {
      const verdict = verdictLabel(textField(data, 'verdict'));
      const observed = numberField(data, 'observed');
      const expected = numberField(data, 'expected');
      return `规则核验结论：${verdict}${observed ? `，观测值 ${observed}` : ''}${expected ? `，期望值 ${expected}` : ''}。`;
    }
    case 'diagnosis_completed': {
      const failureClass = textField(data, 'failure_class');
      return failureClass ? `失败原因已诊断，分类：${failureClass}。` : '失败原因诊断完成。';
    }
    case 'code_agent_started': return '正在委派专业代码 Agent 实现或修复实验代码。';
    case 'code_agent_finished': return '代码 Agent 已完成本轮实现。';
    case 'code_agent_failed': return `代码 Agent 执行失败：${message}`;
    case 'code_agent_proposed': return '代码 Agent 已生成候选实现，等待转换为可审批补丁。';
    case 'patch_proposed': return '已生成最小代码补丁，等待人工审批。';
    case 'patch_auto_approved': return '安全校验通过的代码补丁已由自主反思自动批准。';
    case 'reflection_started': return 'Agent 正在分析失败或指标不一致的原因。';
    case 'reflection_completed': return 'Agent 已完成本轮反思，并决定下一步执行。';
    case 'conclusion_decided': return `自主复现结论：${textField(data, 'outcome') || message}`;
    case 'divergence_attributed': return `差异归因：首要原因 ${textField(data, 'primary') || '未知'}（置信度 ${textField(data, 'confidence') || '未知'}）。`;
    case 'intervention_started': return `开始最小干预实验：仅改变 ${textField(data, 'only_variable') || '单一变量'}。`;
    case 'intervention_completed': return `最小干预实验结束：${message}`;
    case 'patch_approved': return '人工审批已通过，允许应用代码补丁。';
    case 'patch_applied': return '已应用获批代码补丁，准备重新运行实验。';
    case 'patch_rejected': return `代码补丁已被拒绝：${message}`;
    case 'stop_requested': return '已收到停止请求，正在安全终止执行。';
    case 'workflow_interrupted': return `工作流中断：${message}`;
    case 'workflow_failed': return `工作流失败：${message}`;
    case 'workflow_stopped': return '工作流已停止。';
    case 'report_summary_started': return '主 Agent 正在根据可审计事实生成中文报告总结。';
    case 'report_summary_generated': return '主 Agent 中文报告总结已生成。';
    case 'report_summary_fallback': return '主模型总结不可用，已使用确定性回退总结。';
    case 'report_generated': return '证据报告与复现包已生成。';
    case 'run_output':
    case 'code_agent_output': return normalizeTerminalText(message);
    default: return message;
  }
}