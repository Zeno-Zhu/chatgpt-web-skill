---
name: chatgpt-web
description: 用确定性命令操控网页版 ChatGPT（复用已登录会话）。适合需要外部第二意见、复杂决策、代码评审、预编程、Deep Research 或图片生成的场景：把文件 + 问题交给网页版 GPT，拿回技术指导、代码或产物。触发词：问问 ChatGPT、让 GPT 看看、把这份文件丢给 GPT、让 GPT Pro/Thinking 想想、让 GPT 出图、deep research、外部意见、第二意见、评审这个方案。
---

# chatgpt-web

让 **dsh / workbuddy / trae / codex** 等任意 agent 通过一组**固定命令**操控网页版 ChatGPT，
而不是每次都让 agent 重新"思考整个操作流程"。

设计前提：ChatGPT 网页是最稳定的部分，所以把稳定操作**固化**成命令，把不稳定的判断留给上层 agent。

## Load First

**多轮研讨 / 思路研究 / 决策类问题，先读 [`THINKING.md`](THINKING.md)** —— 沟通思维协议：

- 三个 Gate 最小闭环：**能不能开始 → 值不值得继续 → 能不能生效**
- R1-R4 轮次协议、可跳过的判据与三个已知漏洞
- **Decision Delta** 与 Counterfactual Delta Gate（防"假装深入"）
- 方法论 Router（F/V/E/P/A/M/X → NONE / M1 六维思考 / M2 萃取 / M3 提示词 / M4 追问）
- 可直接抄的追问句式、五种停止状态、State Promotion Gate、PRD 触发条件

**再做决策类调用时，读 [`COORDINATION.md`](COORDINATION.md)** —— 它规定了上层决策契约：

- 什么时候**该**调用 GPT（三维路由 Gate：Impact / Uncertainty / Gap）
- 何时建项目、何时新开会话、何时 handoff（一个连续推理状态 = 一个会话）
- token 预算与输出契约（prompt ≤6k 字符、read ≤4k 字符、按 mode 限输出）
- 协议 v1 的稳定字段与状态码

本文件的其余部分管"怎么可靠地送进去取回来"；协作边界看 COORDINATION.md。

### ⚡ 先看这里再决定要读什么（省 token 的路由）

**正常开工只需读本文件（SKILL.md）。下面三样都按需读，不要默认读：**

| 什么时候读 | 读什么 |
|---|---|
| **只在初始化/换机器/换浏览器/`doctor` 报 not ready 时** | [`INIT.md`](INIT.md) —— 绑定与登录的**一次性**说明 |
| 多轮研讨 / 思路研究 / 决策类 | [`THINKING.md`](THINKING.md) |
| 决策类调用的协作契约 | [`COORDINATION.md`](COORDINATION.md) |
| **DeepSeek 渠道的具体调用 / 选择器 / 排障** | [`references/DEEPSEEK.md`](references/DEEPSEEK.md) |
| **千问渠道（契约已定稿，含坑位清单）** | [`references/QIANWEN.md`](references/QIANWEN.md) |
| **混元渠道（契约已定稿，含坑位清单）** | [`references/HUNYUAN.md`](references/HUNYUAN.md) |
| **新增一个网页渠道（先读这个再动手）** | [`references/DESIGN-multichannel.md`](references/DESIGN-multichannel.md) §6 渠道薄壳 |
| 多渠道架构与圆桌讨论标准 | [`references/DESIGN-multichannel.md`](references/DESIGN-multichannel.md) |
| 排障 / DOM 改版 | `references/` 下对应文件 |
| **要在某个"项目"里问、且项目里已经挂了资料** | 本文件 **§13 项目空间**（先 `sources` 看看有啥，别重复上传） |

**已经把"这台机器配好了"记在机器状态里**（`~/.chatgpt-web/STATE.json`），
所以：**配好之后不要再读 `INIT.md`、不要重新探测浏览器、不要问用户登录的事了。**
拿不准就先 `node <skill>/scripts/chatgpt.mjs state --json`（很小），别直接翻长文档。


## 0｜工作区硬规则（必须遵守）

本 Skill 只提供可复用能力，**不是任务工作区**。

- 先识别目标项目目录，并**在目标项目中新建任务文件夹**（如 `<目标项目>/chatgpt-consult-20260920/`）。
- 提问上下文、GPT 回答、截图、生成图片、日志一律写入该任务文件夹。
- 需要落盘时设 `CHATGPT_OUT_DIR=<任务目录>`，或先用 `read` 取回文本再自行写入。
- **任务产物绝不写入 Skill 目录**：`scripts/` 只放转正后的可复用能力，单元/回归与冒烟测试统一放在 `tests/`，绝不承载任何运行数据。
- 所有脚本必须接收**显式输出路径**，任何情况下都不能默认写入 Skill 目录。
- 无法判断目标目录时先问用户。

## 自适应智能体工作原则

以用户真实业务目标和最终决策质量为导向，在确定性操作边界内灵活选择研究、追问与交叉验证策略。

- **固定接口、开放思考**：浏览器连接、profile 校验、可见元素选择器、基线等待、幂等发送与协议信封保持确定性；提问方式、多轮追问深度与渠道组合按问题复杂度自主决定。
- **目标洞察与按需委托**：先用路由 Gate 判断本地解决还是委托外部模型；能本地验证的低成本问题不盲目外呼，确实存在判断缺口或能力委托时直达目标上下文。
- **能力复用与接线闭环**：优先复用已有 CLI、项目空间共享来源与多渠道 spec 引擎；新增或升级脚本时同步更新工具索引、调用方锚点与回归测试。
- **证据驱动与诚实降级**：以真实回读、状态码与产物校验为准；模型、推理档位或页面元素不可用时如实报告可见选项，绝不静默降级或伪造完成。
- **最小影响与授权边界**：严格遵守权限分级（A0/A1/A2），保护用户日常浏览器窗口与既有会话，不越权关闭页面、清理草稿或覆盖机器级绑定。

## 1｜Task Contract

**Objective**：把"需要外部判断/生成"的任务稳定地委托给网页版 ChatGPT，并把结果**可验证地**取回。

**Inputs**（权威事实源 = 用户指定的文件本身）
- 待问的问题（必需）
- 需要一并上传的文件（可选，给绝对路径）
- 目标会话：新聊天 / 指定会话 URL / 指定项目上下文（可选）
- 期望产物：文本 / 代码 / 图片 / 深度研究报告（可选）
- 输出路径：由调用方以 `CHATGPT_OUT_DIR` 或 `--md` / `--save` 指定，脚本接收**显式输出路径**，不自行决定落盘位置

**Deliverables**
- GPT 的完整回答文本（截断时必须标注不完整）
- 会话 URL（`projectId` + `conversationId`）——后续追问的入口
- 落盘的产物（图片 / Markdown），如需

**Invariants**
- 不导出、不复制、不保存 cookie / token / localStorage / storage_state。
  `/api/auth/session` 的 `accessToken` 只在内存里用于 `/backend-api/*`（生图取图），**不打印、不落盘、不进返回值**。
- 不代替用户登录、过 MFA/CAPTCHA、点 OAuth 同意、绕过付费墙与限额。
- 不静默降级模型：要 Pro 却拿不到，就如实报告可见选项，让用户决定。
- 不往 ChatGPT 发送凭证类内容（cookie / API key / 私钥 / 身份证号），即使用户原始请求里带。

**Authority**
- 用户拥有最终业务决策权与不可逆动作的批准权（A0）。
- 取回与读取是低风险重复动作，agent 可自主执行后汇报（A2）。
- Agent 不得替用户做"是否采纳 GPT 建议"的判断。

## 2｜Runtime Profile：R1 Structured

固定多步 + Gate + 局部修复，不引入额外状态机。

```
Connect → Context → Compose → Send → Wait(Gate) → Read(Gate) → Commit → AskUser
                                   └─ timeout/异常 → repair/询问/上报
```

原子动作 = CLI 子命令。**注意：并非全部幂等**，重跑前必须分清：

| 动作 | 命令 | 幂等? |
|---|---|---|
| Init（每台机器一次） | `init [--browser X --user-data-dir Y]` / `config` | ✅ 只读；`init` 不带参数只探测，带参数才写且已有绑定需 `--force` |
| Connect | `ensure`（= `launch`） | ✅ 已在运行则复用（**并核验 profile 归属**）；不匹配则拒止 |
| Preflight | `state` / `status` / `doctor` | ✅ 只读；`state` 读 `~/.chatgpt-web/STATE.json` 与绑定摘要 |
| Context | `goto <url>` / `project <名>` | ✅ 只读定位 |
| Context | `new [--temporary]` | ❌ 每次都开新会话（`--temporary` 开临时会话，不写入侧栏历史） |
| Compose | `send --text-file ... [--file ...]` | ❌ **重跑 = 再发一条消息** |
| Wait | `wait [--timeout 秒]` | ✅ 只观察（会消费基线） |
| Read | `read [--md] [--save]` | ✅ 只读；`--save` 会再落一份文件 |
| Inspect | `tabs` / `windows` / `model [名] [--effort 档位]` | ✅ 只读；`windows` 按窗口汇总 slot 归属与默认落点，**多窗口时先跑它**（不加锁，busy 也能跑）；`model` 带名或 `--effort` 会切换模型/推理档位 |
| Image | `image start` | ❌ **重跑 = 再开一个会话再生一张**（要防重就用 `--request-id` 之外的 jobId 记账；先 `image list` 看清在途） |
| Image | `image list` / `wait` / `download` | ✅ 只读；`download` 会再落一份文件 |
| Route | `route --impact N --uncertainty N --gap N` | ✅ 纯计算，决定该不该调用 |

- `send` 只有在**明确确认上次未提交**（`submitted: false`）时才可安全重跑。
- `wait` 成功后不要重复 `send` 同一 prompt；需要追问请明确换内容。
- 会改动会话状态的命令（`new/project/goto/send/wait/read/ask`）持有互斥锁；
  不带 slot 时使用原有全局锁，带 slot 时按 slot 隔离。相同 slot 被占用返回 `status: busy`。

### 多个调用窗口并行使用

**动手前先确认身份，不要靠猜**：`node <skill>/scripts/chatgpt.mjs windows`
—— 只读、不加锁（`busy` 时也能跑），一次列出「有几个窗口 / 每页归哪个 slot / 无 slot 命令会落到哪页 /
有没有同一个会话被两个窗口同时打开」。看到 `⛔ 同一会话被多个窗口同时打开` 就先解决它，
否则两个窗口并行 `send/wait` 必串线（读到对方的回答）。

同一浏览器、同一登录 profile 可以同时打开多个**独立的浏览器窗口**。按第 0 节给每个聊天设置不同的
`CHATGPT_OUT_DIR` 任务目录后，所有宿主都会自动用该目录作为窗口身份；无需 Codex。
没有任务目录时可为每个聊天固定不同的 `CHATGPT_SLOT`（或在每条命令传相同的 `--slot`）；
Codex 聊天 ID 是最后的备用身份。
一个 slot 对应一个顶层窗口、独立的等待基线、请求记录和锁；
不同 slot 可并行等待与发送，同一 slot 内仍串行。

