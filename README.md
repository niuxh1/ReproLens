<p align="center"><img src="public/reprolens-logo.svg" width="96" alt="ReproLens"></p>

<h1 align="center">ReproLens · 复现镜</h1>

<p align="center">
  <strong>主张驱动 · 证据优先 · 可审计的论文实验复现 Agent</strong><br>
  <sub>复现青 <code>#0F9F8F</code> · 深海军蓝 <code>#102A2E</code></sub>
</p>

<p align="center">
  <a href="https://github.com/niuxh1/ReproLens/releases/download/v0.4.0/ReproLens-0.4.0-win-x64.exe"><img src="https://img.shields.io/badge/download-Windows%20portable-0F9F8F?style=flat-square" alt="Windows portable"></a>
  <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square" alt="TypeScript strict">
  <img src="https://img.shields.io/badge/tests-129%20passed-4ADE80?style=flat-square" alt="tests">
  <img src="https://img.shields.io/badge/license-MIT-102A2E?style=flat-square" alt="license">
</p>

---

## 它解决什么问题

论文复现的失败通常不是“代码跑不通”，而是**没人能说清楚结果为什么对不上**。

ReproLens 把一次复现拆成可审计的证据链：

> 论文主张 → 实验矩阵 → 受控执行 → 差异归因 → 最小干预 → 规则核验 → 复现结论

模型可以理解论文、提出计划和诊断，但**永远不能写最终结论**。结论只由确定性规则在真实运行数据上计算。

```text
原始 PDF + 代码仓库 + 数据
        ↓  结构化摄取（章节 / 表格 / 图 / 逐页视觉）
INIT → INGEST → CLAIMS
        ↓
PLAN（主张 → 矩阵：seed × 数据集）
        ↓
SUBMIT → 执行队列（租约 / 心跳 / checkpoint 续跑）
        ↓
RUN（local / Docker / SSH）
        ↓
失败或指标不一致
        ↓
REFLECT：差异归因 → 候选原因 → 最小干预实验
        ↓
安全补丁 / 单变量重试（自动或人工审批）
        ↓
VERIFY（均值 / 极差 / 置信区间 / 重复次数）
        ↓
CONCLUSION（复现成功 / 部分复现 / 无法复现 / 证据不足）
        ↓
主 Agent 中文总结 → HTML / Markdown 报告 + ZIP 证据包
```

---

## 六个核心能力

### 1. 论文不是“一坨文本”

PDF 会被解析成结构：章节、表格、图注、逐页文本与页面图像。抽取出的每条主张都带可定位证据——页码、行号、表格名、图号和原文引文。

```text
Claim C1  accuracy = 0.81 (tolerance ±0.01)
  ├─ 来源：paper.pdf:11
  ├─ 章节：3 Experiments
  └─ 原文："the big model reaches 28.4 BLEU"
```

来源不存在的引文会被本地校验直接拒绝，不会进入核验。

### 2. 一次运行不算复现

同一份代码、同一个 seed，跑一次落在容差内，只能说明“方向大致对”。ReproLens 支持把一条主张展开成**实验矩阵**：

```json
{
  "matrix": {
    "seeds": [42, 43, 44],
    "datasets": ["main", "ood"]
  }
}
```

每个 cell 独立运行，核验输出均值、极差、95% 置信区间和重复次数：

| 重复次数 | 显著性 | 能得出什么结论 |
|---:|---|---|
| 1 | 方向性 | 只能提示“看起来像/不像” |
| ≥3 且全部落在容差内 | 重复验证 | 支持“复现成功” |
| ≥3 且全部稳定偏离 | 重复验证 | 支持“无法复现原始结果” |
| 重复后仍不一致 | — | 降级为“证据不足”，不轻易否定论文 |

### 3. 差异必须先归因，再动手

指标对不上时，ReproLens 不会盲目打补丁，而是先做**差异归因**：

| 归因 | 触发信号 |
|---|---|
| `randomness` | 实际 seed 与计划不符、非确定性算子 |
| `environment` | 依赖缺失、CUDA / 设备报错 |
| `data` | 数据集、划分、预处理异常 |
| `hyperparameter` | 运行输出暴露了与论文不同的超参 |
| `evaluation` | 指标定义或评测脚本可能不一致 |
| `implementation` | 以上都不成立时的兜底 |

归因结果会生成一组**最小干预实验**——每次只改一个变量，其余保持不变：

```text
intervention_1_randomness      只改 seed      成本：低   优先级：高
intervention_2_implementation   只改代码      成本：高   优先级：中
```

干预实验永远不会修改论文期望值、容差、数据划分或指标定义。

### 4. 执行是作业，不是进程

实验通过作业队列提交，具备：

- **有界并发**：队列可配置，默认 1；
- **状态可观测**：`queued / running / succeeded / failed` + 快照查询；
- **断点续跑**：实验输出 `checkpoint step-3: ckpt-3.pt` 后，下一轮自动注入
  `REPROLENS_RESUME_FROM=step-3` 与 `REPROLENS_CHECKPOINT=ckpt-3.pt`；
