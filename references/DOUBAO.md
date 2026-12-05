# 豆包渠道（doubao.com）契约

> 状态：**端到端验证通过**（2026-10-26）。
> 实例：Edge 156 · 端口 **9448** · `C:\EdgeProfiles\Doubao` · 启动器 `C:\EdgeProfiles\start-edge-doubao.cmd`。
> 脚本：`scripts/doubao.mjs`（薄壳，通用逻辑在 `channel-kit.mjs`）。
> 实测基线：`ask` 单轮 **7.1s / 94 字**、`--no-new` 续聊 **6.1s**（上下文确实带上）、`read` 取回正确、`new` 归零。

## 1｜契约表（全部实测，不是推断）

| 项 | 值 | 证据 |
|---|---|---|
| 网址 | `https://www.doubao.com/chat/` | 站根 `/` 会 302 到 `/chat/` |
| 登录要求 | **访客态即可对话**（`requireLogin: false`） | 未登录、无登录弹层，提问 3s 得到回答 |
| 输入框 | `[data-testid="chat_input_input"]`，**contenteditable（tiptap/ProseMirror）** | 全页只有 1 个 `[contenteditable="true"]`，class 含 `tiptap ProseMirror` |
| 输入方式 | **必须 `keyboard.insertText`** | tiptap 监听 beforeinput，`fill()` 不生效（同千问那条） |
| 提交 | **回车即提交**；换行另有 `chat_input_local_break_button` | 按 Enter 后 URL 由 `/chat/?from_login=1` → `/chat/local_<id>` |
| 发送键 | `[data-testid="chat_input_send_button"]`，**只在有输入时渲染** | 空闲态该 testid 计数为 0；提交后 1.5s 变 disabled 样式、4s 消失 |
| AI 消息容器 | `[data-testid="receive_message"]` | 每轮对话 +1 |
| AI 正文 | `[data-testid="message_text_content"]` | 外层气泡 332 字 vs 正文 318 字：多出来的是 action bar +「今天 15:12」 |
| 用户消息 | `[data-testid="send_message"]` | 其 `message_text_content` 不含时间戳（正文 28 / 容器 40） |
| 消息块 | `[data-testid="union_message"]` / `message-block-container` | 每条一个 |
| 新对话 | `[data-testid="create_conversation_button"]` | 点完 URL 回 `/chat`，`receive_message` 计数归零 |
| 拦路弹窗 | `[role="dialog"] button[aria-label="关闭"]` | 见 §2 |
| 会话 URL | `/chat/<纯数字>`；未落库时 `/chat/local_<id>` | 两种都见过，字符集要含 `_` |
| 生成期指示器 | **没有**（见 §3） | 0.7s~9.8s 反复采样，`[data-testid*=stop]` 与 `aria-label*=停止` 全空 |

## 2｜开屏弹窗会挡住一切点击（必须关掉）

打开 `doubao.com` 会弹「**下载豆包电脑版 解锁本地任务能力**」推广框（Radix dialog，
`[role="dialog"][data-state="open"]` + 遮罩 `div[class*="dialogMask"]`）。

- 遮罩**拦截指针事件**：不关掉的话，点输入框会一路重试到 **30s 超时**，
  报错写的是 `subtree intercepts pointer events` —— 极容易被误判成"选择器写错了"。
- **Escape 关不掉它**（实测）。真正的关闭键是 dialog 内的 `button[aria-label="关闭"]`（无 data-testid）。
- 已做成引擎能力：spec 里声明 `dismiss: [...]`，`new / send / ask / modes` 执行前会点掉可见项，
  信封里回 `dismissed: [...]` 便于对账。

```js
dismiss: [
  '[role="dialog"] button[aria-label="关闭"]',
  '[role="dialog"] [data-testid="modal_close"]',
],
```

> 纪律：只点 spec 显式声明的选择器，**不做**"看到 dialog 就点掉"的通配 —— 登录框/确认框也是 dialog，
> 误关会把流程带偏（登录框被关掉后，后续所有操作都会以"未登录"失败）。

## 3｜生成期没有"停止键"，完成判定只能靠正文稳定