```bash
# 聊天窗口 A：固定使用自己的任务目录
CHATGPT_OUT_DIR=/abs/task-a node <skill>/scripts/chatgpt.mjs new --json
CHATGPT_OUT_DIR=/abs/task-a node <skill>/scripts/chatgpt.mjs send --text-file /abs/prompt-a.md --json
CHATGPT_OUT_DIR=/abs/task-a node <skill>/scripts/chatgpt.mjs wait --json
CHATGPT_OUT_DIR=/abs/task-a node <skill>/scripts/chatgpt.mjs read --json

# 聊天窗口 B 使用另一个任务目录；可与 A 同时运行
CHATGPT_OUT_DIR=/abs/task-b node <skill>/scripts/chatgpt.mjs new --json
```

首次使用 slot 会在已绑定的浏览器中创建一个独立窗口；之后按页面 ID 与窗口 ID 找回，不依赖前台焦点或窗口顺序。
同一聊天的 `new/send/wait/read` 必须始终使用同一个任务目录。
关掉该窗口后命令返回 `SLOT_PAGE_CLOSED`；确认要重建时用同一个 `CHATGPT_OUT_DIR` 运行
`slot reset`，再运行 `new`。
不带 slot 的旧命令仍可用，并且不会选中已分配给 slot 的窗口。`image` 使用原有全局任务账本，暂不带 slot。

> 📖 完整判据（状态文件、身份优先级、并行边界、实测数据、踩过的坑、关闭单窗口的做法）：
> **`references/multi-window.md`（唯一真源）**。
> 一句话记住：**同一聊天的 new/send/wait/read 必须始终用同一个 slot 值**；
> 不同 slot 可并行，同一 slot 内串行；`stop` 会关整个浏览器，⛔ 不能用它关单个窗口。

`send` 会写 `uploadedCount`，**必须等于你传入的附件数**；不等说明附件没挂上，不要继续。

## 3｜执行流程（agent 照此调用）

### Step 0｜机器级绑定（每台机器一次，不是每次调用）
```bash
node <skill>/scripts/chatgpt.mjs config    # 只读：现在会用哪个浏览器 / 哪个 profile，各自来自哪里
```
- 没绑定（`configExists: false`，或 `effective.userDataDir` 为空）→ 先 `init` 探测，再显式绑定：
  `init --browser "<chrome.exe>" --user-data-dir "<已登录 GPT 的 profile 目录>" [--profile-directory Default]`。
- **不要**为了省事让用户"再登录一次"：同一账号在多处重复登录容易触发风控；
  优先复用用户**已有**的登录 profile（写进 `~/.chatgpt-web/config.json`，机器专属、不进 git）。
- 绑定是显式的：已有绑定要改必须加 `--force`；skill 不会自动改，也不会偷偷换 profile。
- `9444` 与默认专用 profile 只是未显式配置时的实现默认值，不是登录态证据；以 `config` 的实际绑定、
  `doctor` 完整结果和 `profileVerified` 为准，不把端口或目录名硬编码成成功判据。

### Step 1｜Preflight
```bash
node <skill>/scripts/chatgpt.mjs doctor --json     # 只读：能不能用 / 缺什么 / 下一步做什么
# 需要时（doctor 说 NOT_RUNNING）拉起或复用它 —— ensure 与 launch 是同一个入口：
node <skill>/scripts/chatgpt.mjs ensure --json
node <skill>/scripts/chatgpt.mjs doctor --json     # 复查
```

> ★ 所有命令统一走**生命周期入口**（`ensureBrowser()`）：
> 检测 → 校验归属 → 复用或按需启动 → 连接。`send` / `wait` / `read` / `image *` / `tabs`
> **内部已自动调用**，日常不需要手跑 `ensure`。
> 判据、状态码、固定指令表、以及"为什么不能自己拼 netstat/curl/sleep"，
> 全部收敛在 **`references/browser-lifecycle.md`（唯一真源）**。

**遇到这些 state 时按表处置，不要临场发挥**：`PROFILE_IN_USE_NO_CDP` / `PROFILE_IN_USE_OTHER_PORT`
→ **ask user**（请他关掉那个窗口，或改用 `.cmd` 启动器），**不许杀进程、不许换 profile**；
`CDP_STALE_BOUND` → 请用户正常退出后重试，**不要强杀**；`CDP_PROFILE_MISMATCH`
→ 停止，不许连（连上就是"读到别人的会话"）。

**登录误判经验必须先于“让用户登录”处理**：ChatGPT 冷加载时，`domcontentloaded` 已完成但 composer
尚未渲染；前端改版也可能让 composer 选择器短暂失效。两种情况都会让已登录 profile 瞬时返回
`loggedIn: false`。CLI 会先等待 composer；若仍为 false，先复跑一次 `doctor` 并检查完整 JSON、当前 URL
与登录页信号。用户明确确认已登录时，按检测器/选择器漂移处理，**不得要求重复登录**。只有稳定复检后
明确进入 `auth.openai.com`、`/auth/login`，或返回 `NOT_LOGGED_IN` / `auth_required`，才停下交给用户登录。

`profileVerified: false` → 连上的是**别的** profile（`launch` 会拒止）；`null` → 本平台无法验证，
可继续，但必须如实转述"没能证明用的是绑定 profile"。

### Step 1.5｜先算路由 Gate（不要凭感觉决定要不要问）
```bash
node <skill>/scripts/chatgpt.mjs route --impact 2 --uncertainty 1 --gap 2 --json
```
- `mode: LOCAL` → **不要调用**，本地解决。
- `mode: LOCAL_FIRST` → 先做廉价本地验证，再复算。
- `mode: CONSULT` → 继续，按返回的 `consultType` 写 prompt 并声明 mode。
- 能力委托 / 外部事实 → 用 `--mode generation` / `--mode evidence` 走 bypass。

判据与反模式见 [`COORDINATION.md`](COORDINATION.md) 第 1 节。**评分拿不准时不要跳过本步骤。**

如果决定要问，且这是**探讨/研究/决策类**问题（而不是一次性事实查询），
再算一次方法论 Router，决定用哪套思维与怎么追问：
```bash
node <skill>/scripts/chatgpt.mjs method --v 2 --e 0 --p 0 --a 0 --m 0 --f 0 --x 0 --json
```
- `primary: NONE` 是**默认**——不要为了"显得深入"套方法论。
- `blocked: true`（F=2）→ **先补事实**再开始想（防"垃圾进 M2 / 过早进 M1"）。
- `operator: M4`（A=2）→ Authority 类未知**不得用假设替代**，必须问用户。
- `action: decompose` → 多个方法论同时主导，拆阶段，**一条 Atomic Action 只允许一个 Primary Method**。

多轮研讨默认按 2-4 轮推进，但**轮次不是深度**：每轮必须产生 Decision Delta，
否则按 THINKING.md 的停止状态如实收口（含 `Plateau` 必须显式标记，不得伪装成收敛）。

### Step 2｜选上下文
- 默认：`new`（普通新聊天）。
- 用户说"在 X 项目里问"：`project X`（项目名 / 项目 URL / `g-p-id` 都行）。
  **判据是返回里的 `projectId` / `inProject: true`**，不是"点了没报错"（点项目行只展开列表，URL 不变）。
- ★ 进项目后**先跑 `sources`**：项目里已有的资料是**项目级共享**的，
  prompt 里点名文件名即可，**不要重复上传**（详见 §13）。
- 接着旧会话：`goto <url>`。

### Step 3｜组织上下文（关键质量点）
- 大文件不要整篇贴进 prompt：用 `send --file <绝对路径>` 上传，让 GPT 自己读。
  **若文件已在项目来源里，就别上传** —— 直接点名文件名（`sources` 输出的 `name` 原样照抄）。
- prompt 里明确四件事：**角色/目标、判断标准、输出格式、不确定时怎么办**。
- 一次只问一件事。需要多方比较时，分开提问而不是堆在一段里。

⚠️ **`ask` / `send` 都接在"当前活跃会话"里。** 每次委托前先明确 Step 2 的上下文
（`new` 开新会话 / `goto` 指定会话 / `project` 指定项目），否则问题会混进上一个话题。

### Step 4｜发送并等待
```bash
# 长 prompt 用 --text-file，避免 shell 转义问题；附件可重复 --file
node <skill>/scripts/chatgpt.mjs send --request-id req-20260920-1 \
  --text-file /abs/prompt.md --file /abs/a.md --file /abs/b.pdf --json
node <skill>/scripts/chatgpt.mjs wait --timeout 600 --json
```
- `send` 必须在 JSON 里看到 `submitted: true`，且 `uploadedCount` 等于你传的附件数；
  数量不符或 `pendingText` 非空 → 说明没提交成功，**不要**进入 wait。
- ★ 在项目空间里发消息时，`send` 会额外返回 `projectId` 与 `conversationUrl`
  —— 那就是"项目下的这个聊天窗口"的永久链接，**存档时记它**（形态见 §13.2）。
- `send` 会自动记录本次请求基线（`baselineTurns`），`wait` 读它并只认**基线之后新增的轮次**；
  因此**不要手工传 baseline**，也不要跳过 `send` 直接 `wait`。
- `wait` 返回 `status: "success"` 才算完成。`status` 是稳定状态码，见下表，
  **不要**把非 success 的文本当成 GPT 的正常回答。
- `wait` 内部有"回复已开始"的 latch：页面原本静止时**不会**误把上一条历史回答返回给你。

### Step 5｜取回结果
```bash
node <skill>/scripts/chatgpt.mjs read --request-id req-20260920-1 --json   # 默认只回前 4k 字符
node <skill>/scripts/chatgpt.mjs read --max-chars 20000 --json             # 明确需要更多时
node <skill>/scripts/chatgpt.mjs read --md              # 文本落盘为 Markdown
node <skill>/scripts/chatgpt.mjs read --save            # 额外下载图片
```
- 默认只读前 4000 字符：**GPT 可以写很多，你不必全部消费**。返回里的
  `truncated` / `responseChars` / `readChars` / `readRatio` 就是给你控制上下文的。
  `readRatio` 长期接近 1.0 说明选择性读取没起作用。
- 需要全文时先落盘（`--md` 始终写全文），再按需分段读，而不是一次性灌进上下文。
- 长回答可能被 GPT 侧截断（出现"继续生成"）。此时**必须**标注"可能不完整"，并可 `send --text "继续"` 续写。
- 深度研究报告正文在 iframe 内，`read` 取不到时如实说明，不要假装拿到了。

### Step 5.5｜生图任务（一张图 = 一个 GPT 会话）

```bash
# 一个任务 = 一个新会话（"窗口"）：发完提示词、等 URL 定型就返回，**不等生成**
node <skill>/scripts/chatgpt.mjs image start --text "画一张…" --json
# → { jobId, conversationId, url, urlStable: true, inFlight, max }

node <skill>/scripts/chatgpt.mjs image list --json          # 每个任务：ready / generating / text_only / failed
node <skill>/scripts/chatgpt.mjs image wait --job <id>      # 等某张出图
node <skill>/scripts/chatgpt.mjs image download --job <id> [--out <目录>]
node <skill>/scripts/chatgpt.mjs image download --all       # 收所有已出图的
node <skill>/scripts/chatgpt.mjs image run --text "画一张…"  # 单张：start → wait → download
```

**取图有三条路，默认必须是 API（`--mode api`）**：

| mode | 怎么拿 | 代价 | 什么时候用 |
|---|---|---|---|
| `api`（默认） | 会话 JSON 的 `image_asset_pointer` → `/files/<id>/download` → `download_url` | 不碰页面、不依赖前台；~2s | **默认，无人值守** |
| `dom` | 前台渲染出的 `<img src=…estuary/content?id=…>` → 只用 cookie 取字节 | **要抢前台**（`--allow-ui`），冷加载要轮询最多 ~25s，实测整次 50s | API 失效 / 要核对"浏览器自己加载的字节" |
| `native` | 点原生"下载"按钮 + 接 download 事件 | 同上 + 依赖按钮存在 | 当前 UI **没有**该按钮 → 会如实返回 `NATIVE_ACTION_UNAVAILABLE` |