- **失败隔离**：单个作业失败不会拖垮队列。

### 5. 结论只能由规则计算

```text
PASS                   观测值落在容差内
DIFFERENT              重复后仍稳定偏离
INSUFFICIENT_EVIDENCE  证据不足 / 单次不一致 / 指标缺失
FAILED                 运行失败
```

在此之上，Agent 给出中文自主复现结论：

| 结论 | 含义 |
|---|---|
| `REPRODUCED` | 全部选中主张通过重复核验 |
| `PARTIALLY_REPRODUCED` | 部分主张通过，仍有关键差异 |
| `NOT_REPRODUCED` | 重复后所有主张稳定偏离 |
| `INCONCLUSIVE` | 证据不足或覆盖不完整 |
| `EXECUTION_FAILED` | 反思与重试预算耗尽后仍无法执行 |

### 6. 一切都可审计

- 每个 run 记录命令、镜像、退出码、耗时、stdout/stderr 哈希、GPU、seed 来源；
- 每次反思记录归因、候选原因、干预动作与理由；
- 补丁记录 diff、文件、审批人、CodeAgent 日志；
- 证据包包含 `manifest.json`、`events.json`、`report.md`、`checksums.json`、workspace 快照。

---

## 快速开始

### 方式一：桌面应用（推荐）

直接下载 Windows portable，双击运行，无需安装 Node.js：

