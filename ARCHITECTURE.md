# ARCHITECTURE — chatgpt-web

> 后续 AI 的排障与改造地图。只在排障、改造或交接时按需读取，不放进 `SKILL.md` 的 Load First。

## 1. 文件地图

| 路径 | 层 | 是什么 | 权威性 | AI 读取策略 |
|---|---|---|---|---|
| `SKILL.md` | H | 触发、自适应原则、主流程、Gate、工具索引、通用避坑 | 流程与规则唯一权威 | 每次必读 |
| `README.md` | W | 定位、上手、安装、版本与兼容 | 说明性 | 安装/查询时读 |
| `ARCHITECTURE.md` | W | 本文件：文件地图、排障定位、改动影响面、治理声明 | 结构说明 | 排障/改造时读 |
| `INIT.md` | W | 机器级绑定与初始化一次性说明 | 初始化权威 | 首次/异常时读 |
| `THINKING.md` | W | 多轮研讨思维协议、Decision Delta 与方法论 Router | 研讨协议权威 | 多轮研讨时读 |
| `COORDINATION.md` | W | 上层路由 Gate、会话轮换、预算与协议信封契约 | 协作契约权威 | 决策类调用时读 |
| `references/chatgpt-dom.md` | W | ChatGPT 网页 DOM 选择器、可见性规则与完成判定协议 | ChatGPT 选择器唯一权威 | 选择器漂移时读 |
| `references/browser-lifecycle.md` | W | 浏览器生命周期状态码、四重终止校验与恢复指令表 | 生命周期权威 | 启动/占用异常时读 |
| `references/multi-window.md` | W | 多窗口 slot 身份隔离、并行边界与重复会话排查 | 多窗口权威 | 并行/串线时读 |
| `references/DESIGN-multichannel.md` | W | 多渠道薄壳架构与圆桌研讨标准 | 多渠道架构权威 | 新增渠道时读 |
| `references/DEEPSEEK.md` / `QIANWEN.md` / `HUNYUAN.md` / `DOUBAO.md` | W | 各并列网页渠道的选择器与站方坑位清单 | 对应渠道权威 | 调用/修对应渠道时读 |
| `scripts/chatgpt.mjs` | W | ChatGPT 主 CLI 入口（参数解析、信封、互斥锁、命令分发） | 主入口权威 | 按步骤调用 |
| `scripts/chatgpt/*.mjs` | W | ChatGPT 命令子模块（会话、对话、模型/档位、项目、生图、路由、初始化、探针、锁） | 实现模块 | 改造对应命令时读 |
| `scripts/compose.mjs` | W | ChatGPT 页面可见元素选择器、输入注入、附件上传与提取 | DOM 实现唯一权威 | 页面改版时读 |
| `scripts/lib.mjs` | W | 浏览器连接、profile 校验、页面定位与公共导出 | 基础层权威 | 排障时读 |
| `scripts/browser-control.mjs` / `scripts/browser-lifecycle.mjs` / `scripts/lifecycle/*.mjs` | W | 统一浏览器生命周期入口、跨平台进程扫描、启动器与四重校验终止 | 生命周期实现权威 | 启动/进程故障时读 |
| `scripts/channel-kit.mjs` / `scripts/channel/*.mjs` | W | 多渠道通用运行与交互引擎 | 多渠道引擎权威 | 新增/修渠道时读 |
| `scripts/deepseek.mjs` / `qianwen.mjs` / `hunyuan.mjs` / `doubao.mjs` | W | 各并列渠道 CLI（spec 薄壳或独立脚本） | 渠道入口权威 | 调用对应渠道 |
| `scripts/config.mjs` / `slot-page.mjs` / `images.mjs` / `procs.mjs` / `lifecycle-adapter.mjs` | W | 机器级配置、窗口 slot、生图下载、进程扫描与生命周期适配 | 专项能力权威 | 排障对应能力时读 |
| `scripts/install.mjs` / `install.sh` / `run-sandbox.sh` / `grab-all.mjs` | W | 跨平台安装器、受限沙箱封装与 DeepSeek 全文抓取辅助 | 运维工具 | 安装/排障时读 |
| `tests/` | C | 单元测试、回归测试与端到端冒烟（`npm test`、`tests/e2e-smoke.mjs`） | 回归证明 | 开发/验证时跑，日常不读 |

## 2. 现象 → 查哪里