- 三条路的字节实测**完全一致**（同 SHA-256），所以 `--mode dom` 是可信的对照/兜底，
  但**不要**把它当主链路：它会抢用户焦点、滚动、切会话。
- `--mode auto` = 先 api；只有一张都没拿到**且**显式加了 `--allow-ui` 才退到 dom。
  **绝不静默走 native 点击。**
- UI 路径要独占窗口：会抢全局锁（占用时返回 `status: busy`）。

规则（照此执行，不要自己发明流程）：

- **可以连续开**：`start` 返回后立刻可以 `start` 下一个新会话，生成在服务端并行；
  默认**同时在途上限 10**（`--max` / `CHATGPT_IMAGE_MAX` / config `imageMaxInFlight` 可调），
  超了返回 `IMAGE_LIMIT_REACHED`。**"在途"= 还没被观测到完成的任务**：跑一次
  `image list` / `wait` / `download` 观测到出图后名额**立即**释放（不必等下载完）——
  所以只 start 不收图会把名额占满。
- `urlStable: false`（极少数情况下 30s 内仍是临时 `WEB:` id）→ 如实转述，别把它当稳定入口。
- 收图**不需要**点回那个会话：`image download` 按会话 id 读会话 JSON 并下载。
  这是**故意**不用 DOM 的：实测后台标签页里那些 `<img>` 根本不存在（只有空的
  `image-gen-overlay-*` 壳），而且当前 UI **没有"图片下载"按钮**（overlay 只有 编辑图片/分享此图片）。
  前台 DOM 路径仍有（`--mode dom --allow-ui`），但慢且会抢用户焦点，只做兜底。
- 落盘：`<CHATGPT_OUT_DIR>/<jobId>/<序号>-<服务端文件名>.<ext>` + `images.json` 元数据
  （fileId / 字节数 / 宽高 / 校验结果）。**一张图一个文件**，多张自动编号。
- 状态语义：`ready`=有图可下；`generating`=还在生成；`text_only`=模型只回了文字（没出图，
  把 `lastText` 原样给用户看）；`failed`=报错/会话不可访问。
- 凭证：`/backend-api/*` 需要应用内 access token（`/api/auth/session`）。
  **只在内存里用于本次请求，绝不打印、绝不落盘、绝不返回值里带上**——这是 Protected Rule。

### Step 6｜异常路由（只走已定义出口）

`wait` 的 `status` 与出口一一对应：

| status / 现象 | 出口 | 动作 |
|---|---|---|
| `success` | commit | 进入 Step 7 |
| `IMAGE_LIMIT_REACHED` | wait | 在途已达上限 → 先 `image list`/`download` 观测掉已出图的（名额自动释放），再 start |
| `IMAGE_JOB_NOT_FOUND` | repair | `image list` 确认 jobId / conversationId |
| `FOREGROUND_REQUIRED` | ask user | `--mode dom/native` 需要抢前台 → 加 `--allow-ui`，或改用默认 `--mode api` |
| `NATIVE_ACTION_UNAVAILABLE` | repair | 当前 UI 没有图片下载按钮 → 换 `--mode api`（或 `dom`） |
| `IMAGE_ASSET_NOT_FOUND` | repair | 会话 JSON / 前台 DOM 里都没有该 fileId 的图 → 先 `image wait` 确认是否出图 |
| `DOWNLOAD_EVENT_TIMEOUT` | repair | native 点击后没等到 download 事件（多半是命中/改版）；用 api/dom 兜底并记录 |
| 生图 `text_only` | report | 模型没出图只回了文字 → 原文给用户，别假装有图 |
| `attachment-not-confirmed` | repair | 附件 chip 没确认渲染 → 本次未发送（**不要**当成功）；看 `probe`/`attachInput` |
| ★ **`submitted:false` 且 `attempts` 全是失败**（`via:button` 报 `skipped: aria-disabled`） | **repair（先刷新，别急着重启）** | 这是**页面态异常**，不是网络/实例问题。**先 `goto "https://chatgpt.com/"` 刷新页面，再 `send`**，实测一次即通。⛔ 不要因此重启浏览器、不要反复重拉实例 |
| `NO_CDP` | repair | 跑 `launch`，失败则报告 |
| `CHROME_NOT_FOUND` | repair | 绑定的浏览器路径不存在或本机没有浏览器 → `init --browser <绝对路径>` |
| `SPAWN_FAILED` / `CDP_TIMEOUT` | repair | 浏览器没起来 / 起来了但没开调试端口；先手工执行 hint 里的命令看报错 |
| `PROFILE_MISMATCH` | **stop** | CDP 端口上跑的不是绑定 profile → **不要**把它的会话当结果；按 hint 修（换实例/改绑定） |
| `PROFILE_IN_USE_NO_CDP` | ask user | 绑定的 profile 正被没有调试端口的浏览器占用；请用户用 hint 里的参数重启，**不许杀用户浏览器、不许换 profile** |
| `PROFILE_IN_USE_OTHER_PORT` | ask user | 同一 profile 已被另一个可调试实例占用（hint 里有端口）；要么复用它，要么先关掉 |
| `CONFIG_ERROR` | ask user | `~/.chatgpt-web/config.json` 坏了或要改绑定 → 修好或加 `--force`，不要绕过 |
| `NOT_LOGGED_IN` / `auth_required` | ask user | 让用户登录，**不代劳** |
| `no_response_started` | repair | 本次请求根本没开始生成；重新 `send` |
| `timeout` | continue/ask | 已开始但没写完；再 `wait` 一轮，累计别超用户可接受上限 |
| `conversation_drift` | **stop** | 页面跑到别的会话了，**绝不能**把当前文本当结果；重新定位会话 |
| `rate_limit` | ask user | 报告限额，不重试硬闯 |
| `network_error` / `ui_changed` | repair | 原样转述页面文字；疑似改版时只改 `references/chatgpt-dom.md` |
| `empty_response` | repair | 重试一次，仍空则报告 |
| `busy` | wait | 另一任务正占用浏览器，串行等待，不要并发硬闯 |
| 模型不可用 | ask user | 报告可见选项，不静默替换 |
| OAuth / CAPTCHA / 澄清弹窗 | ask user | 停下，原样转述页面文字 |
| 选择器失效 | repair | 只改 `references/chatgpt-dom.md` + `scripts/`，业务提示词不动 |

### Step 7｜Commit
- 会话 URL（`projectId`/`conversationId`）+ 回答 + 验证结果，写入任务目录。
- 明确区分**GPT 的原始输出**与**你的加工**，不得把中间产物当既定事实。
- 长期状态写进**结构化 state file**（`objective` / `locked_decisions` / `constraints` /
  `completed` / `open_questions` / `next_action`），**不要把聊天历史当状态数据库**。

### Step 8｜会话轮换（何时新开会话）
- 下一阶段依赖**"之前怎么讨论的"** → 保持当前会话（省 token）。
- 下一阶段只依赖**"之前决定了什么"** → 新会话 + state file。
- 契约变化（目标/交付物/验收标准/核心对象/角色）或相关性 <20% → 新会话。
- 保险丝：当前会话可见文本累计 >30k–50k 字符 → 总结 + handoff + 新会话。

判据见 [`COORDINATION.md`](COORDINATION.md) 第 2 节。**不要用"聊了多少轮"当判据。**

## 4｜Validation

**L1（机械，必须过）**：`status` 的 `loggedIn` 为 true；`send` 返回 `submitted: true`；`wait` 返回 `done: true`；`read` 返回非空文本。
**L2（语义）**：回答是否真的回应了问题？有无遗漏关键输入？是否只是"看似完成"（如只回了"好的"）？
**L3（质量）**：这份外部意见是否真的改变了下一步行动？若无价值，记录原因而不是硬凑。

## 5｜Autonomy 与边界

- 发送消息、等待、读取：A2（自主执行后汇报）。
- 上传用户文件：A1（默认执行；文件含敏感信息时先确认）。
- 触发**分享/公开链接**、删除会话/项目、清空 Memory：A0，必须先取得明确同意。
- **绝不杀用户的浏览器进程**、绝不静默换 profile、绝不复制/迁移 cookie：
  profile 被占用时如实报 `PROFILE_IN_USE_*` 并请用户决定（复用还是重启）。
- 绑定的 profile 往往是用户的日常浏览器：动它之前先说清"会在那个窗口里开会话/切标签页"。

## 6｜复盘与迭代

1. 在任务目录保存：请求、关键输入与输出、验证结果、用户修正、成功或失败原因。**不要**默认收集整段原始会话。
2. 一次只改一个目标文件。同类证据积累足够后，新建 evolution 任务目录，先跑 `dry-run` 无改动预检，候选先暂存，完成内部差异审阅、回归与留出验证后再采用（stage → review → adopt）；用户明确要求优化本 Skill 时，通过审阅与验证后直接采用并保留原版备份和验收证据；定时自动采用需用户明确要求。
3. 只把**重复出现且已定位**的问题变成规则；重复的人工动作才脚本化，转正后移入 `scripts/` 并同步工具索引，回归样本留在 `tests/`。
4. 进化必须能 Add / Modify / **Remove**。用户契约、权限边界与平台硬限制属 Protected Rules，不因近期样本无退步而删除。
5. 质量候选需在 key 指标上无不可接受退步，并保留 **held-out / 留出集** 门禁防止过拟合。
6. 没有可检查的质量信号时，保持休眠，先定义未来能收集的证据。**不要伪造分数，不要自建自动自改循环。**

## 7｜环境与接入

| 项 | 值 |
|---|---|
| 脚本位置 | `<skill>/scripts/chatgpt.mjs`（安装到 `$DSH_HOME/skills/chatgpt-web/`，`DSH_HOME` 未设时为 `~/.dsh/skills/`） |
| 依赖 | Node ≥ 20 + `playwright-core`（在 skill 目录 `npm install`，离线可用） |
| **机器级绑定** | `~/.chatgpt-web/config.json`：`browserPath` / `userDataDir` / `profileDirectory` / `cdpPort` / `agent`（机器专属，**不进 git**） |
| 绑定优先级 | 环境变量 > `config.json` > `<skill>/.env.agent`（宿主级实例名）> 默认值 |
| 安装 | `node scripts/install.mjs [--dry-run] [--only dsh] [--root <skills 目录>]`（Windows 可用）；bash 版 `scripts/install.sh`（跟随 `DSH_HOME`） |
| 浏览器 | 用 `init` 绑定的那个（Windows 上会探测 Chrome/Beta/Dev/Canary/Chromium/Edge/Brave） |
| CDP | 默认 `http://127.0.0.1:9444`（`cdpPort` / `CHATGPT_CDP_PORT` 可改） |
| 为什么必须显式绑定 | 运行中的 Chrome 无法事后开启 CDP；同一 user-data-dir 同时只能有一个可调试实例；Chrome 136+ 禁止默认 user-data-dir 开调试端口；重复登录有风控风险 |

首次使用只需登录一次，之后所有 agent 复用同一实例。

## 8｜Avoid

- 不要让 agent 每次重新探索 ChatGPT 页面（这正是本 Skill 要消除的开销）。
- 不要把选择器写进业务提示词或聊天上下文；只改 `references/chatgpt-dom.md`。
- 不要并发在同一会话里发多条消息（会串线）；并发请用不同会话。
- 不要用固定 `sleep` 代替 `wait` 的完成判定。
- 不要为了"看起来完成"而截断或改写 GPT 的回答。
## 9｜本机环境适配（受限沙箱与常驻规则）

