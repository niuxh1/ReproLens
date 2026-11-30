import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, render, useApp, useInput, useStdout } from 'ink';
import type { Event, Project } from '../domain/types.js';
import { TuiApi, TuiApiError } from './api.js';
import { eventMessageZh, eventPreview, eventTypeLabel, parseCommand, patchStatusLabel, runStatusLabel, significanceLabel, stateLabelZh, stateTone, verdictLabel } from './helpers.js';

export interface TuiOptions {
  serverUrl: string;
  projectId?: string;
}

const ACCENT = '#2DD4BF';
const ACCENT_SOFT = '#7CEBD9';
const GREEN = '#4ADE80';
const AMBER = '#FBBF24';
const RED = '#F87171';
const MUTED = '#8DA3AA';
const LINE = '#274248';

function BrandMark(): React.ReactElement {
  return (
    <Box>
      <Box flexDirection="column" marginRight={1}>
        <Text color={ACCENT}>╭────╮</Text>
        <Text color={ACCENT}>│ ▤◉ │</Text>
        <Text color={ACCENT}>╰────╯</Text>
      </Box>
      <Box flexDirection="column" justifyContent="center">
        <Text bold color="white">ReproLens <Text color={ACCENT}>/</Text> 复现镜</Text>
        <Text color={MUTED}>证据优先 · 科研复现</Text>
      </Box>
    </Box>
  );
}

function toneColor(state: string | undefined): string {
  const tone = stateTone(state ?? 'CREATED');
  return tone === 'success' ? GREEN : tone === 'danger' ? RED : tone === 'warning' ? AMBER : tone === 'info' ? ACCENT : MUTED;
}

