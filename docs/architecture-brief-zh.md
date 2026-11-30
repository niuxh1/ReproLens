# ReproLens 架构与执行流程说明（PPT / 参赛文档素材）

> 配套图：`docs/reprolens-architecture-execution.png`（16:9，可直接作为 PPT 整页插图）
> 配套 PDF：`output/pdf/reprolens-architecture-execution.pdf`
> 代码基线：v0.3.0 / commit `319f873`

---

## 一、一句话定位

**ReproLens（复现镜）是一个“主张驱动、证据优先”的论文实验复现 Agent。**
它不把“代码能跑”当作“论文复现成功”，而是把论文主张、实验计划、受控执行、失败诊断、代码实现委派、人工审批、规则核验和证据包串成一条可审计闭环。

核心差异点（建议放在 PPT 第 2 页）：

| 常见做法 | ReproLens 的做法 |
|---|---|
| 让大模型直接判断“复现成功” | 最终 verdict 只由 TypeScript 规则计算，模型不能写 PASS |
| 只看代码能否运行 | 要求论文主张、运行绑定、规则快照三层证据同时成立 |
| 失败就结束 | 失败 / 指标不一致 → 反思 → 根因诊断 → 安全补丁 → 自动重试（可切人工审批） |
| 只有一个最终结果 | 全程事件流 + 证据 ZIP（含 checksums 与 workspace 快照） |
| 模型可以改代码“凑结果” | CodeAgent 只能在隔离副本产出 diff，补丁需通过安全校验后自动应用或人工批准 |

---

## 二、五层架构（对应架构图上半部分）

### 1. 研究输入（INPUT）

- **原始论文 PDF**：保留逐页文本与页面 PNG。PDF 中的图表、公式、表格图像不会被粗暴转成纯文字，而是作为视觉证据参与理解与归档。
- **代码仓库**：原始仓库只读，复制为隔离工作副本后再执行，避免污染源码。
- **数据文件 / 目录**：暂存到 `workspace/inputs/data`，本机 / Docker / SSH 三种执行器看到同一份数据。

### 2. 交互层

- **CLI**：批处理、demo、诊断。
- **Fastify HTTP API**：REST 接口，带 `ETag`（项目 revision）与 `Idempotency-Key`（幂等）。
- **Observatory Web Console**：实时 SSE 执行流、执行转录、报告、设置。

交互层只负责输入与展示，**不拥有状态**。

### 3. Orchestrator 编排层（系统的“大脑”，但不是模型）

唯一有权推进项目状态、消耗预算、写入 `state_changed` 的组件。

- **确定性状态机**：状态转移表写死在 `src/domain/state.ts`，非法转移返回 409 且不修改项目。
- **预算 / 重试**：`max_runs`、`max_seconds`、`max_patches` 与 `reflection.max_rounds` 防止无限修复循环。
- **自主反思**：执行失败、指标缺失或指标不一致都会触发根因分析、安全补丁与同计划重试。
- **自主复现结论**：规则结果、反思轮次和预算状态确定性映射为复现成功 / 部分复现 / 无法复现 / 证据不足 / 执行失败。
- **审批模式**：默认自动应用通过安全校验的补丁；`auto_apply_patches=false` 时回到人工审批。
- **幂等 + 租约**：后台操作带 `Idempotency-Key`、`request_hash`、`lease_owner`、心跳与过期回收。
- **崩溃恢复**：服务重启后只废弃过期租约，把中断项目标记为 FAILED 并留事件。

> 关键设计：**模型只能建议，不能决策。** 状态推进权、预算控制权、最终判定权都在 Orchestrator / Verifier 手里。

### 4. 能力层（四个可替换组件）

| 组件 | 职责 | 已实现 |
|---|---|---|
| **Analyzer** | 论文 claim 抽取、实验计划生成、失败诊断、主 Agent 报告总结 | Heuristic（离线确定性）/ OpenAI-compatible / Fallback |
| **CodeAgent** | 在隔离副本中实现或修复代码，**只返回 unified diff**，不直接改原仓库 | Codex / Claude Code / Gemini / 任意 CLI |
| **Runner** | 受控执行命令，流式 stdout/stderr，GPU / seed / 超时 / 远程 job | Local / Docker / SSH |
| **Store** | 项目聚合、追加事件、操作租约、revision CAS | SQLite（生产）/ Memory（测试） |

这四个组件都是接口（`Analyzer` / `CodeAgent` / `Runner` / `Store`），可替换、可扩展，不需要改编排层。