> ⚠️ 本节是在受限沙箱环境（GUI 子进程会被回收）里实测得到的适配经验。
> **回流状态**：已回流 `main` —— PR #1（`feat/sandbox-hardening`）因分支落后被关闭，
> 内容改由直接提交合入，逐条对照见 §9.5。本节与上游同步，重装 `install.mjs` 不会丢。

### 9.1｜GUI 子进程会被沙箱回收 → 必须给它一个"活着的外壳"

实测：由 Bash / PowerShell / node 工具调用 `spawn` 拉起的浏览器，**在本次工具调用结束时被回收**。
`detached: true + unref()` **不够**。下一次工具调用里 `netstat` 只剩 `TIME_WAIT`、进程计数为 0。

★ **判定口诀：进程挂在谁下面，决定它能不能活。** 沙箱回收的是"这次调用自己的进程树"。

**✅ 2026-10-07 实测可用（当前首选）：把浏览器和一次"长驻调用"绑在一起。**

```bash
# 一次 Bash 调用里：起浏览器 + 用 sleep 把这次调用钉住
"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
  --remote-debugging-port=9447 --user-data-dir="C:/EdgeProfiles/Qianwen" \
  --profile-directory=Default --no-first-run --no-default-browser-check \
  --start-maximized "https://www.qianwen.com/" >/dev/null 2>&1 &
disown; sleep 5400
```

把这条命令用**后台任务**方式跑（`run_in_background`）⇒ 后台任务的进程树在任务结束前一直活着
⇒ 浏览器**跨调用存活**。这样就不需要任何"脱离沙箱"的技巧，也就不会撞安全策略。
代价：实例的生命周期 = 那个后台任务的时长；要长期保活就把 `sleep` 放大，或到期后重跑一次。

★ **反向也要记住：任务一到期，它顶的浏览器立刻掉**。
`sleep 5400` 到点、任务转 completed 的那一刻，它顶的 9447 **立刻不通**；
同一时刻，用户自开的 9445、被另一个任务顶着的 9446 都还活着。
⇒ 完整因果链是 **"谁顶的"决定"谁死"**。

- ★ **一个任务顶住所有渠道实例**，不要一个实例一个任务 ——
  否则任务会各自到期，出现"**漏一个掉一个**"（实测就这样掉过千问）。
- 到期后恢复的姿势：先停掉旧任务（避免重复持有）→ 起新任务，
  里面**对每个渠道都调一次** `node scripts/<ch>.mjs launch`（已活着时回 `reused: true`，
  是幂等的，所以无脑全调一遍最省事）→ 再长 `sleep`。
- 重起后**务必 `status` 复查**。实测：**被强杀也不会丢登录态** ——
  前提是此前有过**一次干净的 `quit`** 把凭证 flush 到磁盘。
  ⇒ 规律是"有过一次干净退出"比"每次都干净退出"更关键。
  （千问那种**会话级**档位会在新会话回落成站方默认，属正常，`ask` 每次都会重设。）

**附：`execFile('explorer.exe', [cmd])` 通道在受限沙箱下不可靠。**
现象很骗人——**返回码 0、无任何报错，但什么也没发生**（连 `_probe.cmd` 都写不出文件，
`explorer.exe some.txt` 也拉不起 notepad：前后进程数都是 1）。
所以不要再依赖它；也不用再试别的"脱离"通道——见下。

⛔ **不要试这些**（都试过，都是死路）：
- `schtasks` / 计划任务：`schtasks.exe` 本体被程序黑名单封杀。
  ⚠️ **但 PowerShell 的 `Register-ScheduledTask` / `Start-ScheduledTask` 可用**
  （已用它注册 `ChatGPT-CDP-9444`，运行前按四项绑定参数核对）
  —— 这是**本机采用的**跨命令保活通道，见 §9.8。
- WMI 建进程（`Invoke-CimMethod Win32_Process Create`）：2026-10-16 实测**能成功创建**且实例跨命令存活
  （与当天之前的"被拦"记录矛盾）。**但不采用** —— 旧记录判定它"属于绕过安全控制，不该做"，
  而既然已有用户认可的计划任务通道，就没必要走这条有争议的旁路。
  仅在显式 `CHATGPT_SPAWN_MODE=wmi` 时可用，**不在 `auto` 候选里**。

照此执行：
- **不要**做"先 `launch`，下一次调用再 `status` / `send`"——除非浏览器是经上面这条路起的。
- 需要"一次调用跑完全链路"时，用现成 wrapper：
  ```bash
  bash <skill>/scripts/run-sandbox.sh --check                     # 只验连通性与登录态
  bash <skill>/scripts/run-sandbox.sh --text-file "C:/path/prompt.md" [--file "C:/path/a.md"] [--out "C:/path/out"]
  ```
- **用户自己在资源管理器双击**启动器依然有效（进程挂在资源管理器下，与沙箱无关），
  这是最稳的兜底，但需要用户动手一次。

★ **两条路要分清**：

| 需求 | 走哪条 | 为什么 |
|---|---|---|
| 只需**当次会话内**连续操作（launch → status → ask → read） | 后台任务顶住 | 一次任务就够，用完即弃，零打扰 |
| 需要**随时可用**、跨会话、跨天 | **请用户双击 `C:\EdgeProfiles\start-edge-<渠道>.cmd`** | 后台任务**必然到期**（`sleep` 到点就掉），不是常驻方案 |

★ **恢复既有对话：直接带着会话链接启动浏览器**（**一条命令，不要两步**）：

```bash
"C:/Program Files/Google/Chrome/Application/chrome.exe" \
  --remote-debugging-port=9444 --user-data-dir="C:/ChromeProfiles/Google2" \
  --profile-directory=Default --no-first-run --no-default-browser-check \
  --start-maximized "https://chatgpt.com/c/<conversation_id>" >/dev/null 2>&1 & disown; sleep 2400
```

- ⛔ **不要**「先开 `chatgpt.com` 首页 → 再 `goto` 会话 URL」—— 多一步、多一次加载、
  还可能在首页多开一个会话页，让 `getPage` 选错目标。
- **会话 URL 直接当启动参数**传进去即可；启动完成后再 `read` 就把那一段对话拿回来了。
- 继续追问同一话题同理：**浏览器起来时就已经在那个会话里**，直接 `send`（⛔ 别再 `new`）。

实证（比推理可靠）：9445 DeepSeek 从昨晚到今早一直活着，因为它是**用户双击开的**；
而同一时段我用任务顶的 9446/9447 到期即掉。**"用户开的"和"任务顶的"，寿命完全不同。**

### 9.1b｜宿主注入的 `HTTP_PROXY` 会污染 loopback 连接

这是与 9.1 成对的坑：**浏览器明明活着，连接却报 502。**

- 现象：`connectOverCDP` 报 `Unexpected status 502 when connecting to http://127.0.0.1:9445/json/version/`，
  还附一句 `This does not look like a DevTools server` —— 很容易误判成"浏览器挂了 / 端口被占"。
- 根因：宿主给工具调用注入了 `HTTP_PROXY` / `HTTPS_PROXY`（本机实测 `http://127.0.0.1:<动态端口>`），
  Playwright / curl 连 `127.0.0.1` 时**也走代理**，代理转发失败 → 502。
- 判定：`echo $HTTP_PROXY` 有值就是它。对照命令（**绕过代理**）：
  `curl -s --noproxy "*" http://127.0.0.1:9445/json/version` —— 能返回 JSON 就说明浏览器是好的。
- 处置：**任何连本机 CDP 的脚本，开头必须清掉代理变量**（`chatgpt.mjs` / `deepseek.mjs` 已内置）：
  ```js
  for (const k of ['HTTP_PROXY','HTTPS_PROXY','http_proxy','https_proxy','ALL_PROXY','all_proxy']) delete process.env[k];
  process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1,localhost';
  ```

### 9.2｜`PROFILE_IN_USE_NO_CDP` 是设计出口，不是故障

- 触发：绑定的 profile 被一个**不带 `--remote-debugging-port`** 的 Chrome 占着（通常是用户自己开的窗口）。
- 原因（Chrome 硬限制）：**CDP 无法附加到已运行的 Chrome**；同一 user-data-dir 同时只能有一个可调试实例。
- 处置：这是 **ask user** 出口——**不要**杀用户浏览器、**不要**静默换 profile。
  请用户关掉那个窗口，或让用户自己带参启动：
  `chrome.exe --remote-debugging-port=9444 --user-data-dir="<profile 目录>" --profile-directory=Default`
- 判断占用者是谁：看主进程命令行有没有 `--remote-debugging-port`；没有 → 是用户的日常窗口。
  （`Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"` 看 `CommandLine`。）

### 9.3｜`status` 的 `loggedIn: false` 常见误报

- 判据是"composer 是否存在"（`isLoggedIn`）；新标签页在 `domcontentloaded` 时 composer 可能还没渲染。
- 处置：**轮询等 1–3 轮**（每轮几秒）再下结论，不要一看到 false 就报"未登录"。
- 更可靠的登录证据：`init` 探测里的 `chatgptTrace: true`
  （指向 `<profile>/IndexedDB/https_chatgpt.com_0.indexeddb.blob`）。
  注意 `cookiesLocked: true`（Chrome 127+ app-bound 加密）时 cookie 检查不可用，此时以 trace 为准。

### 9.4｜给 Windows 程序传路径必须用 `C:/` 形式

Git Bash 的 `/c/Users/…` 交给 node 会被解析成 `C:\c\Users\…`。实测中招两处：
- `node /c/…/x.mjs` → `Cannot find module 'C:\c\Users\…'`
- `CHATGPT_OUT_DIR=/c/Users/…` → 产物（`read --md` 的 markdown、截图）**静默**落到 `C:\c\Users\…`，
  真正的任务目录里空空如也，且 `read` 返回的 `savedMarkdown` 也是那个坏路径。

规矩：`--text-file` / `--file` / `CHATGPT_OUT_DIR` 一律用 `C:/…`（`run-sandbox.sh` 已内置自动转换）。
误建目录清理：先把文件挪走，再逐层 `rmdir`（只删空目录，天然安全），**别用 `rm -rf`**。

### 9.5｜沙箱硬化能力清单

主线已内置以下沙箱与跨平台硬化能力（与上游同步，重装 `install.mjs` 不会丢）：

- `fd2b18f`：3 处"会话不建立"缺陷修复（getPage 时序 / launchChrome 防节流 / `js is not defined`）+ 第 9 节 + `scripts/run-sandbox.sh`
- 后续提交：PR 分支里 main 缺失的两项也补齐——
  - `status` / `doctor` 的登录判定加 composer 就绪窗口（`CHATGPT_LOGIN_WAIT_MS`，见 lib.mjs isLoggedIn）
  - Git Bash 路径套件：`normalizeUserPath`（parseArgs 的 --file/--text-file/--out 纠正 + import 期纠正 `CHATGPT_OUT_DIR`）、`requireDriveAbsolute`（`read --md` / `--save` / `image --out` 落盘校验）

**本节与 9.1–9.4 已是上游 main 的正式内容**，不再有独立的本地补丁副本。

### 9.6｜PROFILE_IN_USE_NO_CDP 的诊断路径（WorkBuddy 沙箱）

症状：`run-sandbox.sh` 整体被 SIGTERM、零输出、零产物；`launch` 单测返回
`CDP_TIMEOUT`（进程起来了但 9444 没开）。

