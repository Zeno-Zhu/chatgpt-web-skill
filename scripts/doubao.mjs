#!/usr/bin/env node
// doubao.mjs · 豆包（www.doubao.com）网页渠道
//
// 薄壳，通用逻辑在 channel-kit.mjs。契约来源：2026-10-26 本机实测
// （Edge 156 / 端口 9448 / 实例 C:\EdgeProfiles\Doubao，账号为飞书账号，落在「豆包工作」工作区）。
// 完整契约与踩坑见 references/DOUBAO.md。
//
//   node scripts/doubao.mjs doctor
//   node scripts/doubao.mjs status
//   node scripts/doubao.mjs new
//   node scripts/doubao.mjs ask --text "..." --md out/ans.md [--no-new]
//   node scripts/doubao.mjs quit                     # 关浏览器前把登录态落盘
//
// 实测契约要点（五条，都是真跑出来的）：
//   1. 输入框 = [data-testid="chat_input_input"]，**contenteditable（tiptap/ProseMirror）**
//      ⇒ 必须 keyboard.insertText，fill() 对它不生效（同千问那条）。
//   2. **回车即提交**（实测按 Enter 后 URL 由 /chat/?from_login=1 变为 /chat/local_<id>，
//      消息落进列表）。发送键 [data-testid="chat_input_send_button"] 只在有输入时存在，
//      所以不配 sendButton —— 免得依赖一个"时有时无"的按钮。
//   3. 正文两级取：[data-testid="receive_message"] 定位这一条 AI 消息，
//      [data-testid="message_text_content"] 只取正文。
//      ★ 外层气泡比正文多 14 个字（底部 action bar + 「今天 15:12」时间戳），
//        而且用户消息的正文也带时间戳 ⇒ 一级取法一定脏。
//   4. **生成期没有任何"停止/生成中"控件**（实测 0.7s~9.8s 反复采样 `[data-testid*=stop]`
//      与 aria-label 停止 全为空，发送键在 1.5s 时是 disabled 样式、4s 时直接消失）。
//      ⇒ 不配 busy.sel，完成判定只能靠"正文非空 + 稳定 stableMs"。
//      ★ 首字之前有约 8s 静默期（t=0 发出去，t≈8.4s 才出现第一批文本），
//        这正是 §12.12 说的那种情况：拿"气泡出现了"当判据会读到空答案。
//   5. 新对话 = [data-testid="create_conversation_button"]（点完 URL 回 /chat、消息数归零）。
//      ★ 侧栏那行文字的 innerText 是「新对话 Ctrl Shift K」，文字精确匹配命不中，
//        所以这里用 spec.newChat.sel（引擎 2026-10-26 起支持），不靠文字。
import { runChannel } from './channel-kit.mjs';

runChannel({
  target: 'doubao',
  url: 'https://www.doubao.com/chat/',
  envPrefix: 'DOUBAO',

  browserPath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  userDataDir: 'C:\\EdgeProfiles\\Doubao',
  profileDirectory: 'Default',
  cdpPort: 9448,
  launcher: 'C:\\EdgeProfiles\\start-edge-doubao.cmd',

  // 首屏要等云端配置、技能列表、会话列表几路接口落地，6s 是实测的稳妥值
  settleMs: 6000,

  // ★ 访客态实测可对话（2026-10-26：未登录、无登录弹层，提问 3s 就答出来）。
  //   所以不强制登录——登录只做报告。缺登录时页面右上角会出现 to_login_button。
  //   踩过的坑：一开始要求登录，结果把"可用"误判成"不可用"，白等一场。
  requireLogin: false,

  // ★ 开屏会弹「下载豆包电脑版 解锁本地任务能力」的推广框（Radix dialog）。
  //   它的遮罩 div[class*="dialogMask"] 会**拦截指针事件**：不关掉的话，后面点输入框
  //   会一路重试到 30s 超时，报错还长得像"选择器写错了"。Escape 对它无效。
  //   实测（2026-10-26）：真正的关闭键是 dialog 内 button[aria-label="关闭"]。
  dismiss: [
    '[role="dialog"] button[aria-label="关闭"]',
    '[role="dialog"] [data-testid="modal_close"]',
  ],

  composer: {
    kind: 'contenteditable',                 // tiptap：fill() 不生效，走 insertText
    sel: '[data-testid="chat_input_input"]',
    sendKey: 'Enter',                        // 实测回车即提交；换行另有 chat_input_local_break_button
    // 不配 sendButton：它只在"有输入"时渲染，配了反而要等一个还没出现的元素
  },

  assistant: {
    // 两级：容器定位"这一条 AI 消息"，textSel 只取正文（避开 action bar 与时间戳）
    sel: '[data-testid="receive_message"]',
    textSel: '[data-testid="message_text_content"]',
    // 额度/能力不足时豆包会把系统通知当成一条 AI 消息返回（见 references/DOUBAO.md §5），
    // 那种消息里的按钮文案不算正文
    dropLines: ['^开通豆包订阅$', '^正在思考$'],
  },

  // ★ 不定义 modes：模型与"推理强度"都在 chat_input_action_model 的下拉里，
  //   但菜单项没有 aria-checked / data-state（实测 state 为空），选中态只能靠触发器文案回读，
  //   而触发器文案是「模型名 + 推理强度」拼接（如「豆包 2.1 Lite 高」），随账号与套餐变化。
  //   硬编码一个 onText/offText 等于制造"看着设上了、其实没设"的假象（§12.11）。
  //   这一档留给"先读回、再决定"的用法：见 references/DOUBAO.md §4。
  modes: [],
  defaults: {},

  newChat: { sel: '[data-testid="create_conversation_button"]', settleMs: 2600 },

  // /chat/38448862110038530 → 38448862110038530；未落库的会话是 /chat/local_<id>，下划线要在字符集里
  conversationId: { urlPattern: '/chat/([A-Za-z0-9_]+)' },

  login: {
    // ★ 必须自带判据，不能只靠通用兜底。实测（2026-10-26）：
    //   · 登录是**弹层**，登录成功后 URL 上仍留着 ?from_login=1 ⇒ 不能拿 URL 当"未登录"的证据；
    //   · 已登录后 to_login_button 会从 DOM 里整个消失（不是隐藏），
    //     而登录弹层的 login_content / qrcode_image 仍常驻 DOM（隐藏态），所以那些不能当信号；
    //   · 可靠信号是 localStorage.flow_web_has_login === 'true' 且 flow_tea_user_id 有值。
    probe: `
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const signInBtn = document.querySelector('[data-testid="to_login_button"]');
      const signIn = !!signInBtn && vis(signInBtn);
      let hasLogin = null, uid = null;
      try { hasLogin = localStorage.getItem('flow_web_has_login'); uid = localStorage.getItem('flow_tea_user_id'); } catch (e) { /* ignore */ }
      const chip = document.querySelector('[data-testid="workspace-switch-chip"]');
      return {
        loggedIn: hasLogin === 'true' && !!uid && !signIn,
        via: 'flow_web_has_login + flow_tea_user_id + to_login_button',
        signInButtonVisible: signIn,
        flow_web_has_login: hasLogin,
        flow_tea_user_id: uid,
        workspace: chip ? (chip.innerText || '').replace(/\\s+/g, ' ').trim() : null,
        url: location.href,
      };
    `,
  },
});
