// 行为冒烟：用 jsdom 载入真实 index.html + app.css + app.js，桩掉 fetch/WebSocket，
// 覆盖列表分组、聊天折叠与弹层交互。此前这些路径只在目标机手工点过。
// app.css 以内联 <style> 注入：app.js 启动时要从样式表读回正文基准（--font-base）。
// 共享辅助：各主题文件从 ./helpers.mjs 取用；按主题拆分前是一个 6548 行的 dom-smoke.test.mjs。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { JSDOM, VirtualConsole } from 'jsdom'

// node --test 会把 test/ 下的每个 .mjs 当测试文件跑；这里只放辅助，用例在各 dom-smoke-*.test.mjs。

export const html = fs.readFileSync(new URL('../mobile/index.html', import.meta.url), 'utf8')

const appSource = fs.readFileSync(new URL('../mobile/app.js', import.meta.url), 'utf8')

export const cssSource = fs.readFileSync(new URL('../mobile/app.css', import.meta.url), 'utf8')

const mdSource = fs.readFileSync(new URL('../mobile/vendor/markdown-it.min.js', import.meta.url), 'utf8')

const cjkSource = fs.readFileSync(new URL('../mobile/vendor/markdown-it-cjk-friendly.min.js', import.meta.url), 'utf8')

const appPath = fileURLToPath(new URL('../mobile/app.js', import.meta.url))

const mdPath = fileURLToPath(new URL('../mobile/vendor/markdown-it.min.js', import.meta.url))

const cjkPath = fileURLToPath(new URL('../mobile/vendor/markdown-it-cjk-friendly.min.js', import.meta.url))

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function waitFor(predicate, timeout = 2000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (predicate()) return
    await sleep(10)
  }
  throw new Error('waitFor timeout')
}

function makeWebSocketClass() {
  return class FakeWebSocket {
    static instances = []
    constructor(url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.onopen = null
      this.onmessage = null
      this.onclose = null
      this.onerror = null
      this.constructor.instances.push(this)
    }
    send(payload) {
      this.sent.push(JSON.parse(payload))
    }
    close() {
      this.readyState = 3
      if (this.onclose) this.onclose({})
    }
    open() {
      this.readyState = 1
      if (this.onopen) this.onopen({})
    }
    error() {
      if (this.onerror) this.onerror({})
    }
    emit(streamId, value) {
      if (this.onmessage) this.onmessage({ data: JSON.stringify({ type: 'item', streamId, value }) })
    }
  }
}

export const SESSIONS = [
  { sessionId: 's1', updatedAt: 100, blank: false, running: true, projections: { values: { title: 'Alpha' } } },
  { sessionId: 's2', updatedAt: 90, blank: false, projections: { values: { title: 'Beta' } } },
  { sessionId: 's3', updatedAt: 80, blank: true },
  { sessionId: 's4', updatedAt: 70, blank: false, origin: 'subagent', parentSessionId: 's1' },
  { sessionId: 's5', updatedAt: 60, blank: false, projections: { values: { title: 'Archived' } } },
  { sessionId: 's6', updatedAt: 50, blank: false, projections: { values: { title: 'Loose' } } },
]

export const WORKSPACES = [
  { workspaceId: 'w1', title: 'W One', path: '/w1', sessionIds: ['s1', 's2', 's3', 's5'] },
  { workspaceId: 'w2', title: 'Empty', path: '/w2', sessionIds: [] },
]

export const ARCHIVED = ['s5']