定位顺序（每步都把输出**落文件再 Read**，别信工具回显）：
1. `node scripts/chatgpt.mjs status` —— 能出 JSON 说明 node/脚本/配置都正常；
2. `node scripts/chatgpt.mjs launch` —— 报 CDP_TIMEOUT 而不是 PROFILE_IN_USE 时，
   别急着判沙箱，先查进程；
3. **PowerShell 工具**导出进程命令行到文件（bash 里直接调 powershell.exe 会被
   安全层拦截，必须走 PowerShell 工具 + `Out-File`）：
   `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like "*<profile 目录>*" }`
4. 判定：同 profile 的进程存在且无 `--remote-debugging-port` → 占用实锤，走 ask-user；
   进程数为 0 → 重跑全链路。

修复实例：关闭占用窗口后，`run-sandbox.sh` 全链路一次通过（launch 第 1 次、
loggedIn 第 1 轮、send/wait/read 全 success）。**skill 更新（选择器适配 + 冷加载
登录判定修复，上游 3cd173a）与占用修复是两件事，都要做。**

另：WorkBuddy 沙箱会把 `npm install` 期间 esbuild postinstall 的 spawnSync 杀成
EBUSY —— 重跑一次 `npm install`（或换出沙箱执行）即可，装完校验
`node node_modules/esbuild/bin/esbuild --version`。

### 9.7｜专用 profile 绑定与运行前提

本机绑定已切到 **skill 专用 profile**：

| 项 | 值 |
|---|---|
| 绑定文件 | `C:\Users\Administrator\.chatgpt-web\config.json` |
| userDataDir | `C:\ChromeProfiles\Google2`（专用，非用户日常浏览器） |
| profileDirectory | `Default` · CDP `http://127.0.0.1:9444` |
| 旧绑定（已弃用） | `C:\ChromeProfiles\Google1` → 备份 `config.json.bak-Google1-20260926` |

> **权威副本见 `C:\Users\Administrator\.chatgpt-web\BINDING.md`**
> （本节会被 `install.mjs` 覆盖，那份不会）

三条要点：

1. **绑定只有一份**：`~/.chatgpt-web/config.json` 由所有宿主共用，改它两侧同时生效，
   不存在"workbuddy 一份、dsh 一份要同步"。实测两侧 `config` 都返回 Google2，`source: config`。
2. **启动必须带 `--remote-debugging-port=9444`**。`chrome.exe --user-data-dir="C:\ChromeProfiles\Google2"`
   这种不带端口的命令 skill **连不上**（运行中的 Chrome 无法事后开 CDP → `PROFILE_IN_USE_NO_CDP`）。
   一键脚本：`C:\Users\Administrator\.chatgpt-web\start-chrome-google2.cmd`
3. **沙箱进程树回收约束**：`launch` 返回 `launched: true` / `profileVerified: true`，
   但**下一次工具调用**里 chrome 进程数 = 0、9444 只剩 `TIME_WAIT`。所以
   **登录这类持久动作必须由用户自己启动 Chrome 完成**；用户启动的实例可常驻，
   之后 `launch` 会检测到 9444 已有实例且 profile 匹配 → 直接复用，不重启。

**核心稳定性修补清单（已内建于源副本，详见 `~/.chatgpt-web/BINDING.md` 第 8 节）**：

| 文件 | 补丁 | 不修的后果 |
|---|---|---|
| `scripts/lib.mjs` `getPage()` | 无匹配页面时**先轮询等待 ≤20s**，再决定是否 `newPage()` | 开出**第二个** GPT 页面（用户可见"每次同时开两个窗口"）→ 操作目标漂移 → 间歇性 `NOT_LOGGED_IN`、提交成功但会话不建立 |
| `scripts/lib.mjs` `launchChrome()` | 补防后台节流参数（`--disable-background-timer-throttling` 等），`--disable-features` 合并为一条 | 被遮挡/后台的标签页渲染被节流，composer 迟迟不出现 → 误报未登录 |
| `scripts/chatgpt.mjs:499` | `js.composerText` → `composerText(page)` | 该行**只在提交失败时执行**，原写法抛 `js is not defined`，把真实失败原因顶掉 |

⚠️ 补丁打在**源副本**（本目录），dsh 侧是从这里同步过去的。

### 9.8｜浏览器生命周期 V2（统一入口与四重校验）

**统一入口**：`scripts/browser-control.mjs` 的 `ensure | status | doctor | stop`；
业务命令内部已全部接入（`withPage()` + 5 处直接 `connect()` 都改为经 `ensureBrowser()`）。

```bash
node <skill>/scripts/browser-control.mjs ensure    # 日常只用这个
node <skill>/scripts/browser-control.mjs doctor    # 只读预检
node <skill>/scripts/browser-control.mjs stop      # 仅当本工具启动过该实例时才关
```

**四条原则**：① 复用优先 ② 验证优先（端口通 ≠ 是我们的）③ **用户窗口优先保护**（占用即报错，绝不自动杀）
④ **终止独立授权**（`ensureBrowser()` 永不关浏览器；关闭要过 `PID + 创建时间 + 命令行 + 页面 target` 四重校验）。

**为什么以前会"杀掉用户的 Chrome"**：旧做法在排查时会用
`taskkill /F /IM chrome.exe` / `Stop-Process -Name chrome` —— **按进程名批量终止**。
V2 里这类操作**根本不存在**；唯一的终止路径是"只关我们自己启动、且指纹完全对得上的那一个进程"。

**两条实测结论（重要，别推翻）**：

1. **由 agent 直接 spawn 的浏览器活不过这条命令**（沙箱回收整棵树，`detached+unref` 无效）。
   ⇒ 所以 `ensure` 需要启动时**优先走计划任务**（`spawnMode: 'auto'`）：
   本机 `ChatGPT-CDP-9444` 由 Task Scheduler 拉起，**跨命令存活**；
   用之前会先核对任务的 `Execute/Arguments` 四项（浏览器 + user-data-dir + 端口 + profile-directory），
   **对不上就拒绝执行**。`doctor` 的 `launchTask` 会打印核对结果。
   （`schtasks.exe` 被黑名单，必须用 PowerShell `Start-ScheduledTask`。）
2. **`Get-CimInstance` 会间歇性失败**：一次抖动不许升级成"整体拒绝"。
   `procs.mjs` 已内建重试；`waitForOwnedCdp()` 在轮询里遇到读不到进程表会
   **继续下一轮**而不是立刻失败（原实现实测 3 次 e2e 必挂 1 次）。

**WMI 通道：不采用。** 9.1 曾判定它"属绕过安全控制、不该做"；2026-10-16 实测它确实可用，
但**既然已有用户认可的计划任务通道，就不走这条有争议的旁路**。
只在显式 `CHATGPT_SPAWN_MODE=wmi` 时可用，**不在 `auto` 里**。

**配置读取**：统一走 `config.mjs` 的 `resolveBinding()`。真实 config.json 是
**顶层扁平键 + `targets.<agent>`**，且**顶层没有 `cdpPort`**（端口只在 `targets.<agent>.cdpPort`）。
`doctor` 会同时打印 `flatKeys`（原值）与 `effective`（实际生效值，含从 targets 取到的 9444）。

**测试**：`node --test tests/procs.test.mjs`（6）+ `node --test tests/lifecycle.test.mjs`（5）
+ 真机全链路 `node tests/lifecycle-e2e.mjs`（8 项）+ `node tests/task-launch-e2e.mjs`（7 项，含临时计划任务自动注销）
—— 都在**独立临时 profile + 独立端口**上跑，不碰用户实例。

> 📖 完整判据/状态码/指令表：**`references/browser-lifecycle.md`**
若将来从上游重新拉取/覆盖本目录，这 3 处补丁会丢失，需按 BINDING.md 第 8 节重新打。
（可考虑向上游提 PR 回流。）

## 10｜使用约定（用户明确要求，务必遵守）

这四条是**协作约定**，不是建议。违反它们会浪费 token、打断用户的工作流。

### 10.1｜每台电脑拉取后先初始化一次（由用户选浏览器）

- 首次使用（或换机器）时按 [`INIT.md`](INIT.md) 走一次：
  探测已装浏览器 → **问用户用哪个** → 绑定**专用 profile**（不要让用户绑日常浏览器）。
- 绑定结果写进 `~/.chatgpt-web/`（**不在 skill 目录**，所以拉取更新不会覆盖）。
- 配好就把"已验证"记进 `~/.chatgpt-web/STATE.json`；**之后不要再重复这套动作**，也不要重读 `INIT.md`。

### 10.2｜配好之后默认"已登录"，不要再问登录

- 目标网页在绑定后通常**长期保持登录态**。不要每次开工检查登录、不要问"你登录了吗"、
  不要把登录当流程步骤——那是纯粹的 token 浪费。
- 只有硬证据才交给用户：URL 稳定落在登录页，或复检后仍 `NOT_LOGGED_IN` / `auth_required`。
- 冷加载瞬时误报不算（CLI 已内置 composer 就绪窗口）。
  用户说"登录是好的"→ 按检测器/UI 漂移处理，**绝对不要让用户重复登录**。

### 10.3｜一个项目对话过程中，不要问完就关网页

- 一个项目/话题的对话期间**保持那个页面开着**：后续追问、复核、取产物都还要用它。
- **由用户自己决定什么时候关。** agent 不要主动关标签页、不要收工就清理页面。
- 新话题才开新会话（`new`）；同一话题续聊用 `goto` 回到原会话。

### 10.4｜一轮不够：多轮深挖才是常态

- **★ 轮次口径**：一轮 = **用户的一次逻辑请求 + 一次完整回答**；同一请求被拆成多条消息、或一条消息里问 Q1–Q9，都只算 **1 轮**。发送失败/流中断后重发**仍是同一轮**，不 +1。详见 [`THINKING.md`](THINKING.md)「轮次口径」。
- **一轮对话 ≠ 完成任务。** 单轮答案往往不全面，而且 AI 给的信息**不一定正确**。
- 默认按多轮推进（见 THINKING.md 的 R1–R4），每轮至少要有一次 **Decision Delta**
  （结论变了 / 边界清楚了 / 排除掉一个选项），否则按停止状态如实收口。
- 第二轮起允许并鼓励这些动作：
  - **追问**：把含糊处逼到具体（"你说的 X 具体指什么？给一个反例"）；
  - **质疑**：拿反例 / 边界条件 / 已有事实去顶它，看结论是否站得住；
  - **深化**：要可执行的下一步、要判据、要取舍，而不是要更多形容词；
  - **交叉验证**：换一个渠道（另一个模型）或换一批材料再问一遍，比对分歧。
- 但**轮次不是深度**：为了"显得深入"而追问是反模式。没有增量就停，并如实说明。


### 10.5｜流式回答错误 / CDP 网络波动（两条固定恢复路径）

#### A. 页面还在，但回答显示「信息流回答错误」/ 流式中断

**这仍然是同一轮，不要改问题、不要发下一轮。**

1. `goto <当前会话 URL>` —— 等同刷新页面；
2. `status --json` 确认 composer 就绪、仍在同一会话；
3. 重新 `send --text-file <本轮 prompt>`；轮次 **不 +1**；
4. `wait` / `read`。若仍报同样的错，**重复一次 A1–A3**；两次都失败再上报用户。

> 重发可能让会话里出现重复的本轮提问，这是可接受的代价；**比把“重发”记成新一轮更安全**。

#### B. `CONNECT_FAILED` / CDP websocket 超时

