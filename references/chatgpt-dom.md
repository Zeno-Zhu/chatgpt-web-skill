# ChatGPT 页面结构参考

本文件是 ChatGPT 页面选择器的唯一权威文档。`SKILL.md` 与业务提示词不得内联选择器；页面改版时只改本文件、`scripts/compose.mjs` 与 `scripts/chatgpt/wait-completion.mjs`。

## 1. 核心架构事实：SPA 隐藏缓存视图

ChatGPT Web 应用壳会在导航后将旧会话的 DOM 保留在隐藏容器中（bounding rect 为 `0×0`），与当前可见的新聊天或目标会话并存：

- 页面内可能同时存在多个 `div.ProseMirror[role="textbox"]`、多个 `form` 与多组 `input[type="file"]`，其中 DOM 顺序靠前的往往是隐藏缓存视图。
- 回到首页 `/` 时，上一个会话的 `[data-turn-key]` 与 `[data-response-body]` 仍可能留在隐藏容器中。
- **硬规则**：所有输入、附件上传、发送按钮检测、助手消息计数与回答读取都必须按可见性过滤（`getClientRects().length > 0 && width > 0 && height > 0`），并限定在活跃可见表单内，绝不盲取 `document.querySelector(...)` 或 `.first()`。

## 2. 稳定定位元素（按优先级回退）

| 元素 | 主选择器（当前有效） | 回退选择器 | 说明 |
|---|---|---|---|
| 输入框 | `div.ProseMirror[role="textbox"]`（可见） | `[data-composer-markdown][contenteditable="true"]`、`[contenteditable="true"][role="textbox"]`、`#prompt-textarea`、`textarea[name="prompt-textarea"]` | ProseMirror 受控组件，必须过滤可见节点 |
| 发送 | `button[aria-label="Send"]`（可见表单内） | `button[aria-label="发送"]`、`button[aria-label="发送提示"]`、`button[data-testid="send-button"]`、`form button[type="submit"]` | 仅挂附件且输入框为空时处于 `disabled` / `aria-disabled="true"`；必须先填文本再等按钮就绪 |
| 停止 | `button[aria-label="Stop"]`（可见） | `button[aria-label="停止"]`、`button[aria-label="停止回答"]`、`button[data-testid="stop-button"]` | 完成后可能以 `0×0` 隐藏节点残留，必须过滤可见性 |
| 语音占位 | `[data-composer-voice-start]` | `button[aria-label="Start Voice"]`、`button[aria-label="启动语音功能"]` | 输入框为空且空闲时显示 |
| 新聊天 | `button[data-initial-home-action="new-chat"]` | `button[aria-label="New chat"]`、`a[data-testid="create-new-chat-button"]`、`a[aria-label="新聊天"]` | 亦支持直接 `goto https://chatgpt.com/`（临时会话为 `?temporary-chat=true`） |
| 模型 / 推理档位触发器 | `[data-composer-model-picker] button`（可见） | `button[data-composer-navigation-target="reasoning"]`、`button[aria-label="Select ChatGPT model"]`、`button[aria-label="切换模型"]`、`button[data-testid="model-switcher-dropdown-button"]` | 位于 composer 右侧；属性 `data-selected-reasoning-effort` 记录当前推理档位 |
| 模型选项 | `[role="menu"] [role="menuitemradio"]` | `[role="menuitem"]`、`[role="option"]` | `aria-checked="true"` 为当前选中模型；匹配时优先精确匹配名称，防止 `GPT-6` 误命中 `GPT-6.2` |
| 推理档位滑块 | `[role="menu"] [data-reasoning-slider="true"]` | — | 聚焦后通过 `ArrowLeft` / `ArrowRight` 调档，状态读 `[role="status"]` 与触发器 `data-selected-reasoning-effort` |
| 文档附件输入框 | 可见表单内 `input[type="file"][aria-label="Attach files"]` | `input[type="file"][aria-label="附加文件"]`、`input[type="file"]:not([accept])`、`#upload-files` | 每个 composer 下有 4 个 file input（拍照 / 照片 / 照片视频 / 通用文件）；只有无 `accept` 的那个渲染文档 chip |
| 附件容器 | 可见表单内 `[data-composer-attachments]` | 可见 `form` 文本 | 同名附件会被去重重命名为 `name(1).ext`，校验需容忍 `(n)` 后缀 |

## 3. 消息与回复

| 元素 | 主选择器（可见） | 回退选择器 |
|---|---|---|
| 助手正文 | `[data-chatgpt-assistant-response] [data-response-body]` | `[data-response-body]`、`[data-message-author-role="assistant"]`、`div[class*="MarkdownRoot-"]`、非用户块的 `div[class*="first:mt-0"]` |
| 最终回复标记 | `[data-chatgpt-assistant-response][data-final-response]` | — |
| 用户消息 | `[data-user-message-bubble]` | `div.text-size-chat.whitespace-pre-wrap`、`[data-message-author-role="user"]` |
| 轮次外壳 | `[data-turn-key]` | `[data-testid^="conversation-turn-"]` |
| 代码块 | 助手正文内 `pre`（语言可回退读 `closest('[data-code-block]')` 首行） | `pre code[class*="language-"]` |
| 回复操作 | `button[aria-label="Copy"]`、`button[aria-label="复制"]` | `button[data-testid="copy-turn-action-button"]` |

**重要约束**：

- `cmdSend` 的发送前基线（`countVisibleAssistants`）、`waitForCompletion` 的探针（`PROBE`）与 `cmdRead`（`lastAssistant`）必须使用完全一致的可见助手正文口径。
- 折叠的思考/前言块在 DOM 中带有 `data-response-body` 但不可见（`0×0`）；按可见性过滤可自动排除折叠块与隐藏缓存会话。
- 不要使用 `[class*="prose"]` 定位正文，新版元素带有 CSS 变量类名 `[--entity-prose-inset:0px]` 会导致误命中。