### 5. 证据层（下游）

- **Verifier**：TypeScript 规则核验。支持单指标与复合条件（`eq / neq / gt / gte / lt / lte / between`，`all / any` 聚合），缺失指标按“证据不足”处理，不会当成 0。
- **Report**：主 Agent 中文总结 + HTML / Markdown / 打印版。
- **Evidence Package**：ZIP，含 `manifest.json`（schema v3）、`checksums.json`、`project.json`、`events.json`、`report.md`、运行日志、补丁、`workspace.tar.gz`。

---

## 三、执行主流程（对应架构图左侧六个步骤）

建议做成 PPT 的一页流程图或一页时间轴：

1. **摄取**：解析 PDF、渲染页面 PNG、复制仓库、暂存数据。
2. **主张**：从论文抽取可测量 claim；本地校验 quote / page / table / figure 来源，**来源不匹配的 claim 不能进入实验**。
3. **计划**：生成实验计划（命令、镜像、work_dir、seed、指标来源、可选复合条件），由研究者确认。
4. **执行**：Runner 运行命令，流式输出进入事件时间线；记录退出码、耗时、GPU、有效 seed、stdout/stderr 哈希。
5. **核验**：规则计算 verdict，写入 `Verification`（含 expected / observed / tolerance / rule / criteria_results）。
6. **交付**：主 Agent 总结事实，生成中文报告与证据包。

人工介入点有两个：**选择/校正 claim** 和 **确认计划**；失败路径的补丁审批可配置为自动或人工。

---

## 四、项目状态机（对应架构图底部）

### 主路径

```text
CREATED
  → INITIALIZED        复制仓库、暂存数据、建立隔离工作区
  → INGESTED           解析 PDF、渲染页面、扫描仓库
  → AWAITING_CLAIMS    抽取 claim + 来源校验，等待人工选择
  → AWAITING_PLAN      生成计划，等待人工确认
  → SANDBOX_READY      环境就绪
  → EXECUTING          执行当前计划
  → VERIFYING          规则核验
  → REPORTING          主 Agent 总结 + 报告 + 证据包
  → COMPLETED          终态
```

### 失败与指标不一致分支（反思循环）

```text
EXECUTING --run_failed--> REFLECT
VERIFYING --metric_mismatch / metric_unavailable--> REFLECT
REFLECT --auto_retry (安全补丁)--> RETRYING
REFLECT --manual_review--> AWAITING_PATCH
REFLECT --concluded (无补丁/预算耗尽)--> REPORTING / FAILED
AWAITING_PATCH --approve_patch--> RETRYING
RETRYING --retry_start--> EXECUTING
AWAITING_PATCH --reject_patch--> FAILED
```

- 失败运行或指标不一致先由 Analyzer 反思根因；若已有安全 `patch_diff` 直接进入补丁流程；若 `needs_code_agent` 且配置了 CodeAgent，则委派给代码 Agent 在隔离副本中生成 diff。
- 自动模式会校验补丁后应用并重试同一实验计划；人工模式进入 `AWAITING_PATCH`。循环受反思轮次、补丁数量和运行次数共同约束。
- **补丁必须通过安全门**，`PatchManager` 会拒绝路径穿越、symlink、删除、重命名、二进制 diff；审批方式可配置。

### 多 claim 与终态控制

```text
VERIFYING --next_plan--> EXECUTING        # 还有下一个 claim
VERIFYING --verification_completed--> REPORTING
任意非终态 --stop--> STOPPED
任意非终态 --fail--> FAILED
```

终态（`COMPLETED` / `FAILED` / `STOPPED`）不可再转移。

---

## 五、证据链与治理（对应架构图右侧）

这是参赛文档中最能体现“严谨性”的部分，建议单独一页：

1. **Claim 来源**：`page / quote / table / figure`，`provenance` 取值 `verified / unverified / mismatch`。quote 在论文中找不到就不能进入核验。
2. **Run 绑定**：每次运行绑定 `claim_id` / `plan_id`，记录 `exit_code`、`stdout_sha256`、是否截断。
3. **规则快照**：`expected / observed / tolerance / operator / criteria / rule_version` 全部落盘。
4. **聚合结论**：`FAILED > DIFFERENT > INSUFFICIENT_EVIDENCE > PASS`，只有全部选中 claim 都 PASS 才聚合为 PASS。
5. **自主结论**：进一步映射为 `REPRODUCED / PARTIALLY_REPRODUCED / NOT_REPRODUCED / INCONCLUSIVE / EXECUTION_FAILED`。
6. **证据成熟度**：0–100 分 + A/B/C/D 等级，是“证据完备度”，**不是 verdict**。单次成功运行最高 60 分（C），本机执行最高 65 分。
7. **审批门**：自动模式只允许通过安全校验的补丁；人工模式在 `AWAITING_PATCH` 等待批准。
8. **安全边界**：默认仅 loopback；Docker 使用 no-network / cap-drop / no-new-privileges；SSH 做 work_dir 包含性校验。