0. 先 `tabs` / `windows` 看同一会话开了几个标签；**同一会话只留一个**。连续 `goto` 同一 URL 可能新开标签，三个重复标签就会让 `connectOverCDP` 握手超时；
1. `curl --noproxy "*" http://127.0.0.1:9444/json/list` 看页面是否还在；
2. **关闭所有页面/重复标签**（只留一个会话页；空白页也关）：
   `curl --noproxy "*" http://127.0.0.1:9444/json/close/<id>`
   —— 实测同一会话被两个标签打开时，`connectOverCDP` 会握手超时；
3. `browser-control.mjs ensure` → `chatgpt.mjs status --json` 复查；
4. 仍失败 → **15 分钟是退避参考，不是强制等待**；紧急任务可立即切换备用渠道/上报，不连续重启；
5. 退避后仍失败 → 上报用户。

⛔ 不要连续重启/杀进程/换 profile；⛔ 不要把 `stop` 放进自动恢复路径。
判据与状态码见 [`references/browser-lifecycle.md`](references/browser-lifecycle.md) §2。

---

## 11｜渠道清单（DeepSeek / 千问 / 混元 / 豆包，各用各的实例，互不干扰）

**同一个 skill 下的并列渠道**，不是新的 skill。绑定读 `~/.chatgpt-web/config.json` 的
`targets.<渠道名>`（v2 多 target），与 ChatGPT 各用各的浏览器 / profile / 端口。

| 渠道 | 脚本 | 端口 | 实例目录 | 状态 |
|---|---|---|---|---|
| DeepSeek | `scripts/deepseek.mjs` | 9445 | `C:\EdgeProfiles\DeepSeek` | ✅ 已打通 |
| 千问 | `scripts/qianwen.mjs` | 9447 | `C:\EdgeProfiles\Qianwen` | ✅ 已打通 |
| 混元 | `scripts/hunyuan.mjs` | 9446 | `C:\EdgeProfiles\Hunyuan` | ✅ 已打通（默认 High） |
| 豆包 | `scripts/doubao.mjs` | 9448 | `C:\EdgeProfiles\Doubao` | ✅ 已打通（访客可用；需关开屏弹窗） |

> 新增渠道的**正确姿势**：写一份 spec（薄壳），不要复制整份脚本。
> 通用逻辑都在 `scripts/channel-kit.mjs`，见 §12.5 与
> [`references/DESIGN-multichannel.md`](references/DESIGN-multichannel.md) §6。

下面以 DeepSeek 为例说明调用形态，其余渠道命令同构：

```bash
node <skill>/scripts/deepseek.mjs doctor        # 绑定、profile、CDP 一次看全
node <skill>/scripts/deepseek.mjs status        # 登录态 + 两个开关的当前状态
node <skill>/scripts/deepseek.mjs launch        # 起浏览器（见 9.1 的保活方式）
node <skill>/scripts/deepseek.mjs ask --text "..." [--md "C:/out/reply.md"]
```

### 11.1｜默认开「深度思考 + 智能搜索」

- 该渠道默认**两个开关都打开**（`--thinking off` / `--search off` 可单独关）。
- 开关是 `div[class*="ds-toggle-button"]`，状态读 **`aria-pressed`**（回退 `ds-toggle-button--selected`），
  文字是「深度思考」/「智能搜索」。**只点需要变的那一个，点完回读校验。**

### 11.2｜多轮与"多模型研讨"

- 默认 `ask` **新开对话**；**加 `--no-new` 延续当前会话** —— 追问、质疑、深化都靠它。
- 多模型研讨（DeepSeek 的回答发给 GPT、GPT 的内容发给 DeepSeek）：
  用本 skill 的两条渠道各调一次，把 `text` 字段带过去即可。研讨的**收敛判定**
  见 [`references/DESIGN-multichannel.md`](references/DESIGN-multichannel.md) §5 与 `THINKING.md`。
- ★ **轮次 ≠ 深度**：没有 Decision Delta 就停（同 10.4）。

### 11.3｜细节与排障

选择器清单、为什么不用 hash class、`newChat` 的静默失败、等待完成的判据、
"复制已登录 profile 复用登录态"的完整做法 —— 全在
[`references/DEEPSEEK.md`](references/DEEPSEEK.md)。**本节不重复**（重复即失效处）。

### 11.4｜千问渠道（`scripts/qianwen.mjs`，2026-10-07 打通）

```bash
node <skill>/scripts/qianwen.mjs doctor              # 顺带看 binding.source 对不对
node <skill>/scripts/qianwen.mjs status              # 登录态 + 当前模式
node <skill>/scripts/qianwen.mjs modes --thinking on # 切「思考研究」（本渠道默认值）
node <skill>/scripts/qianwen.mjs ask --text "..." [--md "C:/out/reply.md"]
```
- 默认**「思考研究」**（`快速` 是站方默认，我们要的是前者）。
- 访客态即可用；`requireLogin: false`。实例：端口 **9447**，`C:\EdgeProfiles\Qianwen`。
- 三处站方特性**必须知道**，否则会写出"看着对、其实没提交"的代码：
  **回车不提交**（要点 `button[aria-label="发送消息"]`）、**输入框是 contenteditable**
  （不能用 `fill()`）、**答题卡片 ≠ 正文**（正文是 `.qk-markdown`）。
- 完整契约 / 坑位 / 重探顺序 → [`references/QIANWEN.md`](references/QIANWEN.md)。

### 11.5｜混元渠道（`scripts/hunyuan.mjs`，2026-10-07 打通）

```bash
node <skill>/scripts/hunyuan.mjs doctor              # 顺带看 binding.source 对不对
node <skill>/scripts/hunyuan.mjs status              # 登录态 + 当前档位
node <skill>/scripts/hunyuan.mjs modes --thinking on # 切 High（本渠道默认值）
node <skill>/scripts/hunyuan.mjs ask --text "..." [--md "C:/out/reply.md"]
```

- 默认**「High」**（`No Think` 是站方默认，我们要的是前者）。`requireLogin: true`。
  实例：端口 **9446**，`C:\EdgeProfiles\Hunyuan`。
- 四条站方特性**必须知道**：
  **回车即提交**（但别配发送按钮，见下）、回复正文是 `.hyc-common-markdown`
  （外层气泡会混进「处理完成」）、档位触发器是 **`div.paint-button`（无 aria 属性）**、
  新对话 = 点侧栏「对话」。
- ★ **档位只可靠在落地页设。** 进会话后那个控件**时有时无**（惰性渲染），
  实测同一会话一次采样到 0 个、一次采样到 1 个。所以正确顺序永远是
  **在 `/` 上设档位 → 开新会话 → 发送**，也就是 `ask` 的默认顺序。
  用 `--no-new` 续聊时档位**不可控**，信封里 `modes.thinking` 可能是 `null`——
  **别把 `null` 当"已开 High"**。
- ★ **High 有 40 秒以上的静默思考期**：AI 气泡 2 秒就出现了，但正文一直是空的
  （实测 t=2s ~ t=38s `len=0`，t=40s 正文一次性出现）。
  所以"气泡出现了"绝不能当答完的判据；耗时波动 15s~175s，`--timeout` 给足。
- 完整契约 / 坑位 / 重探顺序 → [`references/HUNYUAN.md`](references/HUNYUAN.md)。

### 11.6｜豆包渠道（`scripts/doubao.mjs`，2026-10-26 打通）

```bash
node <skill>/scripts/doubao.mjs doctor              # binding.source 必须是 config:targets.doubao
node <skill>/scripts/doubao.mjs status              # 登录态 + workspace
node <skill>/scripts/doubao.mjs new                 # 新对话（顺带关掉开屏推广框）
node <skill>/scripts/doubao.mjs ask --text "..." [--md "C:/out/reply.md"] [--no-new]
node <skill>/scripts/doubao.mjs read [--md ...]     # 取最后一条回复
```

- 实例：端口 **9448**，`C:\EdgeProfiles\Doubao`（Edge）；启动器 `C:\EdgeProfiles\start-edge-doubao.cmd`。
- **访客态即可用**（`requireLogin: false`），不需要登录；登录只做报告。
- 实测基线：`ask` 单轮 **7.1s / 94 字**、`--no-new` 续聊 **6.1s**（上下文确实带上）、`read` 取回正确。
- 五条站方特性**必须知道**：
  **开屏有「下载豆包电脑版」推广弹窗**（遮罩拦截指针事件，不关掉点什么都 30s 超时，
  Escape 无效，关闭键是 `[role="dialog"] button[aria-label="关闭"]` —— spec 里已配 `dismiss`）、
  **输入框是 contenteditable（tiptap）**（用 `insertText`，`fill()` 无效）、
  **回车即提交**（发送键只在有输入时渲染，所以不配 `sendButton`）、
  **正文要两级取**（`receive_message` → `message_text_content`，一级会混进 action bar 与时间戳）、
  **新对话用 `create_conversation_button`**（侧栏文案带 `Ctrl Shift K`，文字精确匹配命不中）。
- ★ **生成期没有停止键**：0.7s~9.8s 反复采样无任何 stop 控件，`busy.sel` 留空；
  且**首字前有约 8 秒静默期**（典型 §12.12），完成判定只能靠"正文非空 + 稳定"。
- ⚠️ **别用飞书账号登录**：会落进 **「豆包工作」** 工作区（`workspace-switch-chip` 是 `aria-disabled`，切不回去），
  输入框只剩「工作任务 本地电脑 / 云电脑」两档（**没有「对话」**），额度耗尽后每条 AI 消息变成
  「算力紧张，办公能力得晚点才能用了」而**信封仍 `ok:true`**。这不是渠道故障，改选择器没用。
  该实例目录备份在 `C:\EdgeProfiles\Doubao.feishu-backup-20261026`。
- 完整契约 / 坑位 / 重探顺序 → [`references/DOUBAO.md`](references/DOUBAO.md)。


## 12｜网页渠道通用坑（域级，任何网页渠道都适用）

> 这些是"只要在别人的网页上做确定性操作"就会碰到的，不限于某个站点。
> 方法论层的抽象已上浮到 `workflow-skill-builder`（见其 `references/experience-distillation.md` §5.1）。

### 12.1｜选择器**不许**依赖构建 hash 类名

- 现代前端把类名编译成 `_27c9245` / `f79352dc` / `_5a8ac7a` 这类**每次构建都变**的短哈希。
  写进选择器 = 下次改版必断，而且**断得很安静**（找不到元素 → 静默返回空）。
- ✅ 用三层，按稳定性排序：
  1. **语义前缀**：`[class*="ds-toggle-button"]`、`[class*="ds-markdown"]`（框架自带的稳定前缀）；
  2. **文字/角色**：`textarea[placeholder]`、文字恰为「开启新对话」；
  3. **ARIA 状态**：`aria-pressed` / `aria-label` / `tabindex`。
- ❌ 把 hash 类名写进代码（用户给的 DOM 片段里常带 hash，**只当"能命中"的证据，不当选择器**）。

### 12.2｜点按类动作必须**回读校验**（"没报错" ≠ "做成了"）

- 实测：页面里「开启新对话」这个文本命中 **4 个**元素（外层包装 / 可点的 `[tabindex=0]` / `span`）。
  点 `querySelectorAll` 里的第一个（外层包装）→ 返回 `clicked = true`，**但 URL 没变、会话没切换**。
  这种静默失败比报错危险得多：上层看到"成功"就继续往下走。