实测采样（一条 10 条建议的提问，发送后每 0.7s 采一次）：

```
t≈0.7s  正文 len=0    send 键在（disabled 样式）
t≈4.0s  正文 len=0    send 键消失
t≈8.4s  正文 len=24   ← 首字出现，之前 8 秒全静默
t≈9.1s  正文 len=103
t≈9.8s  正文 len=138
```

- 采样窗口内**从未出现**停止/取消控件，所以 `busy.sel` 留空（引擎此时 `generating()` 恒为 false）。
- 完成判定退化为引擎兜底：**正文非空 + 稳定 `stableMs` + 已过 `minMs`**。
- 首字前有约 **8 秒静默期**，正是 SKILL.md §12.12 那种情况：拿"气泡出现了"当判据会在
  第 1 秒宣布答完并读到空答案。引擎那句 `lastText &&` 挡住了它。
- 长答案（带工具/多步）可能出现中途停顿，用 `--stable 7000` 放大稳定窗口。

## 4｜模型与「推理强度」：可读、暂不设（有意为之）

`[data-testid="chat_input_action_model"]` 点开是 Radix 菜单 `[role="menu"]`，实测选项：

```
自动 / 豆包 2.1 Lite / 豆包 2.1 Pro / 推理强度 高
```

触发器文案是 **「模型名 + 推理强度」拼接**（如「豆包 2.1 Lite 高」），而菜单项
**没有 `aria-checked` / `data-state`**（实测 `state` 全为空），选中态只能靠触发器文案回读。

⇒ **不写进 `spec.modes`**，理由：

1. `onText/offText` 是精确匹配，而触发器文案随账号/套餐变（不同账号看到的模型清单不同）；
2. 硬编一个值 = 制造"看着设上了、其实没设"的假象（§12.11 明令禁止）；
3. 选中结果由账号侧持久化（`localStorage.mode_select_value` / `default_reply_mode_web_value`），
   日常使用不需要每次重设。

真要把它做成 mode，需要先给引擎加"**文案包含匹配 + 回读原文**"的 dropdown 变体，
而不是在 spec 里假装它符合现有契约。

## 5｜登录与工作区：两个坑，都已实测清楚

### 5.1｜访客可用，别拿"必须登录"当默认

- 未登录时页面右上角有 `[data-testid="to_login_button"]`；登录是**弹层**，不是独立页面。
- 登录成功后该按钮**从 DOM 里整个消失**；登录弹层的 `login_content` / `qrcode_image` **常驻 DOM**（隐藏态），不能当信号。
- 登录成功后 URL 上**仍留着** `?from_login=1` ⇒ **不能**把它当"未登录"的证据。
- 判据（只作报告，不阻断）：`localStorage.flow_web_has_login === 'true'` 且 `flow_tea_user_id` 有值 且 无 to_login_button。
- ★ **踩过**：一开始写 `requireLogin: true`，而访客态其实完全能对话 —— 于是把"可用"误判成"不可用"，
  `ask` 直接回 `NOT_LOGGED_IN` 空转。现在 `requireLogin: false`，与千问一致。

### 5.2｜飞书账号会落进「豆包工作」工作区（内容会被额度挡死）

如果登录的是**飞书账号**，站点会进入 **「豆包工作」** 工作区（`title` = `豆包工作 - …`，
`workspace-switch-chip` 文案 `豆包 工作`，且该按钮 **`aria-disabled="true"`，不可点、切不回去**）：

- 输入框 `chat_input_action_mode` 只有 `工作任务 本地电脑` / `工作任务 云电脑` 两档，**没有「对话」**；
- 每条消息都投给"办公能力"，额度耗尽后 AI 回复变成
  「算力紧张，办公能力得晚点才能用了。开通订阅，享高峰期优先使用。」而信封**仍然 `ok:true`**；
- 这不是渠道故障，改选择器没用。辨法：`status` 里 `workspace` 字段 + `title` 是否带「工作」。
- 处置：别用飞书账号；未登录的访客态（普通「豆包」，`action_mode` = **对话**）反而正常。
  该飞书实例已整目录备份为 `C:\EdgeProfiles\Doubao.feishu-backup-20261026`。