**fail-closed 规则**（可以放在“严谨性”页）：

- 运行非 succeeded → `FAILED`
- 退出码非 0 → `FAILED`
- `plan_id` / `claim_id` 与计划不一致 → `FAILED`
- stdout 被截断 → `INSUFFICIENT_EVIDENCE`
- 指标缺失 / 非有限数 / 负容差 → `INSUFFICIENT_EVIDENCE`

---

## 六、真实案例（Grokfast 2024）

- 论文：Lee et al., *Grokfast: Accelerated Grokking by Amplifying Slow Gradients*, arXiv `2405.20233`。
- 主张：Grokfast EMA 配置在模块乘法 Transformer 任务上约 **910** 次迭代达到 95% 验证准确率，容差 ±300。
- 环境：RTX 4060 Laptop GPU，PyTorch `2.11.0+cu128`，CUDA 12.8。
- 观测：**900** 次迭代，`max_val_acc=0.996993`，规则 `abs_error 10 <= 300`。
- 结论：**PASS**；证据成熟度 60/100（C），因为只有一次本机成功运行。
- 其他已验证路径：WSL SSH 真实部署、真实 Codex CLI 代码委派（产出 diff，未直接应用）。

> 注意表述边界：这是**单主张复现**，不是“整篇论文被独立验证”。

---

## 七、建议的 PPT 分页（10–12 页）

| 页 | 标题 | 内容 |
|---|---|---|
| 1 | 封面 | ReproLens 复现镜 · 主张驱动的论文实验复现 Agent |
| 2 | 问题与定位 | “代码能跑 ≠ 论文复现”；表格对比常见做法 vs ReproLens |
| 3 | 总体架构 | 插入 `reprolens-architecture-execution.png` 上半部分 |
| 4 | 五层职责 | 输入 / 交互 / 编排 / 能力 / 证据，逐层一句话 |
| 5 | 执行主流程 | 六步流程 + 三个人工介入点 |
| 6 | 项目状态机 | 插入架构图底部状态机 |
| 7 | 失败与自修复 | 失败 / 指标不一致 → 反思 → 安全补丁 → 自动或人工重试；轮次预算上限 |
| 8 | 证据链与治理 | 右侧七点 + fail-closed 规则 |
| 9 | 真实案例 | Grokfast 910 vs 900，PASS，60/C |
| 10 | 安全边界 | loopback、Docker 隔离、SSH 校验、PatchManager |
| 11 | 工程化 | 幂等/租约/revision CAS/SSE/证据包 checksums/CI |
| 12 | 总结与边界 | 已做到什么、尚未做到什么（诚实边界） |

---

## 八、可以直接引用的表述

- “ReproLens 把大模型的能力放进一个可验证、可审批、可恢复、可交付证据的状态机里。”
- “模型可以提出主张、计划和补丁，但不能写最终 verdict。”
- “论文页面图像作为视觉证据保留，而不是被粗暴转成文字。”
- “代码 Agent 只返回 diff，补丁通过安全校验后可由 Agent 自动应用，也可切换人工审批。”
- “Agent 会在失败和指标不一致时反思并重试，但最终是否复现由规则结果与预算状态共同决定。”
- “最终结论由确定性规则计算，缺失证据一律 fail closed。”
- “证据成熟度衡量证据完备度，不等同于统计意义上的可复现性。”

---

## 九、诚实边界（建议保留在最后一页）

- 当前是单机可信控制面，**没有认证 / RBAC / 多租户**，不应直接暴露到公网。
- CodeAgent 仍是宿主 CLI 或命令执行，**不是真正的容器 / VM 沙箱**。
- 运行中崩溃会把项目标记为 FAILED，**尚无 running Run checkpoint 续跑**。
- 规则版本是数字 + 自由文本，**尚无签名规则注册表**；证据包有 checksums 但无签名。
- 首版主要面向轻量 Python 项目，不承诺任意学科或大规模 GPU 论文。

> 参赛或答辩时主动说明边界，通常比夸大能力更可信。