// opts.storage：app.js 跑之前先写进 localStorage 的键值（测本机偏好的读档路径）。
// opts.cssVars：app.js 跑之前先写到 <html> 行内样式的 CSS 变量（覆盖样式表里的值）。
// opts.rpcHang：路径后缀列表，命中的 RPC 永不返回，直到 fetch 收到中止信号。
// opts.longTimerMs：把 app.js 里 60 秒及以上的定时器缩到这个毫秒数（只用来测超时）。
// opts.timerLog：数组，记下 app.js 每个 setTimeout 的原始时长（用来分辨不同请求的上限）。
// opts.noMarkdown：不注入 vendor 的 markdown-it，测 app.js 的纯文本回落路径。
export function createApp(opts = {}) {
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', (error) => errors.push(error))
  const dom = new JSDOM(html, {
    url: 'https://pmdsh.cc/dsh-web-mobile-pmsfh/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  })
  const { window } = dom
  window.console.error = (...args) => errors.push(args.map(String).join(' '))
  window.addEventListener('error', (event) => errors.push(String(event.message)))
  window.addEventListener('unhandledrejection', (event) => errors.push(`rejection:${String(event.reason)}`))

  const calls = []
  const hang = opts.rpcHang || []
  // opts.rpc：按路径后缀给 RPC 返回自定义 value；返回 { __error } 则模拟业务错误。
  const RPC = opts.rpc || {}
  window.fetch = async (url, init = {}) => {
    const path = String(url)
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ path, body, signal: init.signal })
    if (hang.some((suffix) => path.endsWith(suffix))) {
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new window.DOMException('aborted', 'AbortError')))
      })
    }
    let value = {}
    if (path.endsWith('/api/session/list')) value = { items: opts.sessions || SESSIONS }
    else if (path.endsWith('/api/session/models')) value = { groups: [] }
    else if (path.endsWith('/api/commands/execute')) value = { commandId: 'cmd-1', result: { kind: 'success' } }
    const custom = Object.keys(RPC).find((suffix) => path.endsWith(suffix))
    if (custom) {
      const out = RPC[custom](body)
      if (out && out.__status) {
        return {
          ok: false,
          status: out.__status,
          headers: { get: () => null },
          json: async () => ({}),
        }
      }
      if (out && out.__error) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ result: { ok: false, error: typeof out.__error === 'string' ? { message: out.__error } : out.__error } }),
        }
      }
      value = out
    }
    // 新版端点默认 404，让存量用例继续走 session/modelCatalog 回退；新用例
    // 显式桩 /api/models/catalog 才走主路径。
    if (!custom && path.endsWith('/api/models/catalog')) {
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: async () => ({}),
      }
    }
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ result: { ok: true, value } }),
    }
  }
  const WS = makeWebSocketClass()
  window.WebSocket = WS
  // 宿主按检测到的门禁给 <html data-gate> 打标（见 lib/gates.js）；这里默认按
  // 现用的 auth-gate 测，传 opts.gate 覆盖（null 或 'unknown' 测隐藏退出入口）。
  if (opts.gate !== null) window.document.documentElement.setAttribute('data-gate', opts.gate === undefined ? 'auth-gate' : String(opts.gate))
  for (const [key, value] of Object.entries(opts.storage || {})) window.localStorage.setItem(key, value)
  // jsdom 默认不取外链样式表：把真实 app.css 内联进去，getComputedStyle 才有东西可读。
  // opts.css === false 时不内联：测样式表未就绪、app.js 读不到基准的那条路径。
  if (opts.css !== false) {
    const style = window.document.createElement('style')
    style.textContent = cssSource
    window.document.head.appendChild(style)
  }
  for (const [name, value] of Object.entries(opts.cssVars || {})) window.document.documentElement.style.setProperty(name, value)
  const context = dom.getInternalVMContext()
  if (opts.longTimerMs || opts.timerLog || opts.reconnectMs) {
    // 只缩短长定时器（rpc 的超时），记下原始时长再缩。opts.reconnectMs 把重连退避
    // （800ms 起、上限 15s）与断开满 10 秒的红灯判定这类中等定时器也缩到指定值，
    // 只在测断线链路时开；配合 opts.mockNow 推进 Date.now（红灯判定读真实时钟）。
    context.__timerLog = opts.timerLog || []
    const long = opts.longTimerMs ? `ms >= 60000 ? ${Number(opts.longTimerMs)} : ms` : 'ms'
    const scaled = opts.reconnectMs ? `ms >= 300 && ms < 60000 ? ${Number(opts.reconnectMs)} : (${long})` : long
    vm.runInContext(`(function () { var real = setTimeout; setTimeout = function (fn, ms) { __timerLog.push(ms); return real(fn, ${scaled}) } })()`, context)
  }
  if (opts.mockNow) {
    context.__now = Date.now()
    vm.runInContext('(function () { Date.now = function () { return __now } })()', context)
  }
  if (!opts.noMarkdown) {
    vm.runInContext(mdSource, context, { filename: mdPath })
    vm.runInContext(cjkSource, context, { filename: cjkPath })
  }
  vm.runInContext(appSource, context, { filename: appPath })

  const ws = WS.instances[0]
  assert.ok(ws, 'app should open one mux socket')
  if (!opts.manualOpen) {
    ws.open()
    ws.emit('ev', { type: 'ready', clientId: 'client-1' })
    ws.emit('ws', { type: 'baseline', value: { items: opts.workspaces || WORKSPACES, archivedSessionIds: ARCHIVED } })
  }

  return { dom, window, document: window.document, ws, calls, errors, tick: (ms) => { if (opts.mockNow) context.__now += ms } }
}

// 记下 toast 先后显示过的文字：toast 复用同一个 .mtoast 元素，只改它的文本节点。
export function watchToasts(app) {
  const texts = []
  const node = (m) => (m.type === 'characterData' ? m.target : m.addedNodes[0])
  const observer = new app.window.MutationObserver((records) => {
    for (const m of records) {
      const n = node(m)
      if (n && n.nodeType === 3 && n.parentElement && n.parentElement.classList.contains('mtoast')) texts.push(n.textContent)
    }
  })
  observer.observe(app.document.body, { subtree: true, childList: true, characterData: true })
  return texts
}

export async function openChat(app, id = 's1') {
  app.window.history.replaceState(null, '', `#/s/${id}`)
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.ws.sent.some((frame) => frame.streamId === `sf-${id}`))
}

export function emitSnapshot(app, records, id = 's1', cursor = 10) {
  app.ws.emit(`sf-${id}`, {
    type: 'snapshot',
    header: { running: false },
    cursor,
    hasMore: false,
    projections: { values: {} },
    records,
  })
}

export async function openChatWithCard(app) {
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const now = Date.now()
  emitSnapshot(app, [
    {
      event: {
        seq: 1, type: 'tool/call', time: now,
        data: { callId: 'c1', name: 'terminal_send', arguments: JSON.stringify({ text: 'echo hi' }) },
      },
    },
  ])
  await waitFor(() => app.document.querySelectorAll('.tcard').length === 1)
}

export const key = (app, target, k) => target.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: k, bubbles: true }))

// 记录构造：seq 连续的 user/assistant 交替消息，时间戳每条 +1s——连续且同日，
// 不触发时间分隔锚，.msg 计数才与事件数一一对应。
export function msgRecords(from, count) {
  const out = []
  for (let i = 0; i < count; i++) {
    const seq = from + i
    const ts = 1700000000000 + seq * 1000
    if (seq % 2 === 1) {
      out.push({ event: { seq, type: 'user/message', time: ts, data: { content: 'u' + seq, source: { kind: 'user' } } } })
    } else {
      out.push({ event: { seq, type: 'assistant/message', time: ts, data: { turn: Math.ceil(seq / 2), step: 1, message: { content: [{ type: 'text', text: 'a' + seq }] } } } })
    }
  }
  return out
}