### 5.3｜"复制日常 Edge 的 profile 复用登录"这条路在本机不成立

试过，结论是**源里根本没有豆包会话**，不是加密迁移失败：

- 扫描 `%LOCALAPPDATA%\Microsoft\Edge\User Data` 下 8 个 profile，含 `doubao.com` 域的有 3 个
  （Default / Profile2 / Profile5），但**都没有**豆包会话 cookie（`sessionid` / `sid_tt` 等一个都没有，
  只有 `odin_tt` 这类设备标识）⇒ 日常 Edge 里豆包一直是访客态。
- 复制后实测：页面落到普通「豆包」但 `loggedIn:false`、`to_login_button` 可见 ⇒ 确实没带上登录。
- 顺带记两条硬前提（换机器要复用 profile 时同样成立）：
  1. **必须先完全退出 Edge**，否则 `Network/Cookies` 直接 `EBUSY` 读不出来；
     「关闭窗口」不等于退出——后台常驻进程仍持有文件，要连托盘一起退。
  2. 要带 `Local State`（里面 `os_crypt` 密钥是 cookie 能否解密的前提），只拷 `Default` 不够。
- 可复用的脚本：工作区 `doubao-recon/sync-doubao-profile.sh`（robocopy 跳缓存 + 带 Local State）。
  ⚠️ Git Bash 会把 `/E` 当路径转成 `E:/`，脚本里已 `export MSYS_NO_PATHCONV=1`。

## 6｜重探顺序（站点改版时照这个走）

1. `node scripts/doubao.mjs doctor` —— 先看 `binding.source` 必须是 `config:targets.doubao`（§12.9 那个坑）。
2. `node scripts/doubao.mjs status` —— 看 `loggedIn` / `via` / `workspace`。
3. **先关弹窗再动手**：`[role="dialog"] button[aria-label="关闭"]`，否则后面全被遮罩挡住。
4. 探针（放**工作区**，不要放 skill 目录）读三样：
   - composer：`document.querySelectorAll('textarea,[contenteditable="true"]')`；
   - 发送：输入前后各采一次 `[data-testid="chat_input_send_button"]` 的存在性；
   - 正文：`[data-testid="receive_message"]` 里 `[data-testid="message_text_content"]` 的长度。
5. 选择器只认 **`data-testid`**（豆包几乎每个控件都有，是本渠道最稳的一层），
   其次 `aria-*`，最后语义类名前缀（`.md-box-root`）；**禁止** hash 类名（如 `container-qX9Csx`）。

## 7｜坑位清单

| 坑 | 现象 | 处置 |
|---|---|---|
| 开屏下载弹窗 | 点输入框 30s 超时，报 `subtree intercepts pointer events` | spec 里配 `dismiss`；Escape 无效 |
| 拿发送键当"生成中" | 提交后 1.5s 它还在（disabled 样式），4s 才消失 | 别用；`busy.sel` 留空 |
| 一级取正文 | 会混进「复制/分享/重新生成」与「今天 15:12」 | 必须两级 + `textSel` |
| 文字点「新对话」 | 侧栏项 innerText 是「新对话 Ctrl Shift K」，精确匹配命不中 | 用 `newChat.sel`（引擎 2026-10-26 起支持） |
| 拿 `?from_login=1` 判未登录 | 登录成功后 URL 仍带着它 | 判据看 localStorage + to_login_button |
| 要求必须登录 | 访客明明能对话，`ask` 却直接 `NOT_LOGGED_IN` | `requireLogin: false` |
| 把「算力紧张」当渠道故障 | 信封 `ok:true`、正文却是额度通知 | 见 §5.2，用 `workspace` / `title` 分辨 |
| 把「正在思考」当答案 | 首字前 placeholder 是一行正文，`ask` 会提前判定完成 | 2026-10-26 已加入 `dropLines`；若站点改文案，补精确行，不要用宽泛正则 |
| 会话 id 用纯数字正则 | `local_` 开头的临时会话会漏 | 字符集 `[A-Za-z0-9_]+` |