**[下载 ReproLens-0.4.0-win-x64.exe](https://github.com/niuxh1/ReproLens/releases/download/v0.4.0/ReproLens-0.4.0-win-x64.exe)**

桌面端会自动启动本地 API、创建数据目录、提供托盘与单实例锁。

### 方式二：源码运行

```powershell
git clone https://github.com/niuxh1/ReproLens.git
cd ReproLens
npm install
npm run start          # 启动服务并打开浏览器
```

或使用一键脚本：

```powershell
.\start.ps1            # Windows
./start.sh             # Linux / macOS
```

### 方式三：终端 TUI

```powershell
npm run tui
```

TUI 采用中文界面，对齐 Claude Code 式终端工作流：左侧项目列表、中间完整 Agent 事件流、右侧上下文（主张 / 运行 / 归因 / 复现结论）、底部命令行。

```text
╭────╮  ReproLens / 复现镜
│ ▤◉ │  证据优先 · 科研复现
╰────╯
```

支持 `/open`、`/start`、`/claims`、`/confirm`、`/approve`、`/reject`、`/stop`、`/report`、`/package`、`/refresh`、`/help`。

---

## 配置

### 模型

`.env.example` 提供模板，也可在 Web 控制台 **模型与执行** 中填写：

```env
REPROLENS_LLM_BASE_URL=http://127.0.0.1:8788/v1
REPROLENS_LLM_API_KEY=replace-me
REPROLENS_LLM_MODEL=deepseek-v4.1-flash
REPROLENS_LLM_TIMEOUT=60s
REPROLENS_LLM_VISION=true
```

兼容任意 OpenAI-compatible 接口。留空时自动退化为确定性启发式分析器，整个流程仍可离线运行。

### 执行器

| 模式 | 说明 |
|---|---|
| `local` | 本机执行，仅建议回环地址演示使用 |
| `docker` | 默认隔离：`--network none`、只读根文件系统、CPU/内存/PID 限制、cap-drop |
| `ssh` | 通过 `scp`/`ssh` 在远程主机执行，记录 remote job id |
| `auto` | 优先 Docker，不可用时回退本机 |

### 执行预算、矩阵与反思

```json
{
  "budget": { "max_runs": 3, "max_seconds": 120, "max_patches": 2 },
  "reflection": { "enabled": true, "auto_apply_patches": true, "max_rounds": 2 },
  "matrix": { "seeds": [42, 43, 44] }
}
```

| 参数 | 作用 |
|---|---|
| `max_runs` | 总运行次数上限 |
| `max_seconds` | 单次运行超时 |
| `max_patches` | 补丁数量上限 |
| `reflection.enabled` | 是否启用自主反思 |
| `reflection.auto_apply_patches` | 安全补丁是否自动应用（`false` 回到人工审批） |
| `reflection.max_rounds` | 最大反思轮次 |
| `matrix.seeds` | 实验矩阵种子列表 |
| `matrix.datasets` | 实验矩阵数据集列表 |

任一预算耗尽后循环停止，并给出带理由的结论。

---

## 安全边界

- **模型不能写结论**：`PASS / DIFFERENT / INSUFFICIENT_EVIDENCE / FAILED` 只由 `src/tools/verify.ts` 计算。
- **CodeAgent 不能碰原始工作区**：只在隔离副本中生成 unified diff。
- **补丁必须过安全门**：`PatchManager` 拒绝路径穿越、symlink、删除、重命名、二进制 diff。
- **高风险改动需要人工**：设置 `auto_apply_patches=false` 即恢复强制审批。
- **默认只监听回环地址**；非 loopback 监听必须显式设置 `REPROLENS_ALLOW_REMOTE=true`。
- **密钥不入库**：`.env`、`data/`、`.work/` 均在 `.gitignore` 中。

---

## 架构

```text
CLI / Fastify API / Web 控制台 / Electron / TUI
                        │
                   Orchestrator（状态机 · 预算 · 反思 · 结论）
        ┌───────────┬───────────┬───────────┬───────────┐
     Analyzer    CodeAgent    Runner       Store      Verifier
        │           │           │           │           │
  论文结构化    隔离副本     JobQueue    SQLite     确定性规则
  表格/图/公式   unified diff  租约/续跑   事件日志    重复核验
```

| 模块 | 位置 | 职责 |
|---|---|---|
| 结构化解析 | `src/tools/structure.ts` | 章节、表格、图注、主张证据定位 |
| 实验矩阵 | `src/tools/matrix.ts` | seed × 数据集展开、聚合统计、置信区间 |
| 作业队列 | `src/tools/job-queue.ts` | 并发控制、状态快照、断点续跑 |
| 差异归因 | `src/tools/attribution.ts` | 原因分类、最小干预实验 |
| 规则核验 | `src/tools/verify.ts` | 单值与矩阵核验 |
| 复现结论 | `src/tools/conclusion.ts` | 结论映射 |
| 编排 | `src/orchestrator/orchestrator.ts` | 状态推进、预算、反思、重试 |

---

## HTTP API（摘要）

```text
GET  /readyz                                     健康检查
POST /api/v1/projects                            创建项目（支持 matrix / reflection）
POST /api/v1/projects/{id}/start                 摄取论文与仓库
POST /api/v1/projects/{id}/claims                选择主张并生成计划
POST /api/v1/projects/{id}/plan/confirm          确认计划并开始执行
GET  /api/v1/projects/{id}/events                事件分页
GET  /api/v1/projects/{id}/events/stream         SSE 实时事件
POST /api/v1/projects/{id}/patch/approve         批准补丁
GET  /api/v1/projects/{id}/report.html          中文报告
GET  /api/v1/projects/{id}/package               下载证据包
```

完整契约见 [`docs/api.md`](docs/api.md)。

---

## 目录

```text
src/
  orchestrator/       状态机、反思循环、矩阵执行、结论
  agent/              论文理解、计划生成、诊断、报告总结
  codeagent/          CodeAgent 接口与 CLI 适配器
  domain/             领域类型与状态定义
  httpapi/            Fastify API 与报告页面
  store/              Memory / SQLite 存储与事件日志
  tools/              结构化解析、矩阵、队列、归因、核验、报告
  tui/                Ink 全屏终端控制台
  cli.ts              命令行入口
public/               Observatory Web 控制台
desktop/              Electron 主进程
assets/desktop/       桌面图标与品牌资产
docs/                 架构、接口、品牌、界面证据
tests/                Vitest 单元与集成测试
```

---

## 测试

```powershell
npm run typecheck
npm test
npm run build
npm run check
```

当前基线：**25 个测试文件、129 个测试**，覆盖状态机、事件分页、幂等与租约、revision CAS、claim 来源核验、PDF 视觉证据、复合指标规则、补丁安全、GPU 参数、SSH、CodeAgent 流式输出、报告 HTML/ZIP、矩阵聚合、作业队列、断点续跑、结构化解析与差异归因。

---

## 真实案例

内置合成样例：论文声称 `accuracy = 0.81 ± 0.01`，官方代码故意把 seed 写成 0。

```text
Project:   proj_d5a0d34e24464272
State:     COMPLETED
Verdict:   PASS (accuracy: observed 0.81, expected 0.81)
Conclusion: 复现成功 (REPRODUCED)
Runs:      2
Reflect:   1 round(s)
Sampling:  directional x 1
```

真实论文案例见 [`docs/real-paper-test.md`](docs/real-paper-test.md)。

---

## 已知限制

- 首版主要面向轻量 Python 项目，不承诺任意学科或大规模 GPU 论文。
- CodeAgent 的真实效果取决于所接代码工具的权限、模型和网络环境。
- 结构化解析目前覆盖 Markdown 表格与编号章节；复杂 LaTeX 公式仍以页面图像作为视觉证据。
- 单次运行只能给出方向性结论，重要结论请启用实验矩阵。

---

## 文档

| 文档 | 内容 |
|---|---|
| [`docs/architecture-brief-zh.md`](docs/architecture-brief-zh.md) | 中文架构说明（适合 PPT / 参赛文档） |
| [`docs/api.md`](docs/api.md) | HTTP API 契约 |
| [`docs/brand.md`](docs/brand.md) | 品牌规范 |
| [`docs/extension-points.md`](docs/extension-points.md) | 扩展点 |
| [`CHANGELOG.md`](CHANGELOG.md) | 变更记录 |

---

## License

MIT