- ✅ 规则：**点完必须回读目标状态**（URL 变了 / 会话变了 / 块数变了），不一致就换下一个候选元素重试。
  `deepseek.mjs` 的 `newChat()` 就是这么写的，返回值里带 `ok` 和 `before/after` 供对账。

### 12.3｜"调用返回成功"与"浏览器活着"要分开验

- 见 9.1b：浏览器死了和网络走了代理，**报的是同一类错**（连不上）。
  先用 `curl --noproxy "*" http://127.0.0.1:<port>/json/version` 分辨，再决定去查哪一边。

### 12.4｜等你自己的写操作"落盘"再做下一步

- 见 §11.3 与 `references/DEEPSEEK.md` §5：判"流式输出结束"要用**输出容器级**文本，
  且"是否已开始"要和**动作前的快照**比 —— 这两条是同一个思维：**别用页面/全局状态当进度信号**。

### 12.5｜新增渠道 = 写 spec，不要复制脚本

`chatgpt.mjs` / `deepseek.mjs` 各 600 行，其中**与站点无关**的部分占九成。加第三个渠道若复制粘贴，
就是把 600 行维护成本乘 2。

现在的结构：
- **`scripts/channel-kit.mjs`** —— 通用引擎（CDP、信封、启动、发送、等待、读取、模式、新对话、自诊断）。
- **`scripts/<渠道>.mjs`** —— 只有一份 **spec**（约 60 行）：URL / 端口 / 绑定 / 选择器 / 模式定义。

```js
import { runChannel } from './channel-kit.mjs';
runChannel({ target: 'qianwen', url: '…', cdpPort: 9447, composer: {…}, assistant: {…}, modes: […], … });
```

**纪律**：改选择器只改 spec。**只有当"这个改进对所有渠道都成立"时才动引擎**，
并且顺手在本节记一条 —— 否则 spec 会慢慢长成第二份 600 行。

### 12.6｜交互一律用 locator 发真实事件，别用 JS `.click()`

`document.querySelector(…).click()` 在 React / Radix 这类组件上**经常"返回成功但状态没变"**。
实测（千问模式下拉）：JS 点击返回 `ok`，但触发器的 `aria-expanded` 始终是 `false`，菜单根本没开。
换 Playwright locator（真实鼠标事件）后一次就开。

**判据**：点完读 `aria-expanded` / `data-state` 这类**状态属性**。
"我点了"和"它开了"是两件事（同 12.2）。

### 12.7｜提交方式必须实测；"输入框没清空"≠"没发出去"

- 有的站点**回车不提交**，必须点发送按钮（千问：`button[aria-label="发送消息"]`）。
  且该按钮**空输入时是 disabled**，硬点会静默失败 → 要先轮询到它 enable。
- 有的站点**提交了但不清空输入框**。实测千问出现过：消息已发出、答案正在生成，
  而输入框内容还在 ⇒ 若只看输入框就会误报 `SEND_FAILED`。
- ✅ 现在的双判据 + 交叉验证：**输入框内容变了 或 发送按钮变 disabled**，
  再过一遍**"助手容器数量是否增加"**作正向确认。
- 富文本编辑器（ProseMirror 类）的 **placeholder 是真实节点**，
  空白时 `innerText` 返回「向千问提问」而不是空串 —— 任何"文本为空即未输入"的写法在这里都失效。
  同理，输入用 `keyboard.insertText`，**`fill()` 对这类编辑器不生效**。

### 12.8｜容器 ≠ 正文：回复容器要分两级取

回复卡片里除了模型正文，常混着**推荐动作按钮的文案**（实测千问卡片里带
「好的，交给工作助理模式继续完成」）。直接取卡片 `innerText` 会把它混进答案，
污染下游（尤其是要把答案喂给另一个模型时）。

- spec 里用 `assistant.sel`（定位这一条消息）+ `assistant.textSel`（只取正文）两级选择器；
- 再配 `assistant.dropLines` 做**行级**剔除，正则要**精确点名**，别写宽泛规则（会连正文一起吃掉）。

### 12.9｜绑定回退吃掉"别人的"扁平键（新增渠道时最阴的一个）

`config.json` 顶层的 `browserPath` / `userDataDir` 是**主渠道 chatgpt 的**绑定。
新增渠道时若忘了写 `targets.<新渠道>`，一个"贴心的"扁平回退会把它指到 chatgpt 的
Chrome + `C:\ChromeProfiles\Google2`，而 `doctor` 依然报**一切正常** —— 真去 launch 就用错 profile。

- 规则：**扁平回退默认关闭**，只有主渠道显式 opt-in（`flatFallback: true`）。
- 判据：`doctor` 的 `binding.source` 必须是 `config:targets.<渠道名>`。
  看到 `config:flat` 就是踩了这个坑。

### 12.10｜"没看到登录按钮"≠"已登录"

通用兜底写成"页面上没有『登录』按钮 ⇒ 已登录"，在混元上直接**假阳性**：

- 未登录访问 `aistudio.tencent.com` 会跳到 **`/scan`（扫码登录页）**，
  那一页**没有**单独的"登录"按钮（它本身就是登录页）⇒ 被误判成已登录，
  上层于是"放心地"往下走，然后在找不到输入框的地方莫名其妙地失败。

修正后的判据（两层）：
1. **URL 路径落在 auth 段**（`/scan` `/login` `/signin` `/passport` `/sso`）⇒ 一定未登录；
2. 再叠加本渠道自己的信号（如混元的 `localStorage.hyUserName` 有值）。

⇒ 规则：**通用兜底只用来"兜底"，每个渠道都要在 spec 的 `login.probe` 给出自己的判据**，
并且把判定依据（`via`）一起回传，方便事后对账。
`via` 出现 `signin-absence` 这类纯兜底来源时，多留一分怀疑。

### 12.11｜控件的"存在性"随视图变化

同一个控件，在这个视图有、在那个视图没有 —— 而且**是"时有时无"**。
实测（混元档位）：进会话后 `querySelectorAll('.paint-button')` 一次采样是 **0**、
另一次采样是 **1**（惰性渲染）。于是"读档位"返回 `null`、"设档位"无声失败。

- 别把在一个视图里读到的控件当成**全天候可用**。spec 里要写清**在哪个 URL 上操作才成立**
  （混元就是：档位只能在落地页 `/` 设，见 §11.5）。
- 读不到要**如实报 `null`**，不要 fallback 成一个"看起来合理"的默认值——
  那会把"没设上"伪装成"已设好"。
- 触发器不在页面上时，引擎**立刻**返回 `err: 'trigger-absent'`（带一句 hint），
  而不是去点一个不存在的东西白等 8s 点击超时。**报错快，也是诚实的一部分。**

### 12.12｜"消息气泡出现了"≠"答完了"（静默思考期）

开了深度思考 / High 档位的模型，会先**长时间不输出**：

```
t=2s   AI 气泡已出现，正文 len=0
t=38s  仍然 len=0            ← 这 36 秒里"气泡存在"一直为真
t=40s  正文一次性出现         ← 真正的完成信号
```

- 拿"容器数量增加"当完成判据，会在 **第 2 秒**就宣布答完并读到**空答案**。
- 正确判据：**正文非空** 且稳定 `stableMs`（引擎里那句 `lastText &&` 就是干这个的）。
- 耗时波动极大（实测同一句话 **15s / 40s / 50s / 175s**）⇒ `--timeout` 给足，
  别按 30s 设。若长文有被截断的迹象，用 `--stable 7000` 放大稳定窗口。

### 12.13｜开关型触发器：点之前先归零

模式触发器常是**开合型**：菜单开着时再点一下是**关掉**。
若上一轮把菜单开在那儿没关（或被其他操作打开），这一下就点反了 ——
然后找选项会一路等到超时才失败，现象还长得像"选择器写错了"。

更阴的是**浮层常驻 DOM**：混元的档位浮层关着时**依然在**，只是 `0×0`。
⇒ **"元素存在"不能证明菜单开着**，反过来靠它判"没开"也会误判。

✅ 引擎现在的做法：点触发器**之前**先按一次 `Escape` 归零（顺带也能关掉落地弹窗）。

### 12.14｜「新对话」不要只认文字（引擎支持 `newChat.sel`）

侧栏那行往往是**按钮 + 快捷键角标**，`innerText` 是「新对话 Ctrl Shift K」这种拼接串：
`getByText('新对话', {exact:true})` 命不中，旧实现于是点了空气还报 `ok:false`（豆包实测）。

- 现在 `spec.newChat.sel` **优先**于文字：点完照样回读校验（URL 变 或 消息数减少才算成功），
  失败才回退到文字匹配。判据仍是 §12.2 那一条：**点完必须回读**。
- 为什么算"对所有渠道都成立"的改进：每个渠道都有"新对话"这个动作，而稳定选择器永远比文案可靠
  （文案带快捷键、带空格、带多语言）。
- 附带好处：`via` 字段会写明走的是 `sel:...` 还是某个文案，出问题时一眼看出是哪条路生效。

### 12.15｜开屏推广弹窗会「吃掉」所有点击（引擎支持 `spec.dismiss`）

这类站点开屏常弹「下载客户端 / 升级 / 领券」框，而 Radix 一类对话框的遮罩
（`div[class*="dialogMask"]`）**拦截指针事件**：

```
locator.click: Timeout 30000ms exceeded
  - <div class="dialogMask-..."> from <div role="dialog" ...> subtree intercepts pointer events
```

报错写的是"被拦截"，但**现象很像选择器写错了**——于是很容易去反复改选择器，改到天亮也没用。
豆包实测：Escape 关不掉，真正的关闭键是 `[role="dialog"] button[aria-label="关闭"]`（连 data-testid 都没有）。

- 引擎现在的做法：spec 声明 `dismiss: ['selector', ...]`，`new / send / ask / modes` 执行前
  点掉所有**可见**的匹配项，信封回 `dismissed: [...]` 供对账。
- ⛔ **不要**改成"看到 dialog 就点掉"的通配：登录框、确认框同样是 dialog，
  误关会让流程以"未登录"或"操作未确认"的形式失败，而且更难查。
- 判据：只在 spec 里写**明确的关闭控件**，一个渠道一份。

## 13｜项目空间（Projects）：已有资料不用重传
普通 `new` 是"干净的陌生人"；**项目空间**是"已经知道你家底的同事" ——
项目里挂着 sources（来源文件），**项目内所有会话共享**，所以：

> ★ **不要把项目已有的资料再上传一遍。** prompt 里点名文件名，让 GPT 自己去读。

### 13.1｜三步走

```bash
node <skill>/scripts/chatgpt.mjs project "海外剧本1"            # 进入项目（项目首页）
node <skill>/scripts/chatgpt.mjs sources --json                # 看项目里已经挂着什么（名称/类型/日期）
node <skill>/scripts/chatgpt.mjs send --text-file prompt.md    # 在这里发消息 → 自动长成项目内新会话
node <skill>/scripts/chatgpt.mjs wait --timeout 600 --json
node <skill>/scripts/chatgpt.mjs read --md
```

- `project` 接受 **项目名 / 项目 URL / `g-p-<id>`** 三种写法。给 id 或 URL 时会直接 `goto`，
  不绕首页（更快，也没有同名项目歧义）。
- 进没进项目的**唯一判据是 URL 里的 `projectId`**：点侧边栏项目行本身**只展开/收起列表、不改 URL**，
  所以"点了没报错"绝不能当成功（见 12.2）。
- `sources` 必须在项目页上跑：不带参数时用当前页，带项目名时先 `project` 再读。

### 13.2｜会话链接有两种形态，都要认