function shortId(id: string): string {
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-5)}` : id;
}

function TuiApp({ api, initialProjectId }: { api: TuiApi; initialProjectId?: string }): React.ReactElement {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentId, setCurrentId] = useState<string | undefined>(initialProjectId);
  const [current, setCurrent] = useState<Project | null>(null);
  const [events, setEvents] = useState<Event[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('启动中，正在连接 ReproLens 本地服务…');
  const [help, setHelp] = useState(false);
  const [tick, setTick] = useState(0);
  const lastSeq = useRef(0);
  const currentIdRef = useRef(currentId);
  const loadingRef = useRef(false);

  useEffect(() => { currentIdRef.current = currentId; }, [currentId]);
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 650);
    return () => clearInterval(timer);
  }, []);

  const refresh = useCallback(async (forceProject?: string): Promise<void> => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    try {
      const list = await api.listProjects();
      setProjects(list);
      setConnected(true);
      const wanted = forceProject ?? currentIdRef.current ?? initialProjectId ?? list[0]?.id;
      if (wanted) {
        if (wanted !== currentIdRef.current && !currentIdRef.current) {
          currentIdRef.current = wanted;
          setCurrentId(wanted);
        }
        const [project, fresh] = await Promise.all([
          api.getProject(wanted),
          api.events(wanted, lastSeq.current, 300),
        ]);
        setCurrent(project);
        if (fresh.length) {
          lastSeq.current = fresh[fresh.length - 1]!.seq;
          setEvents((previous) => [...previous, ...fresh].slice(-800));
        }
      } else {
        setCurrent(null);
        setNotice('暂无项目。请先在 Web 控制台创建项目，或使用 /refresh 重试。');
      }
    } catch (cause) {
      setConnected(false);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      loadingRef.current = false;
    }
  }, [api, initialProjectId]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const timer = setInterval(() => { void refresh(); }, 1000);
    return () => clearInterval(timer);
  }, [refresh]);

  const openProject = useCallback((id: string): void => {
    currentIdRef.current = id;
    setCurrentId(id);
    setCurrent(null);
    setEvents([]);
    lastSeq.current = 0;
    setError('');
    setNotice(`正在打开 ${shortId(id)}…`);
    void refresh(id);
  }, [refresh]);

  const cycleProject = useCallback((): void => {
    if (projects.length === 0) return;
    const index = Math.max(0, projects.findIndex((project) => project.id === currentIdRef.current));
    openProject(projects[(index + 1) % projects.length]!.id);
  }, [openProject, projects]);

  const showHelp = useCallback((): void => { setHelp(true); }, []);

  const execute = useCallback(async (): Promise<void> => {
    const command = parseCommand(input);
    setInput('');
    if (!command) return;
    setError('');
    setHelp(false);
    if (command.name === 'help') { showHelp(); return; }
    if (command.name === 'quit' || command.name === 'q') { exit(); return; }
    if (command.name === 'open') {
      const wanted = command.args[0];
      if (!wanted) { setError('用法：/open <project-id>'); return; }
      const matched = projects.find((project) => project.id === wanted || project.id.startsWith(wanted));
      openProject(matched?.id ?? wanted);
      return;
    }
    if (command.name === 'next') { cycleProject(); return; }
    if (command.name === 'refresh') { setNotice('正在刷新…'); await refresh(); return; }
    if (command.name === 'report' || command.name === 'package') {
      if (!currentId) { setError('先选择一个项目'); return; }
      setNotice(command.name === 'report' ? `报告：${api.reportUrl(currentId)}` : `证据包：${api.packageUrl(currentId)}`);
      return;
    }
    if (command.name === 'message') { setNotice('自由文本不会发送给模型；请使用 /help 查看可用命令。'); return; }
    if (!currentId) { setError('先选择一个项目：/open <project-id>'); return; }
    const mutating = ['start', 'claims', 'confirm', 'approve', 'reject', 'stop'];
    if (!mutating.includes(command.name)) { setError(`未知命令：/${command.name}`); return; }
    setBusy(true);
    setNotice(`正在执行 /${command.name}…`);
    try {
      if (command.name === 'start') await api.start(currentId);
      if (command.name === 'claims') {
        const ids = (command.args[0] ?? '').split(',').map((item) => item.trim()).filter(Boolean);
        if (!ids.length) throw new Error('用法：/claims C1,C2');
        await api.selectClaims(currentId, ids);
      }
      if (command.name === 'confirm') await api.confirmPlan(currentId);
      if (command.name === 'approve') await api.approvePatch(currentId, command.args[0] || 'tui-user');
      if (command.name === 'reject') await api.rejectPatch(currentId, command.args.join(' ') || 'rejected from TUI');
      if (command.name === 'stop') await api.stop(currentId);
      setNotice(`/${command.name} 已提交，等待事件流更新…`);
      await refresh(currentId);
    } catch (cause) {
      setError(cause instanceof TuiApiError ? cause.message : (cause as Error).message);
    } finally {
      setBusy(false);
    }
  }, [api, currentId, cycleProject, exit, input, openProject, projects, refresh, showHelp]);

  useInput((character, key) => {
    if (key.ctrl && character === 'c') { exit(); return; }
    if (help) { setHelp(false); return; }
    if (key.return) { void execute(); return; }
    if (key.backspace || key.delete) { setInput((previous) => previous.slice(0, -1)); return; }
    if (key.tab) { cycleProject(); return; }
    if (key.escape) { setInput(''); setError(''); return; }
    if (character && !key.ctrl && !key.meta) setInput((previous) => `${previous}${character}`);
  });

  const columns = stdout?.columns ?? 120;
  const rows = stdout?.rows ?? 40;
  const compact = columns < 105;
  const visibleEvents = useMemo(() => events.slice(-Math.max(7, rows - 13)), [events, rows]);
  const rawState = current?.state ?? 'CREATED';
  const state = stateLabelZh(rawState);
  const spinner = ['◐', '◓', '◑', '◒'][tick % 4];
  const selectedClaims = current?.selected_claim_ids?.length ?? current?.claims?.filter((claim) => claim.selected).length ?? 0;
  const totalClaims = current?.claims?.length ?? 0;
  const lastRun = current?.runs?.at(-1);

  const helpBox = (
    <Box flexDirection="column" borderStyle="round" borderColor={ACCENT} paddingX={1} flexGrow={1}>
      <Text bold color={ACCENT}>TUI 命令</Text>
      <Text color="white">/open &lt;id&gt;      打开项目（支持 id 前缀）</Text>
      <Text color="white">/next            切换下一个项目</Text>
      <Text color="white">/start           摄取论文、仓库与数据</Text>
      <Text color="white">/claims C1,C2    选择论文主张并生成计划</Text>
      <Text color="white">/confirm         确认计划并开始执行</Text>
      <Text color="white">/approve [审批人] 批准当前补丁并重试</Text>
      <Text color="white">/reject [原因]    拒绝当前补丁</Text>
      <Text color="white">/stop            请求停止执行</Text>
      <Text color="white">/report          显示中文报告地址</Text>
      <Text color="white">/package         显示证据包下载地址</Text>
      <Text color="white">/refresh         立即刷新项目和事件</Text>
      <Text color="white">/quit            退出 TUI</Text>
      <Text color={MUTED}>Enter 执行 · Tab 切换项目 · Esc 清空输入 · Ctrl+C 退出</Text>
    </Box>
  );

  const transcript = (
    <Box flexDirection="column" borderStyle="round" borderColor={LINE} paddingX={1} flexGrow={1} overflow="hidden">
      <Box justifyContent="space-between">
        <Text bold color="white">主 Agent 执行流</Text>
        <Text color={connected ? GREEN : RED}>{connected ? '● 实时' : '● 离线'}</Text>
      </Box>
      <Text color={MUTED}>{current ? `${current.id} · ${current.name}` : '尚未选择项目'}</Text>
      <Box flexDirection="column" flexGrow={1} marginTop={1}>
        {visibleEvents.length === 0 ? (
          <Text color={MUTED}>等待事件。选择项目后，执行流会实时显示在这里。</Text>
        ) : visibleEvents.map((event) => {
          const isOutput = event.type === 'run_output' || event.type === 'code_agent_output';
          const message = isOutput ? eventPreview(event.message, 4, 600) : eventMessageZh(event);
          const eventLabel = eventTypeLabel(event.type);
          const color = event.type === 'workflow_failed' || event.type === 'code_agent_failed' ? RED
            : event.type === 'metric_verified' || event.type === 'report_generated' || event.type === 'patch_auto_approved' ? GREEN
            : event.type === 'patch_proposed' || event.type === 'patch_approved' || event.type === 'reflection_started' ? AMBER
            : event.type === 'conclusion_decided' ? (event.data?.outcome === 'REPRODUCED' ? GREEN : AMBER)
            : MUTED;
          return (
            <Box key={`${event.id}-${event.seq}`} flexDirection="column" marginBottom={isOutput ? 1 : 0}>
              <Text color={color} wrap="truncate">
                <Text color={MUTED}>#{event.seq}</Text> {isOutput ? '›' : '◆'} <Text bold>{eventLabel}</Text>
              </Text>
              <Text color={isOutput ? 'white' : 'gray'} wrap="wrap">{message}</Text>
            </Box>
          );
        })}
      </Box>
    </Box>
  );

  const context = (
    <Box flexDirection="column" borderStyle="round" borderColor={LINE} paddingX={1} width={35}>
      <Text bold color="white">当前上下文</Text>
      <Text color={MUTED}>项目编号</Text>
      <Text color="white">{current ? shortId(current.id) : '—'}</Text>
      <Text color={MUTED}>当前状态</Text>
      <Text bold color={toneColor(rawState)}>{state}</Text>
      <Text color={MUTED}>论文主张</Text>
      <Text color="white">已选 {selectedClaims} / 共 {totalClaims} 条</Text>
      <Text color={MUTED}>实验运行</Text>
      <Text color="white">{current?.runs?.length ?? 0} 次</Text>
      <Text color={MUTED}>最近运行</Text>
      <Text color={lastRun?.status === 'succeeded' ? GREEN : lastRun ? RED : MUTED}>
        {lastRun ? `${runStatusLabel(lastRun.status)} · 退出码 ${lastRun.exit_code}` : '—'}
      </Text>
      <Text color={MUTED}>复现结论</Text>
      <Text bold color={current?.conclusion?.outcome === 'REPRODUCED' ? GREEN : current?.conclusion ? AMBER : MUTED}>{current?.conclusion?.label ?? '—'}</Text>
      <Text color={MUTED}>核验方式</Text>
      <Text color="white">{significanceLabel(current?.verification?.significance)} · {current?.verification?.repeat_count ?? 1} 次</Text>
      <Text color={MUTED}>反思轮次</Text>
      <Text color="white">{current?.reflections?.length ?? 0} 轮</Text>
      <Text color={MUTED}>核验结论</Text>
      <Text bold color={current?.verification?.verdict === 'PASS' ? GREEN : current?.verification?.verdict ? AMBER : MUTED}>
        {verdictLabel(current?.verification?.verdict)}
      </Text>
      <Text color={MUTED}>证据成熟度</Text>
      <Text color="white">{current?.report?.assessment ? `${current.report.assessment.score}/100 · ${current.report.assessment.grade}` : '—'}</Text>
      <Text color={MUTED}>代码补丁</Text>
      <Text color={current?.patch?.status === 'applied' ? GREEN : current?.patch ? AMBER : MUTED}>{patchStatusLabel(current?.patch?.status)}</Text>
      <Text color={MUTED}>本地服务</Text>
      <Text color={connected ? GREEN : RED}>{api.baseUrl}</Text>
    </Box>
  );

  const projectList = (
    <Box flexDirection="column" borderStyle="round" borderColor={LINE} paddingX={1} width={compact ? 23 : 28}>
      <Text bold color="white">复现项目 <Text color={MUTED}>{projects.length}</Text></Text>
      <Box flexDirection="column" marginTop={1}>
        {projects.length === 0 ? <Text color={MUTED}>暂无项目</Text> : projects.slice(0, Math.max(5, rows - 10)).map((project) => {
          const selected = project.id === currentId;
          return (
            <Box key={project.id} flexDirection="column" marginBottom={1}>
              <Text color={selected ? ACCENT : 'white'} wrap="truncate">
                {selected ? '▶ ' : '  '}{project.name}
              </Text>
              <Text color={toneColor(project.state)}>  {stateLabelZh(project.state)}</Text>
            </Box>
          );
        })}
      </Box>
    </Box>
  );

  return (
    <Box flexDirection="column" height={Math.max(20, rows - 1)}>
      <Box borderStyle="round" borderColor={ACCENT} paddingX={1} justifyContent="space-between">
        <BrandMark />
        <Text color={ACCENT_SOFT}>终端 <Text color={MUTED}>/ 控制平面</Text></Text>
        <Text color={connected ? GREEN : RED}>{connected ? '接口在线' : '接口离线'}</Text>
      </Box>
      <Box flexDirection="row" flexGrow={1} marginTop={1}>
        {projectList}
        <Box flexDirection="column" flexGrow={1} marginLeft={1} marginRight={1}>
          {help ? helpBox : transcript}
        </Box>
        {!compact && context}
      </Box>
      <Box flexDirection="column" borderStyle="round" borderColor={busy ? AMBER : LINE} paddingX={1}>
        <Box>
          <Text bold color={ACCENT}>❯ </Text>
          <Text color="white">{input}</Text>
          <Text color={ACCENT}>█</Text>
        </Box>
        <Box justifyContent="space-between">
          <Text color={busy ? AMBER : MUTED}>{busy ? `${spinner} 正在执行…` : (notice || 'Enter 执行 · Tab 切换项目 · /help 命令 · Ctrl+C 退出')}</Text>
          <Text color={connected ? GREEN : RED}>{connected ? '● 已连接' : '○ 未连接'}</Text>
        </Box>
        {error ? <Text color={RED}>⚠ {error}</Text> : null}
      </Box>
    </Box>
  );
}

export async function runTui(options: TuiOptions): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('TUI 需要交互式终端（TTY）。请在 terminal 中运行 npm run tui。');
  }
  const api = new TuiApi(options.serverUrl);
  process.stdout.write('\x1b]0;ReproLens TUI · 复现镜\x07');
  process.stdout.write('\x1b[?1049h\x1b[?25l');
  const instance = render(<TuiApp api={api} {...(options.projectId ? { initialProjectId: options.projectId } : {})} />, {
    exitOnCtrlC: false,
    patchConsole: false,
  });
  try {
    await instance.waitUntilExit();
  } finally {
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  }
}