| 现象 | 先看 | 常见根因 |
|---|---|---|
| `send` 写不进内容、附件不出现或 `read` 读到旧会话 | `scripts/compose.mjs` + `references/chatgpt-dom.md` | SPA 保留了 `0×0` 隐藏缓存视图，选择器未按可见性筛选 |
| `wait` 卡到超时或报 `no_response_started` | `scripts/chatgpt/wait-completion.mjs` + `scripts/compose.mjs` | `cmdSend` 基线计数与 `PROBE` 助手正文选择器不一致，或 `Stop` 隐藏残留未过滤 |
| `wait` 误报 `auth_required` | `scripts/chatgpt/wait-completion.mjs` | `authWall` 误判正文出现登录字样且未检查可见 composer |
| `model` 报 `model-trigger-not-found` 或切错模型/档位 | `scripts/chatgpt/commands-model.mjs` + `scripts/compose.mjs` | 模型与推理档位已合并进 composer 内 `[data-composer-model-picker]`，或模糊匹配命中前缀 |
| `project` / `sources` 找不到项目或来源为 0 | `scripts/chatgpt/commands-project.mjs` | 未优先读 `data-app-action-sidebar-project-id`，或中英文 UI 页签/日期格式不匹配 |
| `PROFILE_IN_USE_*` / `CDP_PROFILE_MISMATCH` / `CONNECT_FAILED` | `references/browser-lifecycle.md` + `scripts/browser-lifecycle.mjs` | 日常浏览器占用绑定 profile、代理污染 `127.0.0.1` 或同会话多标签 |
| 多窗口串线或 `SLOT_PAGE_CLOSED` | `references/multi-window.md` + `scripts/slot-page.mjs` | 未按任务目录设置 `CHATGPT_OUT_DIR` / `--slot`，或同会话被两窗口打开 |
| 生图返回 `FOREGROUND_REQUIRED` / `NATIVE_ACTION_UNAVAILABLE` | `scripts/images.mjs` + `scripts/chatgpt/image-fallback.mjs` | 默认应走 `--mode api`；当前 UI 无原生图片下载按钮 |
| 渠道脚本连错 ChatGPT profile | `scripts/channel/runtime.mjs` + `~/.chatgpt-web/config.json` | 缺少 `targets.<渠道>` 绑定或误启 `flatFallback` |

## 3. 改动影响面

| 改这个 | 必须同步改 |
|---|---|
| `scripts/compose.mjs` 的选择器或助手正文规则 | `scripts/chatgpt/wait-completion.mjs`（保持基线与探针口径一致）、`references/chatgpt-dom.md`、`tests/chatgpt-upgrade.test.mjs` |
| `scripts/chatgpt.mjs` 新增/变更子命令或参数 | `SKILL.md` 执行流程与工具索引、`README.md` 命令说明 |
| `scripts/` 增删顶层脚本 | `SKILL.md` 工具索引表、`ARCHITECTURE.md` §1 |
| 新增顶层文档（如 `ARCHITECTURE.md`） | `package.json` 的 `files`、`scripts/install.mjs` 的 `FILES`、`scripts/install.sh` 的 `FILES` |
| `scripts/browser-lifecycle.mjs` 或 `scripts/lifecycle/*.mjs` 状态码 | `scripts/chatgpt/commands-session.mjs` 状态映射、`references/browser-lifecycle.md`、`tests/lifecycle.test.mjs` |

## 4. 校验与重建

```bash
# 单元测试与回归测试（含新 UI 选择器/模型/项目解析与反面样本）
npm test

# 只读机器预检与状态确认
node scripts/chatgpt.mjs state --json
node scripts/chatgpt.mjs doctor --json
node scripts/chatgpt.mjs model --json

# 端到端冒烟（显式指定任务目录，绝不写入 Skill 目录）
node tests/e2e-smoke.mjs --out /abs/path/to/task-dir

# Skill 规范治理校验（在 workflow-skill-builder 目录执行）
python3 /Users/laozhu/.gemini/config/skills/workflow-skill-builder/scripts/validate-skill.py \
  /Users/laozhu/Projects/skills/chatgpt-web-skill --adaptive
```

## 5. 文件治理

- **分层**：`SKILL.md` 属 H（常驻必读）；`README.md`、`ARCHITECTURE.md`、`INIT.md`、`THINKING.md`、`COORDINATION.md`、`references/`、`scripts/` 属 W（按需读取/调用）；`tests/` 属 C（回归测试，日常不读）；无 D 层目录。
- **冷存索引**：none（故障定位由 `ARCHITECTURE.md` §2 与各 `references/*.md` 承担，按需检索）。
- **默认不读声明**：`tests/` 为回归测试目录，仅在开发与验收时运行，不纳入 `SKILL.md` Load First。
- **测试归属**：所有单元、回归与端到端冒烟脚本统一位于 `tests/`（含从 `scripts/` 毕业迁入的 `tests/e2e-smoke.mjs`），`scripts/` 下无任何 `test_*` / `*_test` / `smoke` 残留。
- **单文件行数例外**：none（`scripts/` 下所有脚本与子模块均控制在 ≤ 300 行）。
- **依赖目录说明**：本 Skill 为 Node ESM 工具包，运行时依赖 `playwright-core`；本地开发与直接链接目录中的 `node_modules/` 已被 `.gitignore` 忽略，不进 git 仓库，仅作为本地运行依赖存在。
- **日志归属**：任务上下文、GPT 回答、图片与运行产物全部写入调用方显式指定的 `CHATGPT_OUT_DIR` 任务目录；机器级绑定、状态、锁与生图账本落 `~/.chatgpt-web/`，绝不写入 Skill 目录。
- **文档三件套**：`SKILL.md`（有）、`README.md`（有）、`ARCHITECTURE.md`（有）。
- **文档分层**：`SKILL.md` 保留触发、自适应原则、主干流程、Gate、工具索引与通用避坑；各渠道细节、DOM 选择器、生命周期与多窗口判据下沉到 `references/`。
- **代码规模**：`scripts/` 下全部顶层脚本与子模块均 ≤ 300 行。
- **重构触发器**：`scripts/` 单文件超过 300 行或单个顶层目录平铺超过 15 个脚本时继续按职责分组。