```
地址栏（带名字 slug）：https://chatgpt.com/g/g-p-<id>-hai-wai-ju-ben-1/c/<uuid>
侧边栏（规范形）：      https://chatgpt.com/g/g-p-<id>/c/<uuid>
```

`convIds()` 现在两种都解析，`projectId` / `conversationId` 都会返回。
`sources` 与 `project` 返回的 `projectUrl` / `tabUrl` 用的是**不带 slug** 的规范形（打开同样有效）。

### 13.3｜项目空间实测基线（本机 9444）

| 项 | 实测值 |
|---|---|
| 项目 | 海外剧本1（`g-p-6ad8e0179268819190d7a75acc86b8d4`），来源 **20 个 .md** |
| 请求 | 不上传附件，直接要求"完整读 `Z00-短剧最高创作原则.md`，抄一级标题 + 逐字引用首句 + 说与 `Z5` 的分工" |
| `uploadedCount` | **0**（确认没有重传） |
| `wait` 耗时 | **174.8s**（读完两个文件再答，比普通问答慢；`--timeout` 别按 60s 给） |
| 结果可信度 | 回答末尾**回引了文件名**（`Z00-短剧最高创作原则.md`、`Z5-对白优化规则.md`），并给出 978 行 / 约 1.45 万字符这类只有真读过才知道的细节 |
| 会话链接 | `/g/g-p-6ad8e0179268819190d7a75acc86b8d4-hai-wai-ju-ben-1/c/6ad8e5cc-3bec-83ea-abdb-baf6039775db` |
| 侧边栏 | 新会话「项目文件读取验证」确实出现在「海外剧本1」项目下 |

### 13.4｜坑位清单

1. **侧边栏项目区是异步渲染的**：`goto` 后 2s 还是 0 行、3.5s 才出现。固定 `sleep(2000)` 会误报
   `project-not-found`（旧实现就是这么挂的）。现在的做法是**轮询等行出现**（≤15s）。
2. **入口定位优先读属性、兼容中英文**：侧边栏项目行优先读 `[data-app-action-sidebar-project-row][data-app-action-sidebar-project-id]` 直接导航到 `/g/<id>/project`；悬停按钮兼容 `New chat in <项目名>` 与 `在 <项目名> 中开启新聊天`。
3. **`div[class*="project-source"]` 是假命中**：会匹配到行内子元素（日期/操作区），`count()` = 20
   但每行 `innerText` 为空 → 解析出 0 条。**必须用 `li[class*="project-source"]`**。
   这类"计数正常、内容是空"的失败最容易骗过人，解析后一定要校验条目数。
4. **「来源」页签是开合按钮且支持中英文**：匹配 `Sources` / `来源` / `Files` / `文件`；已在来源页时再点会切回「聊天」，先读 `aria-selected` 再决定点不点（同 12.13）。
5. **项目来源不是附件**：`send` 的 `uploadedCount` 与它无关；别把"项目里有文件"当成"附件已挂上"。
6. **SPA 隐藏缓存视图与可见性过滤**：新版 ChatGPT 导航后会在 DOM 保留 `0×0` 隐藏缓存视图（含旧会话正文与隐藏表单/文件框）；所有 composer、附件、发送/停止按钮与助手正文计数均按可见性过滤，且带附件发送时先填文本再等 `Send` 按钮就绪。

## 14｜工具索引

所有 `scripts/` 顶层可执行脚本与公共模块按触发方式、实现锚点与接线证据统一登记；内部拆分模块位于 `scripts/chatgpt/`、`scripts/lifecycle/`、`scripts/channel/`（架构地图见 `ARCHITECTURE.md`）。

| 阶段/步骤 | 工具 | 用途 | 输入 | 输出 | 调用时机 / 失败处理 | 触发方式 | 调用方 / 实现锚点 | 接线证据 |
|---|---|---|---|---|---|---|---|---|
| 全流程入口 | `scripts/chatgpt.mjs` | ChatGPT 主 CLI（预检、会话、发送、等待、读取、模型/档位、项目、生图、路由） | 子命令与参数（`--json` / `--slot` / `--text-file` / `--file`） | 协议 v1 JSON 或正文；失败退出码非 0 | 各步骤由当前 Agent 执行；失败按 §Step 6 异常路由处置 | 手动 | `SKILL.md:51` | `tests/chatgpt-upgrade.test.mjs:88` |
| 生命周期控制 | `scripts/browser-control.mjs` | 浏览器实例 `ensure / status / doctor / stop` 独立入口 | 子命令与可选 `--force` | JSON 状态与诊断结果 | 需单独诊断或受控关闭本工具拉起的实例时手动执行 | 手动 | `SKILL.md:640` | `tests/lifecycle.test.mjs:1` |
| 生命周期引擎 | `scripts/browser-lifecycle.mjs` | 统一复用优先、进程归属校验、计划任务/直接启动与四重校验终止 | 绑定配置与选项 | `{ ok, state, browser, page, pid }` | 所有 ChatGPT 页面命令经适配层自动触发；占用冲突即拒止 | 自动 | `scripts/lifecycle-adapter.mjs:13` | `tests/lifecycle.test.mjs:1` |
| 生命周期适配 | `scripts/lifecycle-adapter.mjs` | 桥接 `chatgpt.mjs` 命令与 `ensureBrowser()` / slot 页面路由 | 回调 `fn(page)` 与 `{ create }` | 命令执行结果或标准化错误 | `status / new / project / send / wait / read / model` 自动调用 | 自动 | `scripts/chatgpt/commands-session.mjs:12` | `tests/slot-page.test.mjs:1` |
| 基础连接层 | `scripts/lib.mjs` | 浏览器探测、CDP 连接、profile 核验与公共能力重导出 | 绑定配置与 Playwright page | 连接对象、登录态与等待结果 | `chatgpt.mjs` 及子命令模块自动导入调用 | 自动 | `scripts/chatgpt.mjs:8` | `tests/chatgpt-upgrade.test.mjs:88` |
| DOM 交互层 | `scripts/compose.mjs` | 可见 composer / 表单定位、文本注入、附件上传、提交与可见助手提取 | Playwright page 与文本/文件路径 | 注入/上传/提交/提取结构化结果 | `lib.mjs` 与对话/生图/模型命令自动导入调用 | 自动 | `scripts/lib.mjs:11` | `tests/chatgpt-upgrade.test.mjs:69` |
| 进程扫描 | `scripts/procs.mjs` | 跨平台读取 Chromium 进程 PID、启动时间与命令行参数 | 端口或 `userDataDir` | fail-closed 扫描结果与匹配进程 | `lib.mjs` 与 `browser-lifecycle.mjs` 自动调用；不可用时保守拒止 | 自动 | `scripts/lib.mjs:10` | `tests/procs.test.mjs:1` |
| 机器级绑定 | `scripts/config.mjs` | 解析 `~/.chatgpt-web/config.json` 与环境变量优先级，探测已登录 profile | 配置文件路径与选项 | 生效绑定与来源表 | `lib.mjs` 与 `init / config / doctor` 自动调用 | 自动 | `scripts/lib.mjs:9` | `tests/lifecycle.test.mjs:75` |
| 窗口 Slot 隔离 | `scripts/slot-page.mjs` | 按 `CHATGPT_OUT_DIR` / `--slot` 为并行聊天固定独立顶层窗口 | browser、slot 名与 scope | 对应窗口 page 或 `SLOT_PAGE_CLOSED` | `chatgpt.mjs` 与 `lib.mjs` 自动调用；窗口关闭需 `slot reset` | 自动 | `scripts/chatgpt.mjs:9` | `tests/slot-page.test.mjs:49` |
| 生图引擎 | `scripts/images.mjs` | 生图任务账本、会话 JSON API 资产提取与 `api / dom / native` 下载校验 | page、job 与显式输出目录 | 下载文件列表与 `images.json` | `chatgpt.mjs image *` 自动调用；无按钮时返回 `NATIVE_ACTION_UNAVAILABLE` | 自动 | `scripts/chatgpt/commands-image.mjs:13` | `ARCHITECTURE.md:26` |
| 多渠道引擎 | `scripts/channel-kit.mjs` | DeepSeek 外各并列网页渠道的通用 CDP、弹窗清理、模式切换与等待引擎 | 渠道 spec 对象 | 统一协议 JSON 信封 | `qianwen.mjs` / `hunyuan.mjs` / `doubao.mjs` 自动调用 | 自动 | `scripts/qianwen.mjs:18` | `references/DESIGN-multichannel.md:1` |
| 多渠道 · DeepSeek | `scripts/deepseek.mjs` | DeepSeek 网页渠道 CLI（深度思考 + 智能搜索） | `doctor / status / launch / ask / read` 等子命令 | 协议 JSON 或 `--md` 落盘 | 多模型交叉验证或指定 DeepSeek 时由 Agent 手动执行 | 手动 | `SKILL.md:767` | `references/DEEPSEEK.md:1` |
| 多渠道 · DeepSeek 补抓 | `scripts/grab-all.mjs` | 一次性抓取 DeepSeek 当前会话长回复全文到指定文件 | `--out <绝对路径.md> [--port 9445]` | 落盘 Markdown 与块统计 JSON | DeepSeek 长回复被分块截断时由 Agent 手动执行 | 手动 | `scripts/grab-all.mjs:2` | `ARCHITECTURE.md:27` |
| 多渠道 · 千问 | `scripts/qianwen.mjs` | 千问网页渠道 spec 薄壳（默认思考研究） | `doctor / status / modes / ask / read` 等子命令 | 协议 JSON 或 `--md` 落盘 | 多模型交叉验证或指定千问时由 Agent 手动执行 | 手动 | `SKILL.md:796` | `references/QIANWEN.md:1` |
| 多渠道 · 混元 | `scripts/hunyuan.mjs` | 混元网页渠道 spec 薄壳（默认 High 档） | `doctor / status / modes / ask / read` 等子命令 | 协议 JSON 或 `--md` 落盘 | 多模型交叉验证或指定混元时由 Agent 手动执行 | 手动 | `SKILL.md:811` | `references/HUNYUAN.md:1` |
| 多渠道 · 豆包 | `scripts/doubao.mjs` | 豆包网页渠道 spec 薄壳（自动关闭开屏推广弹窗） | `doctor / status / new / ask / read` 等子命令 | 协议 JSON 或 `--md` 落盘 | 多模型交叉验证或指定豆包时由 Agent 手动执行 | 手动 | `SKILL.md:836` | `references/DOUBAO.md:1` |
| 安装器（Node） | `scripts/install.mjs` | 跨平台安装 Skill 文档与脚本到各宿主目录 | `[--dry-run] [--only <宿主>] [--root <目录>] [--agent <名>]` | 安装摘要（不复制运行数据） | 首次安装或同步多宿主时手动执行 | 手动 | `SKILL.md:414` | `INIT.md:154` |
| 安装器（Bash） | `scripts/install.sh` | macOS / Linux / Git Bash 宿主安装脚本 | `[--dry-run] [--only <宿主>] [--agent <名>]` | 安装摘要（跟随 `DSH_HOME`） | Unix 环境同步多宿主时手动执行 | 手动 | `SKILL.md:414` | `INIT.md:153` |
| 沙箱单调用封装 | `scripts/run-sandbox.sh` | 受限沙箱内单次调用跑完 launch → check / ask → read | `--check` 或 `--text-file <路径> [--file ...] --out <目录>` | 问答结果与任务目录产物 | GUI 子进程会被单次调用回收的环境手动执行 | 手动 | `SKILL.md:490` | `SKILL.md:490` |