## 4. 项目空间（Projects）

| 元素 | 主选择器 / 规则 | 回退 |
|---|---|---|
| 侧边栏项目行 | `[data-app-action-sidebar-project-row][data-app-action-sidebar-project-id]` | `div[role="button"]`（精确项目名）、`div.__menu-item` |
| 直接进项目 | 读取 `data-app-action-sidebar-project-id` 后直接 `goto https://chatgpt.com/g/<id>/project` | 悬停点 `button[aria-label*="New chat in"]` / `button[aria-label*="中开启新聊天"]` / `button[aria-label*="打开项目首页"]` |
| 项目内会话链接 | `/g/<g-p-id>/c/<uuid>` 与 `/g/<g-p-id>-<slug>/c/<uuid>` | 两种形态均由 `convIds()` 解析 |
| 来源页签 | `[role="tab"]`，文本匹配 `Sources` / `来源` / `Files` / `文件` | 先读 `aria-selected`，避免对已选页签重复点击切走 |
| 项目来源行 | `li[class*="project-source"]` | 含文件扩展名的 `[class*="project-source"]`；禁止用 `div[class*="project-source"]`（命中空子元素） |

- 侧边栏项目区为异步渲染，进入首页后需轮询等待项目行出现，禁止用固定短 sleep 判不存在。
- 来源行日期同时支持英文（如 `Nov 28`）、中文（如 `10月22日`）与 ISO 格式（`YYYY-MM-DD`）。
- 项目来源为项目级共享，提示词中直接点名文件名即可，不要重复上传。

## 5. 回复完成的判定协议

状态机：`SENT → RESPONSE_STARTED(latch) → GENERATING → SETTLING → SUCCESS / 状态码`。

- **硬约束**：未观察到可见助手正文数量大于基线（`assistantCount > baselineAssistant`）前，绝不判定完成，防止页面静止时误返回历史回答。
- **临时会话 URL**：新聊天会先短暂出现 `/c/local-chatgpt%3A<uuid>` 或 `/c/WEB:<uuid>`，随后转为正式 UUID；临时 ID 不作为漂移判据。
- **完成四条件**（latch 后同时满足，再间隔 500ms 双采样确认）：
  1. 目标可见助手正文持续 `settleQuietMs`（默认 2000ms）不变；
  2. 可见 `Stop` 按钮连续 `settleStopMs`（默认 1500ms）不存在；
  3. 目标容器内无 `.result-streaming` / `[data-streaming="true"]` / `[data-is-streaming="true"]`；
  4. 可见表单/进度区无进行时工作态字样（`正在思考|正在搜索|正在分析|正在生成|正在浏览|正在调用`）。
- **防误判 `auth_required`**：仅当页面出现登录墙文案**且**无可见 composer 时才判 `auth_required`，避免正文讨论登录相关内容触发假阳性。

### 失败状态码

| status | 含义 |
|---|---|
| `success` | 正常拿到回答 |
| `no_response_started` | 超时且从未观察到新增可见助手正文 |
| `timeout` | 已开始生成但未在预算内稳定 |
| `conversation_drift` | 稳定会话 ID 与预期不符 |
| `auth_required` | 掉登录（无可见 composer 且出现登录墙） |
| `rate_limit` | 触发使用上限 |
| `network_error` | 页面出现报错或信息流中断文案 |
| `ui_changed` | 既无新增目标也无停止键，疑似改版 |
| `empty_response` | 容器存在但正文为空 |

## 6. 输入、上传与提交顺序

- ProseMirror 为受控组件，通过聚焦可见输入框并派发带 `DataTransfer` 的 `ClipboardEvent('paste')` 注入文本，再轮询回读确认。
- 带附件发送顺序：**先 `setDocumentFiles`（限定可见表单）→ 轮询确认附件 chip 出现 → `fillComposer` 写入文本 → `waitSendReady` 等发送按钮脱离 `disabled` / `aria-disabled="true"` → `submitComposer`（可见按钮优先，失败回退 Enter）**。
- 发送按钮可用性必须同时判断 `btn.disabled || btn.getAttribute('aria-disabled') === 'true'`。

## 7. 生成图片与特殊产物

- **生图取图**：后台标签页不渲染生成图 `<img>`，无人值守默认走会话 JSON API（`/api/auth/session` 获取内存 `accessToken` → `/backend-api/conversation/<id>` 提取 `image_asset_pointer` → `/backend-api/files/<fileId>/download` 取 `download_url` → 下载并校验魔数与字节数）。`accessToken` 仅存内存，绝不打印、不落盘、不进返回值。
- **兜底路径**：`--mode dom --allow-ui` 切到前台读取 `img[src*="estuary/content"]`；当前 UI 无原生图片下载按钮，`--mode native` 排除无关的「下载应用」按钮并如实返回 `NATIVE_ACTION_UNAVAILABLE`。
- **深度研究**：报告正文渲染在 `iframe[title="internal://deep-research"]` 内，外层 `<main>` 取不到正文时如实标注未提取。
- **悬浮聊天窗口**：若主输入框被悬浮面板接管，先点击最小化聊天窗口按钮再 `new` 重开会话。
- **Chrome 启动与隔离**：Chrome 136+ 禁止默认 user-data-dir 开启 CDP；同一 user-data-dir 同时仅能有一个可调试实例，CLI 通过进程命令行校验归属并拒绝越权连接。
