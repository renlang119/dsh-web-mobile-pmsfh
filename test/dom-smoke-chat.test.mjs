// 会话页渲染：快照折叠、分页、贴底滚动、markdown 与工具卡、运行态占位
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { html, cssSource, sleep, waitFor, createApp, openChat, emitSnapshot, openChatWithCard, msgRecords } from './helpers.mjs'

// 稀疏记录：visible(seq) 为真的 seq 渲染成可见消息，其余是注入上下文（折叠后不产生
// 节点）——摆出「尾部窗口事件不少、可见内容很少」的会话。时间戳同样连续且同日。
function sparseRecords(count, visible) {
  const out = []
  for (let seq = 1; seq <= count; seq++) {
    const human = visible(seq)
    out.push({
      event: {
        seq, type: 'user/message', time: 1700000000000 + seq * 1000,
        data: { content: (human ? 'u' : 'injected context ') + seq, source: { kind: human ? 'user' : 'plugin' } },
      },
    })
  }
  return out
}

// jsdom 没有布局：滚动数值挂在 HTMLElement 原型桩上、只对 .chat 生效（每个用例各建
// 一个 window，互不串）。.chat 要到快照到达才建出来，而首屏渲染那一刻就要读到数值，
// 所以不挂在实例上——发快照之前先装。scrollHeight 按 .msg 计数 ×50 估算，older 按钮、
// 空态行、时间锚不算，补偿断言才稳定；scrollTop 的写入与真实浏览器一样夹在
// [0, scrollHeight - clientHeight]，不足一屏时写什么都是 0。
function stubScrollBox(app, clientHeight = 800) {
  const proto = app.window.HTMLElement.prototype
  const isChat = (node) => node.classList && node.classList.contains('chat')
  const state = { top: 0 }
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return isChat(this) ? clientHeight : 0 } })
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get() { return isChat(this) ? app.document.querySelectorAll('.chat-log .msg').length * 50 : 0 },
  })
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get() { return isChat(this) ? state.top : 0 },
    set(v) {
      if (isChat(this)) state.top = Math.max(0, Math.min(v, this.scrollHeight - clientHeight))
    },
  })
  return state
}

const scrollEvt = (app) => new app.window.Event('scroll')

// 可控高度的滚动桩：模拟 content-visibility:auto 的「先按占位计高、真实排版
// 落地后变高」——height 由用例改，top 与真实浏览器一样夹在 [0, height - client]。
function stubGrowingScrollBox(app, clientHeight, height) {
  const proto = app.window.HTMLElement.prototype
  const isChat = (node) => node.classList && node.classList.contains('chat')
  const st = {
    height,
    top: 0,
    setHeight(v) { st.height = v },
  }
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return isChat(this) ? clientHeight : 0 } })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get() { return isChat(this) ? st.height : 0 } })
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get() { return isChat(this) ? st.top : 0 },
    set(v) { if (isChat(this)) st.top = Math.max(0, Math.min(v, st.height - clientHeight)) },
  })
  return st
}

// 0.2.2 起 session/follow 快照头是 SessionHeader（version/id/createdAt/cwd/
// isSeeded/agentPreset），不含 running/status；运行态要从 session/state 补。
const REAL_SNAPSHOT_HEADER = (id) => ({ version: 4, id, createdAt: 1700000000000, cwd: '/w1', isSeeded: false, agentPreset: 'standard' })

const sendLabel = (app) => app.document.querySelector('.c-send').getAttribute('aria-label')

test('chat snapshot folds messages, markdown and tool cards', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)

  const now = Date.now()
  app.ws.emit('sf-s1', {
    type: 'snapshot',
    header: { running: false },
    cursor: 10,
    hasMore: false,
    projections: { values: {} },
    records: [
      {
        event: {
          seq: 1, type: 'user/message', time: now,
          data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] },
        },
      },
      {
        event: {
          seq: 2, type: 'assistant/chunk', time: now,
          data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: '**answer**' } },
        },
      },
      {
        event: {
          seq: 3, type: 'assistant/message', time: now,
          data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: '**answer**' }] } },
        },
      },
      {
        event: {
          seq: 4, type: 'tool/call', time: now,
          data: { callId: 'c1', name: 'terminal_send', arguments: JSON.stringify({ text: 'echo hi' }) },
        },
      },
      {
        event: {
          seq: 5, type: 'tool/result', time: now,
          // 0.3.0-rc.4 实测形状：toolCallId 在外层 message 上，文本块直接在 message.content。
          data: { message: { role: 'tool', toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'done' }] } },
        },
      },
    ],
  })

  await waitFor(() => app.document.querySelectorAll('.msg').length >= 2)
  assert.match(app.document.querySelector('.msg.user').textContent, /hello/)
  assert.ok(app.document.querySelector('.msg.assistant .md strong'))
  assert.equal(app.document.querySelector('.tcard .tc-sum').textContent, 'echo hi')
  assert.equal(app.document.querySelector('.tcard .tc-result').textContent, 'done')
  assert.equal(app.document.querySelector('.tcard .tc-st').textContent, '✓')
  // 展开后参数与结果都在：参数按字段名 + 原文显示，结果带小节名。
  const head = app.document.querySelector('.tcard .tc-head')
  head.click()
  const body = app.document.querySelector('.tcard .tc-body')
  assert.equal(body.hidden, false)
  assert.deepEqual([...body.querySelectorAll('.tc-label')].map((n) => n.textContent), ['Arguments', 'Result'])
  assert.equal(app.document.querySelector('.tcard .tc-k').textContent, 'text')
  assert.ok(body.textContent.includes('echo hi'))
  assert.ok(body.textContent.includes('done'))

  app.window.__dshwm.dispatch('session/event', {
    sessionId: 's1',
    event: {
      seq: 20, type: 'assistant/chunk', time: now,
      data: { turn: 2, step: 1, chunk: { type: 'text-delta', index: 0, text: 'live **bold**' } },
    },
  })
  await waitFor(() => app.document.querySelectorAll('.msg.assistant.live').length === 1)
  app.window.__dshwm.dispatch('session/event', {
    sessionId: 's1',
    event: {
      seq: 21, type: 'assistant/message', time: now,
      data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'live **bold**' }] } },
    },
  })
  await waitFor(() => app.document.querySelectorAll('.msg.assistant.live').length === 0)
  assert.ok(app.document.querySelectorAll('.msg.assistant .md strong').length >= 2)
  assert.deepEqual(app.errors, [])
})

test('a legacy nested tool result block still fills the card', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const now = Date.now()
  emitSnapshot(app, [
    { event: { seq: 1, type: 'tool/call', time: now, data: { callId: 'c1', name: 'read_file', arguments: JSON.stringify({ file_path: '/a/b.md', flags: { lines: 3 } }) } } },
    { event: { seq: 2, type: 'tool/result', time: now, data: { message: { content: [{ toolCallId: 'c1', content: [{ type: 'text', text: 'old style' }] }] } } } },
  ])
  await waitFor(() => app.document.querySelector('.tcard'))
  assert.equal(app.document.querySelector('.tcard .tc-result').textContent, 'old style')
  assert.equal(app.document.querySelector('.tcard .tc-st').textContent, '✓')
  // 非字符串参数按 JSON 缩进展开
  assert.ok(app.document.querySelector('.tcard .tc-args').textContent.includes('"lines": 3'))
  assert.equal(app.document.querySelector('.tcard .tc-k').textContent, 'file_path')
  assert.deepEqual(app.errors, [])
})

test('a live tool result fills a pending card and a failed one is marked', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 11, type: 'tool/call', time: Date.now(), data: { callId: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'rm nope' }) } } })
  await waitFor(() => app.document.querySelector('.tcard'))
  assert.equal(app.document.querySelector('.tcard .tc-st').textContent, '…')
  assert.equal(app.document.querySelector('.tcard .tc-k').textContent, 'command')
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 12, type: 'tool/result', time: Date.now(), data: { message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: 'No such file' }] } } } })
  await waitFor(() => app.document.querySelector('.tcard .tc-st').textContent === '✗')
  assert.ok(app.document.querySelector('.tcard.bad'))
  assert.equal(app.document.querySelector('.tcard .tc-result').textContent, 'No such file')
  assert.deepEqual(app.errors, [])
})

test('a long history folds only the tail window on first paint', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 内容超过一屏（200 条 ×50 > 800）：首屏到此为止，余下的积压等滚动。
  stubScrollBox(app)
  // 600 条事件（300 对问答）：窗口 200 → 只折叠尾部 200 条，全量重放会是 600 条。
  emitSnapshot(app, msgRecords(1, 600), 's1', 600)
  await waitFor(() => app.document.querySelectorAll('.msg').length === 200)
  assert.equal(app.document.querySelectorAll('.msg').length, 200, 'the tail window is all that folds')
  assert.ok(app.document.querySelector('.msg').textContent.includes('u401'), 'the window opens at a message boundary, not mid-turn')
  const msgs = [...app.document.querySelectorAll('.msg')]
  assert.ok(msgs[msgs.length - 1].textContent.includes('a600'), 'the newest message is intact at the tail')
  assert.equal(app.document.querySelector('.older'), null, 'the button waits for the backlog to clear even when hasMore')
  assert.deepEqual(app.errors, [])
})

test('a tail window shorter than the screen keeps folding until the history scrolls', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 700 条事件、每条可见消息 50px、视口 800px：尾部窗口（501–700）只折出 4 条消息
  // （200px），不足一屏；积压里每补一批（100 条）多出 4 条（200px）。第 3 批后正好
  // 一屏，仍没有滚动条；第 4 批才出现——补到那里为止，最后一批积压留给滚动。
  const state = stubScrollBox(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 700, hasMore: true,
    projections: { values: {} },
    records: sparseRecords(700, (seq) => seq % (seq > 500 ? 50 : 25) === 0),
  })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 20)
  const msgs = [...app.document.querySelectorAll('.msg')]
  assert.equal(msgs.length, 20, 'folding goes on while the content is no taller than the screen, then stops')
  assert.ok(msgs[0].textContent.includes('u125'), 'the folded batches land on top in order')
  assert.ok(msgs[msgs.length - 1].textContent.includes('u700'), 'the tail stays intact at the bottom')
  assert.equal(app.document.querySelector('.older'), null, 'the remaining backlog still waits for scrolling')
  assert.equal(state.top, 20 * 50 - 800, 'the view stays pinned to the bottom while older history lands above')
  assert.deepEqual(app.errors, [])
})

test('a backlog with nothing visible is folded to the end on first paint so older pages stay reachable', async (t) => {
  const app = createApp({ rpc: { '/api/session/events': () => ({ records: msgRecords(1, 4), hasMore: false }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 300 条全是注入上下文：怎么补都不会出现滚动条，积压只能补完。补完之后
  // 「加载更早」接管——屏上是空态行，而会话里其实有更早的消息。
  stubScrollBox(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 300, hasMore: true,
    projections: { values: {} },
    records: sparseRecords(300, () => false),
  })
  await waitFor(() => app.document.querySelector('.older'))
  assert.equal(app.document.querySelectorAll('.msg').length, 0)
  assert.ok(app.document.querySelector('.chat-log .empty-note'), 'nothing visible is folded, so the empty note stays')
  assert.equal(app.document.querySelector('.chat-log').firstElementChild, app.document.querySelector('.older'), 'the button sits on top of the log')
  app.document.querySelector('.older').click()
  await waitFor(() => app.document.querySelectorAll('.msg').length === 4)
  assert.equal(app.document.querySelector('.empty-note'), null, 'the empty note leaves once a visible message is folded in')
  assert.equal(app.document.querySelector('.older'), null, 'hasMore=false removes the button')
  assert.deepEqual(app.errors, [])
})

test('scrolling near the top folds a backlog batch and keeps the viewport anchored', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 400 条 user 消息：首屏 200 条，200 条积压；hasMore:true 但积压未清 → 无按钮。
  // 桩要在快照之前装好：200 条 ×50 超过一屏，首屏才停在窗口上。
  const state = stubScrollBox(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 400, hasMore: true,
    projections: { values: {} },
    records: msgRecords(1, 400),
  })
  // 每批 100 条都是整段重渲染；全量并行时这里实测从 ~0.6s 拖到 2.3s，默认 2s 会偶发超时。
  await waitFor(() => app.document.querySelectorAll('.msg').length === 200, 5000)
  assert.equal(app.document.querySelector('.older'), null, 'the backlog owns the top edge first')
  await sleep(200) // scrollBottom 的程序滚动窗口过期后再触发手势
  state.top = 300
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  await waitFor(() => app.document.querySelectorAll('.msg').length === 300, 5000)
  assert.equal(state.top, 300 + 100 * 50, 'scrollTop compensates for the folded batch')
  // 视口锚定：补 fold 之前的首条（u201，窗口起点）在补完后仍紧贴折叠点下方。
  const msgs1 = [...app.document.querySelectorAll('.msg')]
  assert.ok(msgs1[100].textContent.includes('u201'), 'the old first message stays right below the fold point')
  await sleep(220) // 第一批补偿也走程序滚动，等它的忽略窗口过期
  state.top = 200
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  await waitFor(() => app.document.querySelectorAll('.msg').length === 400, 5000)
  assert.equal(state.top, 200 + 100 * 50, 'the second batch compensates the same way')
  assert.equal(app.document.querySelectorAll('.tsep').length, 0, 'continuous timestamps never drop anchors mid-batch')
  // 积压清完（foldStart=0）且 hasMore → 按钮从这里开始接管。
  await waitFor(() => app.document.querySelector('.older'))
  assert.deepEqual(app.errors, [])
})

test('loading older prepends the fetched page without rebuilding the tree', async (t) => {
  const bodies = []
  const app = createApp({
    rpc: {
      '/api/session/events': (body) => {
        bodies.push(body)
        return { records: msgRecords(9, 6), hasMore: false }
      },
    },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 24, hasMore: true,
    projections: { values: {} },
    records: msgRecords(15, 10),
  })
  await waitFor(() => app.document.querySelector('.older'))
  const before = [...app.document.querySelectorAll('.msg')]
  assert.equal(before.length, 10)
  app.document.querySelector('.older').click()
  await waitFor(() => app.document.querySelectorAll('.msg').length === 16)
  const after = [...app.document.querySelectorAll('.msg')]
  for (let i = 0; i < before.length; i++) {
    assert.ok(after[i + 6].isSameNode(before[i]), 'existing nodes keep their identity — no replay')
  }
  assert.ok(after[0].textContent.includes('u9'), 'the fetched page lands on top in order')
  assert.ok(after[5].textContent.includes('a14'))
  assert.ok(after[6].textContent.includes('u15'), 'the boundary stays in sequence')
  assert.equal(app.document.querySelector('.older'), null, 'hasMore=false removes the button')
  const args = bodies[0].payload.args.request
  assert.equal(args.beforeSeq, 15, 'pagination anchors at the window base')
  assert.equal(args.maxMessages, 20)
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[older]')), [])
})

test('loading older under an empty note keeps the prepend working and drops the note', async (t) => {
  const T0 = 1700000000000
  const injected = (seq) => ({ event: { seq, type: 'user/message', time: T0, data: { source: { kind: 'plugin' }, content: 'injected context' } } })
  const app = createApp({ rpc: { '/api/session/events': () => ({ records: msgRecords(1, 4), hasMore: false }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 窗口里全是不可见的注入上下文：空态行在屏，「加载更早」是日志的首个节点。
  // 空态行因此成了前插锚点——取回的页里有可见消息时，锚点必须先让位。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 3, hasMore: true,
    projections: { values: {} },
    records: [injected(1), injected(2), injected(3)],
  })
  await waitFor(() => app.document.querySelector('.older'))
  assert.ok(app.document.querySelector('.chat-log .empty-note'), 'a window without visible messages shows the empty note')
  app.document.querySelector('.older').click()
  await waitFor(() => app.document.querySelectorAll('.msg').length === 4)
  assert.equal(app.document.querySelector('.empty-note'), null, 'the empty note leaves once a visible message is folded in')
  const msgs = [...app.document.querySelectorAll('.msg')]
  assert.ok(msgs[0].textContent.includes('u1'), 'the fetched page still lands on top')
  assert.ok(msgs[3].textContent.includes('a4'), 'the page keeps its order')
  assert.equal(msgs[0].previousElementSibling, null, 'nothing stale is left above the fetched page')
  assert.equal(app.document.querySelector('.older'), null, 'hasMore=false removes the button')
  assert.deepEqual(app.errors, [])
})

test('replaying older history never touches the live tail state', async (t) => {
  const T0 = 1700000000000
  const older = [
    { event: { seq: 2, type: 'session/title', time: T0, data: { title: 'outdated title' } } },
    { event: { seq: 3, type: 'user/message', time: T0, data: { content: 'q1', source: { kind: 'user' } } } },
    { event: { seq: 4, type: 'assistant/message', time: T0, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'old reply' }] } } } },
    { event: { seq: 5, type: 'turn/end', time: T0, data: {} } },
    { event: { seq: 6, type: 'user/message', time: T0, data: { content: 'q2', source: { kind: 'user' } } } },
    { event: { seq: 7, type: 'assistant/message', time: T0, data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'old reply 2' }] } } } },
    { event: { seq: 8, type: 'turn/end', time: T0, data: {} } },
  ]
  const app = createApp({ rpc: { '/api/session/events': () => ({ records: older, hasMore: false }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 尾部只有 turn/start：running 会话等首个助手字节，占位在屏。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: true }, cursor: 20, hasMore: true,
    projections: { values: {} },
    records: [{ event: { seq: 20, type: 'turn/start', time: T0, data: {} } }],
  })
  await waitFor(() => app.document.querySelector('.thinking'))
  const sendLabel = () => app.document.querySelector('.c-send').getAttribute('aria-label')
  assert.equal(sendLabel(), 'Stop')
  app.document.querySelector('.older').click()
  await waitFor(() => app.document.querySelectorAll('.msg').length >= 3)
  assert.ok(app.document.querySelector('.thinking'), 'the placeholder survives the replay')
  assert.equal(sendLabel(), 'Stop', 'the composer stays in the running state')
  assert.equal(app.document.querySelector('.hd h1').textContent, 'Alpha', 'stale titles do not overwrite')
  assert.equal(app.document.querySelectorAll('.msg.live').length, 0, 'replayed bubbles are upgraded to final renders')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[older]')), [])
})

test('folding a short tail on first paint never touches the live tail state', async (t) => {
  const T0 = 1700000000000
  const at = (seq, type, data) => ({ event: { seq, type, time: T0 + seq * 1000, data } })
  const injected = (seq) => at(seq, 'user/message', { content: 'injected context ' + seq, source: { kind: 'plugin' } })
  // 1200 条：尾部窗口（1001–1200）几乎全是注入上下文，末尾是当前回合的 turn/start；
  // 积压每 100 条的开头是一组旧回合（过期标题、提问、回答、回合结束）。
  const records = []
  for (let seq = 1; seq <= 1000; seq++) {
    const m = (seq - 1) % 100
    if (m === 0) records.push(at(seq, 'session/title', { title: 'outdated title' }))
    else if (m === 1) records.push(at(seq, 'user/message', { content: 'q' + seq, source: { kind: 'user' } }))
    else if (m === 2) records.push(at(seq, 'assistant/message', { turn: seq, step: 1, message: { content: [{ type: 'text', text: 'a' + seq }] } }))
    else if (m === 3) records.push(at(seq, 'turn/end', {}))
    else records.push(injected(seq))
  }
  for (let seq = 1001; seq < 1200; seq++) records.push(injected(seq))
  records.push(at(1200, 'turn/start', {}))
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const state = stubScrollBox(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: true }, cursor: 1200, hasMore: false,
    projections: { values: {} },
    records,
  })
  // 尾部只折出占位行，不足一屏：首屏连补 9 批（18 条消息，900px 超过视口），剩一批积压。
  await waitFor(() => app.document.querySelectorAll('.msg').length === 18)
  const liveIntact = () => {
    assert.equal(app.document.querySelector('.c-send').getAttribute('aria-label'), 'Stop', 'the composer stays in the running state')
    assert.ok(app.document.querySelector('.thinking'), 'the placeholder for the current turn survives')
    assert.equal(app.document.querySelector('.hd h1').textContent, 'Alpha', 'stale titles do not overwrite')
    assert.equal(app.document.querySelectorAll('.msg.live').length, 0, 'replayed bubbles are upgraded to final renders')
  }
  liveIntact()
  // 滚动触发的补 fold 走的是同一条守卫。
  await sleep(220)
  state.top = 100
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  await waitFor(() => app.document.querySelectorAll('.msg').length === 20)
  liveIntact()
  assert.deepEqual(app.errors, [])
})

test('font-size changes keep a bottom-stuck view pinned and never drag history back', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, msgRecords(1, 4), 's1', 4)
  await waitFor(() => app.document.querySelectorAll('.msg').length === 4)
  const box = app.document.querySelector('.chat')
  // 固定布局桩：scrollHeight 恒 10000 → 粘底即 scrollTop 被写到 10000。
  Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 800 })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 10000 })
  const state = { top: 0 }
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get: () => state.top,
    set: (v) => { state.top = v },
  })
  state.top = 9200
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  await sleep(220) // scrollBottom 的程序滚动窗口过期
  app.document.querySelector('.hd button[aria-label="More"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  app.document.querySelector('.sheet .si-row').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .fs-step-btn').length === 2)
  app.document.querySelector('.sheet .fs-step-btn[data-step="1"]').click()
  assert.equal(state.top, 10000, 'a pinned view re-pins to the bottom after the change')
  // 正在翻历史（不在底部）时切档：视口不被强行拉回。先等切 1.125 档的
  // 忽略窗口与再钉 rAF 都走完，再把视口摆到历史位置触发手势——顺序不能
  // 反：rAF 的再钉发生在手势翻转 stick 之前，会覆盖提前摆好的 scrollTop。
  await sleep(220)
  state.top = 2000
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  app.document.querySelector('.sheet .fs-step-btn[data-step="-1"]').click()
  assert.equal(state.top, 2000, 'an unpinned view is left alone')
  assert.deepEqual(app.errors, [])
})

// content-visibility:auto 下没排版过的消息按 64px 占位，scrollHeight 在真实
// 高度落地前偏小；设过一次 scrollTop 后浏览器不会再补滚动事件。这几条钉住
// 「布局稳定后再贴一次底」：重建与实时追加两条路径都要回到真实底部，且不能
// 把上滑读历史的视口拉回来。
test('a snapshot whose messages lay out taller than their placeholder still lands on the true bottom', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const st = stubGrowingScrollBox(app, 700, 1000)
  emitSnapshot(app, msgRecords(1, 20), 's1', 20)
  await waitFor(() => app.document.querySelectorAll('.msg').length === 20)
  assert.equal(st.top, 300, 'the first pass pins against the placeholder height')
  st.setHeight(3200)
  await sleep(150)
  assert.equal(st.top, 2500, 'the view re-pins to the real bottom once layout settles')
  assert.deepEqual(app.errors, [])
})

test('a live reply taller than its placeholder is followed to its end instead of staying at the sent message', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const st = stubGrowingScrollBox(app, 700, 900)
  emitSnapshot(app, msgRecords(1, 19), 's1', 19)
  await waitFor(() => app.document.querySelectorAll('.msg').length === 19)
  await sleep(150) // 首屏的复查窗口走完，模拟用户正停在底部看回复
  assert.equal(st.top, 200)
  // 新回复先按占位高度记一笔，随后真实排版撑高。
  st.setHeight(900 + 64)
  app.ws.emit('sf-s1', {
    type: 'event',
    event: {
      seq: 20, type: 'assistant/message', time: Date.now(),
      data: { turn: 10, step: 1, message: { content: [{ type: 'text', text: 'a20' }] } },
    },
  })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 20)
  assert.equal(st.top, 264, 'the first pass only knows the placeholder')
  st.setHeight(3400)
  await sleep(150)
  assert.equal(st.top, 2700, 'the view catches up with the real height of the reply')
  assert.deepEqual(app.errors, [])
})

test('a view scrolled up to read history is not dragged to the bottom when layout grows', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const st = stubGrowingScrollBox(app, 700, 1400)
  emitSnapshot(app, msgRecords(1, 19), 's1', 19)
  await waitFor(() => app.document.querySelectorAll('.msg').length === 19)
  await sleep(220) // 程序滚动的忽略窗口过期后再摆视口
  st.top = 0
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  st.setHeight(1400 + 64)
  app.ws.emit('sf-s1', {
    type: 'event',
    event: {
      seq: 20, type: 'assistant/message', time: Date.now(),
      data: { turn: 10, step: 1, message: { content: [{ type: 'text', text: 'a20' }] } },
    },
  })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 20)
  st.setHeight(3600)
  await sleep(150)
  assert.equal(st.top, 0, 'an unpinned view stays where the reader left it')
  assert.deepEqual(app.errors, [])
})

test('a late layout change observed on the log re-pins only a bottom-stuck view', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  const observers = []
  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; this.targets = []; observers.push(this) }
    observe(el) { this.targets.push(el) }
    disconnect() { this.targets = [] }
  }
  app.window.ResizeObserver = FakeResizeObserver
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const st = stubGrowingScrollBox(app, 700, 900)
  emitSnapshot(app, msgRecords(1, 4), 's1', 4)
  await waitFor(() => app.document.querySelector('.chat-log'))
  assert.equal(observers.length, 1, 'one observer is shared by rebuilds')
  assert.equal(observers[0].targets.length, 1)
  assert.equal(observers[0].targets[0], app.document.querySelector('.chat-log'))
  await sleep(220)
  // 字体 / 图片 / content-visibility 在复查窗口之外把内容撑高：观察者补一次贴底。
  st.setHeight(2000)
  observers[0].cb([])
  assert.equal(st.top, 1300, 'a taller layout re-pins a bottom-stuck view')
  // 用户上滑读历史后，同样的高度变化不应把视口拉回底部。
  await sleep(220)
  st.top = 100
  app.document.querySelector('.chat').dispatchEvent(scrollEvt(app))
  st.setHeight(2600)
  observers[0].cb([])
  assert.equal(st.top, 100, 'an unpinned view is left alone')
  // 重建换了新的日志节点：同一个观察者改盯新节点。
  emitSnapshot(app, msgRecords(1, 4), 's1', 5)
  await waitFor(() => app.document.querySelectorAll('.msg').length === 4)
  assert.equal(observers.length, 1)
  assert.equal(observers[0].targets[0], app.document.querySelector('.chat-log'))
  assert.deepEqual(app.errors, [])
})

test('a running turn with no assistant output shows a thinking placeholder', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)

  // 会话事件走 session/event 分发（turn/* 不是 waterfall 帧）。
  const dispatchEvent = (seq, type, data) => app.window.__dshwm.dispatch(
    'session/event',
    { sessionId: 's1', event: { seq, type, time: Date.now(), data } },
  )
  dispatchEvent(20, 'turn/start', {})
  await waitFor(() => app.document.querySelector('.thinking'))
  assert.equal(app.document.querySelector('.thinking .thinking-text').textContent, 'Thinking…')
  assert.equal(app.document.querySelectorAll('.thinking .dots i').length, 3)
  // 读屏能听到「思考中」——占位行本身是 status 区。
  assert.equal(app.document.querySelector('.thinking').getAttribute('role'), 'status')

  dispatchEvent(21, 'assistant/chunk', { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'hello' } })
  await waitFor(() => !app.document.querySelector('.thinking'))
  assert.ok(app.document.querySelector('.msg.assistant'))

  // 回合结束后不重现。
  dispatchEvent(22, 'turn/end', {})
  await sleep(30)
  assert.equal(app.document.querySelector('.thinking'), null)
  assert.deepEqual(app.errors, [])
})

test('a follow-up turn in a session with assistant history shows the placeholder again', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)

  // 首回合的助手消息在历史里——第二回合的占位不能被它压制。
  const now = Date.now()
  emitSnapshot(app, [
    { event: { seq: 1, type: 'user/message', time: now, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] } } },
    { event: { seq: 2, type: 'assistant/chunk', time: now, data: { turn: 1, step: 1, chunk: { type: 'text-delta', index: 0, text: 'answer' } } } },
    { event: { seq: 3, type: 'assistant/message', time: now, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'answer' }] } } } },
  ])
  await waitFor(() => app.document.querySelectorAll('.msg.assistant').length >= 1)
  assert.equal(app.document.querySelector('.thinking'), null, 'idle history carries no placeholder')

  // 后续回合：真人消息 + turn/start。
  const dispatchEvent = (seq, type, data) => app.window.__dshwm.dispatch(
    'session/event',
    { sessionId: 's1', event: { seq, type, time: Date.now(), data } },
  )
  dispatchEvent(20, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'again' }] })
  dispatchEvent(21, 'turn/start', {})
  await waitFor(() => app.document.querySelector('.thinking'))
  assert.equal(app.document.querySelector('.thinking').getAttribute('role'), 'status')

  // 新回合的助手字节落地即回收；历史里的旧助手泡仍在。
  dispatchEvent(22, 'assistant/chunk', { turn: 2, step: 1, chunk: { type: 'text-delta', index: 0, text: 'second' } })
  await waitFor(() => !app.document.querySelector('.thinking'))
  assert.ok(app.document.querySelectorAll('.msg.assistant').length >= 2)

  dispatchEvent(23, 'turn/end', {})
  await sleep(30)
  assert.equal(app.document.querySelector('.thinking'), null)
  assert.deepEqual(app.errors, [])
})

test('markdown keeps raw HTML, javascript: and data: links inert', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)

  const payload = [
    '**bold** and [ok](https://example.com)',
    '<img src=x onerror="window.__xss=1">',
    '[js](javascript:alert(1))',
    '[data](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
    '![pic](https://example.com/a.png)',
  ].join('\n')
  emitSnapshot(app, [
    {
      event: {
        seq: 1, type: 'assistant/message', time: Date.now(),
        data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: payload }] } },
      },
    },
  ])

  await waitFor(() => app.document.querySelector('.msg.assistant .md'))
  const markdown = app.document.querySelector('.msg.assistant .md')
  assert.ok(markdown.querySelector('strong'))
  assert.equal(markdown.querySelector('a[href="https://example.com"]').textContent, 'ok')
  assert.equal(markdown.querySelectorAll('img').length, 0)
  const remote = markdown.querySelector('a[href="https://example.com/a.png"]')
  assert.ok(remote, 'remote image renders as a plain link')
  assert.equal(remote.textContent, 'pic')
  assert.equal(markdown.querySelectorAll('a[href^="javascript:"]').length, 0)
  assert.equal(markdown.querySelectorAll('a[href^="data:"]').length, 0)
  assert.match(markdown.textContent, /<img src=x/)
  assert.equal(app.window.__xss, undefined)
  assert.deepEqual(app.errors, [])
})

test('code blocks get a language label and a one-tap copy button', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  const copied = []
  Object.defineProperty(app.window.navigator, 'clipboard', {
    value: { writeText: (text) => { copied.push(text); return Promise.resolve() } },
    configurable: true,
  })
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const payload = [
    '```js',
    'const a = 1 < 2',
    'console.log("hi")',
    '```',
    '',
    '    indented code',
    '',
    '```',
    'plain fence',
    '```',
    '',
    '```<img src=x onerror="window.__codeX=1">',
    'evil info',
    '```',
  ].join('\n')
  emitSnapshot(app, [
    { event: { seq: 1, type: 'assistant/message', time: Date.now(), data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: payload }] } } } },
  ])
  await waitFor(() => app.document.querySelectorAll('.msg.assistant .md .md-code').length === 4)
  const blocks = [...app.document.querySelectorAll('.msg.assistant .md .md-code')]
  assert.deepEqual(
    blocks.map((b) => b.querySelector('.md-code-lang').textContent),
    ['js', 'Code', 'Code', '<img'],
    'language label: fence info head, or the generic label when absent',
  )
  const btn = blocks[0].querySelector('.md-code-copy')
  assert.ok(btn, 'copy button rendered')
  assert.equal(btn.getAttribute('type'), 'button')
  assert.equal(btn.getAttribute('aria-label'), 'Copy code')
  assert.equal(btn.textContent, 'Copy')
  btn.click()
  await waitFor(() => copied.length === 1)
  assert.equal(copied[0], 'const a = 1 < 2\nconsole.log("hi")\n', 'copies the exact code text')
  assert.equal(btn.textContent, 'Copied')
  assert.equal(btn.getAttribute('aria-label'), 'Copied')
  assert.equal(app.document.querySelector('.mtoast').textContent, 'Copied')
  assert.equal(app.document.querySelectorAll('.msg.assistant .md img').length, 0, 'fence info stays text, never HTML')
  assert.equal(app.window.__codeX, undefined)
  assert.deepEqual(app.errors, [])
})

test('a streaming code block can be copied before the turn ends, in the chosen language', async (t) => {
  const T0 = 1700000000000
  const app = createApp({ storage: { 'dsh-web-mobile-pmsfh:lang': 'zh' } })
  t.after(() => app.dom.window.close())
  const copied = []
  Object.defineProperty(app.window.navigator, 'clipboard', {
    value: { writeText: (text) => { copied.push(text); return Promise.resolve() } },
    configurable: true,
  })
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  const send = (seq, type, data) => app.window.__dshwm.dispatch(
    'session/event',
    { sessionId: 's1', event: { seq, type, time: T0, data } },
  )
  send(20, 'turn/start', {})
  send(21, 'assistant/chunk', { turn: 1, step: 1, chunk: { index: 0, type: 'text-delta', text: '```\n实时输出\n```\n' } })
  await waitFor(() => app.document.querySelector('.msg.assistant.live .md-code-copy'))
  const liveBtn = app.document.querySelector('.msg.assistant.live .md-code-copy')
  assert.equal(liveBtn.getAttribute('aria-label'), '复制代码')
  assert.equal(liveBtn.textContent, '复制')
  liveBtn.click()
  await waitFor(() => copied.length === 1)
  assert.equal(copied[0], '实时输出\n')
  assert.equal(liveBtn.textContent, '已复制')
  // 定稿后正文重绘，复制按钮仍可用（事件委托挂在不重绘的 chat.box 上）。
  send(22, 'assistant/message', { turn: 1, step: 1, message: { content: [{ type: 'text', text: '```\n最终输出\n```' }] } })
  await waitFor(() => !app.document.querySelector('.msg.assistant.live'))
  const finalBtn = app.document.querySelector('.msg.assistant .md-code-copy')
  assert.ok(finalBtn, 'finalized code block keeps its copy button')
  assert.equal(finalBtn.textContent, '复制')
  finalBtn.click()
  await waitFor(() => copied.length === 2)
  assert.equal(copied[1], '最终输出\n')
  assert.deepEqual(app.errors, [])
})

test('external links open in a new tab with rel guards, mailto stays inline', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [
    { event: { seq: 3, type: 'assistant/message', time: Date.now(), data: { turn: 1, step: 1, message: { content: [
      { type: 'text', text: 'see [docs](https://e.com/a) and ![pic](https://e.com/p.png) and [mail](mailto:a@b.c)' },
    ] } } } },
  ])
  await waitFor(() => app.document.querySelector('.msg.assistant .md a[target="_blank"]'))
  const links = [...app.document.querySelectorAll('.msg.assistant .md a')]
  const docs = links.find((a) => a.getAttribute('href') === 'https://e.com/a')
  const pic = links.find((a) => a.getAttribute('href') === 'https://e.com/p.png')
  const mail = links.find((a) => a.getAttribute('href') === 'mailto:a@b.c')
  assert.ok(docs && pic && mail, 'all three render as anchors')
  for (const a of [docs, pic]) {
    assert.equal(a.getAttribute('target'), '_blank', `${a.getAttribute('href')} opens a new tab`)
    assert.equal(a.getAttribute('rel'), 'noopener noreferrer', `${a.getAttribute('href')} carries rel guards`)
  }
  assert.equal(mail.getAttribute('target'), null, 'mailto stays in-page')
  assert.deepEqual(app.errors, [])
})

test('a snapshot keeps live events newer than its cursor without duplicating', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  app.ws.emit('sf-s1', {
    type: 'event',
    event: { seq: 11, type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'live' }] } },
  })
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 1)

  // 重连快照：cursor 仍停在 10，records 只带回 seq 12
  emitSnapshot(app, [{
    event: { seq: 12, type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'snap' }] } },
  }], 's1', 10)
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 2)

  const texts = [...app.document.querySelectorAll('.msg.user')].map((n) => n.firstChild.textContent)
  assert.deepEqual(texts, ['live', 'snap'])
  assert.deepEqual(app.errors, [])
})

test('a snapshot without a cursor does not replay old live events', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  app.ws.emit('sf-s1', {
    type: 'event',
    event: { seq: 11, type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'live' }] } },
  })
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 1)

  emitSnapshot(app, [], 's1', null)
  assert.equal(app.document.querySelectorAll('.msg.user').length, 0, 'unknown cursor means trust the snapshot only')
  assert.deepEqual(app.errors, [])
})

test('tool card header reports its expanded state', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)
  const head = app.document.querySelector('.tc-head')
  assert.equal(head.getAttribute('aria-expanded'), 'false')
  head.click()
  assert.equal(head.getAttribute('aria-expanded'), 'true')
  head.click()
  assert.equal(head.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(app.errors, [])
})

test('scroll-to-bottom jumps instantly under prefers-reduced-motion', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [
    { event: { seq: 1, type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] } } },
  ])
  await waitFor(() => app.document.querySelector('.chat .msg'))
  // smooth 分支只有真的支持 scrollTo 才走得到：桩一个记录器。
  const box = app.document.querySelector('.chat')
  const scrolls = []
  box.scrollTo = (o) => scrolls.push(o)
  let reduce = true
  app.window.matchMedia = (q) => ({ matches: reduce && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })

  app.document.querySelector('.jump-wrap').click()
  await sleep(20)
  assert.deepEqual(scrolls, [], 'no smooth scroll is requested under reduced motion')
  assert.equal(box.scrollTop, box.scrollHeight, 'the box lands at the bottom right away')

  // 恢复动态效果：回底回到 smooth 滚动（top 指向滚动高度，jsdom 无布局恒 0）。
  reduce = false
  app.document.querySelector('.jump-wrap').click()
  assert.equal(scrolls.length, 1, 'smooth scrolling is back when motion is allowed')
  assert.equal(scrolls[0].behavior, 'smooth')
  assert.equal(scrolls[0].top, box.scrollHeight)
  assert.deepEqual(app.errors, [])
})

// jsdom 无真实布局，宽度与滚动条在 Chromium 探针里量；这里守规则块绑定，
// 防止气泡宽度或 chrome 改动悄悄回退（88% 上限必须只属于用户气泡）。

test('assistant messages go full-width without bubble chrome; the 88% cap is user-only', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const baseBlock = cssSource.match(/^\.msg \{([^}]*)\}/m)
  assert.ok(baseBlock, 'the .msg base rule block exists')
  assert.equal(baseBlock[1].includes('max-width'), false, 'the 88% cap must not sit on the shared base')
  const userBlock = cssSource.match(/^\.msg\.user \{([^}]*)\}/m)
  assert.ok(userBlock, 'the .msg.user rule block exists')
  assert.ok(userBlock[1].includes('max-width: 88%'), 'the user bubble keeps the 88% cap')
  const assistantBlock = cssSource.match(/^\.msg\.assistant \{([^}]*)\}/m)
  assert.ok(assistantBlock, 'the .msg.assistant rule block exists')
  assert.ok(assistantBlock[1].includes('align-self: stretch'), 'assistant messages stretch like tool cards')
  assert.equal(assistantBlock[1].includes('background'), false, 'no bubble surface on assistant messages')
  assert.equal(assistantBlock[1].includes('border'), false, 'no bubble border on assistant messages')
  assert.equal(assistantBlock[1].includes('min-width'), false, 'the short-message width floor is gone with the bubble')
  // 纯推理步骤的空壳清理：bare 不再需要 drop chrome（没有 chrome 可丢），
  // 只保留隐藏正文的规则。
  assert.equal(cssSource.includes('.msg.assistant.bare {'), false, 'the retired bare chrome block is gone')
  // 滚动提示：宽表格与代码块横向滚动必须有可见线索。锚定带 height 声明的
  // 滚动条规则块——-thumb 变体（无 height）不算数，删掉 table 分支即挂红。
  assert.ok(/\.md pre::-webkit-scrollbar[^{]*\{[^}]*height:[^}]*\}/.test(cssSource), 'the code-block scrollbar rule exists')
  assert.ok(/\.md table::-webkit-scrollbar[^{]*\{[^}]*height:[^}]*\}/.test(cssSource), 'the table scrollbar rule exists')
  assert.ok(cssSource.includes('scrollbar-width: thin'), 'Firefox gets a thin scrollbar hint too')
  // 拇指颜色钉住 --text3（≥3:1 对比度）：换回 --border 之类低对比令牌即挂红。
  assert.ok(/::-webkit-scrollbar-thumb[^{]*\{[^}]*background:\s*var\(--text3\)/.test(cssSource), 'the scrollbar thumb paints with the text3 token')
  assert.ok(cssSource.includes('scrollbar-color: var(--text3) transparent'), 'Firefox scrollbar-color syncs the same text3 token')
  assert.deepEqual(app.errors, [])
})

test('without markdown-it, a finalized message keeps its line breaks', async (t) => {
  // noMarkdown：harness 不注入 vendor 渲染器，定稿走纯文本回落，.md 带 raw 类。
  const app = createApp({ noMarkdown: true })
  t.after(() => app.dom.window.close())
  await openChat(app)
  const now = Date.now()
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false, projections: { values: {} }, records: [
    { event: { seq: 11, type: 'assistant/message', time: now, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'line one\nline two\nline three' }] } } } },
  ] })
  await waitFor(() => app.document.querySelector('.msg.assistant .md'))
  const body = app.document.querySelector('.msg.assistant .md')
  assert.ok(body.classList.contains('raw'), 'the fallback marks the body as raw text')
  assert.equal(app.document.querySelector('.msg.assistant').classList.contains('live'), false, 'the step is finalized, .live is gone')
  assert.equal(app.window.getComputedStyle(body).whiteSpace, 'pre-wrap', 'line breaks survive finalize without the renderer')
  assert.equal(body.textContent, 'line one\nline two\nline three')
  assert.deepEqual(app.errors, [])
})

test('the payload matrix renders inert: no script, no on*, whitelisted hrefs, external links carry target/rel', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const J = 'java' + 'script'
  const S = '<' + 'scr' + 'ipt'
  const payloads = [
    'raw html with handler: <a href="https://ok.example" onclick="window.__x=1">c</a>',
    'autolink <' + J + ':alert(1)>',
    'angle link [x](<' + J + ':alert(1)>)',
    'vbscript [x](vbscript:msgbox(1))',
    'upper [x](' + J.toUpperCase() + ':alert(1))',
    'img data ![x](data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=)',
    'img js ![x](' + J + ':alert(1))',
    // validateLink 放行 mailto:，非 http(s) 图片靠 image 渲染规则返回空串拦下
    'img mailto ![m](mailto:x@y.example)',
    'proto relative [x](//evil.example/x)',
    'no slash [x](https:evil.example)',
    'entity [x](&#106;avascript:alert(1))',
    'tab [x](java\tscript:alert(1))',
    'newline [x](java\nscript:alert(1))',
    'linkify www.evil.example/x',
    'img alt inject ![<img src=x onerror=window.__x=2>](https://ok.example/a.png)',
    'code fence\n~~~js\n</code></pre>' + S + '>window.__x=3</scr' + 'ipt>\n~~~',
    'inline ' + String.fromCharCode(96) + '<img src=x onerror=window.__x=4>' + String.fromCharCode(96),
    'table\n| a | b |\n|---|---|\n| ' + S + '>window.__x=5</scr' + 'ipt> | [j](' + J + ':1) |',
    'ref link [x][r]\n\n[r]: ' + J + ':alert(1)',
    'html entity href [x](https://ok.example/?q=' + S + '>alert(1)</scr' + 'ipt>)',
    // #48-4：矩阵此前没有图片载荷，「remote images degrade」那条断言一直空转
    'remote image ![r](https://evil.example/x.png) and local ![l](/static/x.png)',
  ]
  emitSnapshot(app, payloads.map((text, i) => ({ event: {
    seq: i + 1, type: 'assistant/message', time: Date.now(),
    data: { turn: i + 1, step: 1, message: { content: [{ type: 'text', text }] } },
  } })))
  await waitFor(() => app.document.querySelectorAll('.msg.assistant .md').length === payloads.length)
  const mds = [...app.document.querySelectorAll('.msg.assistant .md')]
  for (const box of mds) {
    assert.equal(box.querySelectorAll('script').length, 0, 'no script elements')
    const onAttrs = [...box.querySelectorAll('*')].filter((n) => [...n.attributes].some((a) => /^on/i.test(a.name)))
    assert.deepEqual(onAttrs.map((n) => n.tagName), [], 'no on* attributes')
    for (const a of box.querySelectorAll('a')) {
      const href = a.getAttribute('href') || ''
      assert.match(href, /^(https?:|mailto:)/, 'href whitelisted, got: ' + href)
      if (/^https?:/i.test(href)) {
        assert.equal(a.getAttribute('target'), '_blank', 'external link opens a new tab: ' + href)
        assert.match(a.getAttribute('rel') || '', /noopener/, 'external link blocks opener')
      }
    }
  }
  // #48-4（可选）：内层 a/img 循环在矩阵改空或渲染路径变化时会空转——计数钉住
  // 两条实际行为：链接至少出现过；remote 图降级成链接（validateLink 只放行
  // http(s)/mailto，真 <img> 在产品里不会渲染——内层 img 循环是死守卫，行为
  // 在这里钉死）。
  assert.ok(mds.some((b) => b.querySelector('a')), 'at least one link renders across the payloads')
  assert.ok(mds.some((b) => b.querySelector('a[href="https://evil.example/x.png"]')), 'remote image degrades to a plain link')
  assert.ok(!mds.some((b) => b.querySelector('img')), 'no raw img renders: non-http(s) images are dropped')
  assert.equal(app.window.__x, undefined, 'no handler ever ran')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[md]')), [])
})

test('a 20k-star pathological input renders far under the 500ms budget', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 护栏依赖 vendor markdown-it 就位：缺席时这条就测的是降级路径，没有意义。
  assert.equal(typeof app.window.markdownit, 'function', 'vendor markdown-it must be present')
  const md = app.window.markdownit({ html: false, linkify: true, breaks: false })
  md.validateLink = (url) => /^(https?:|mailto:)/i.test(String(url || ''))
  const t0 = performance.now()
  md.render('*'.repeat(20000) + 'https://a.example/x')
  const cost = performance.now() - t0
  assert.ok(cost < 500, '20k-star render took ' + cost.toFixed(0) + 'ms — watch CVE-2026-111758-class quadratic complexity')
})

test('the vendored markdown-it stays at the audited 14.3.3 build (sha256 pin)', () => {
  // 渲染耗时护栏区分不了相邻版本（两版同量级），vendor 文件本身要钉住：
  // 哈希变化时重新核对 upstream CHANGELOG 与安全公告，再更新这里的期望值。
  const sha = createHash('sha256')
    .update(fs.readFileSync(new URL('../mobile/vendor/markdown-it.min.js', import.meta.url)))
    .digest('hex')
  assert.equal(
    sha,
    '494ba53db1aac9f676317dda7062bd9545b5f0bbe3f12b0ab1ab4f813825cfb0',
    'vendor markdown-it.min.js changed — re-check upstream changelog and advisories, then update this pin',
  )
})

test('markdown links render underlined in both themes (#41-1)', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [{ event: { seq: 1, type: 'assistant/message', time: Date.now(), data: {
    turn: 1, step: 1, message: { content: [{ type: 'text', text: 'see [ok](https://example.com)' }] } } } }])
  await waitFor(() => app.document.querySelector('.msg.assistant .md a'))
  const a = app.document.querySelector('.msg.assistant .md a')
  const style = [...app.document.querySelectorAll('style')].map((s) => s.textContent).join('\n')
  assert.match(style, /\.md a \{[^}]*text-decoration: underline/, 'app.css keeps the underline (#41-1)')
  assert.doesNotMatch(style, /prefers-color-scheme: dark[\s\S]{0,400}?\.md a \{[^}]*text-decoration:\s*none/, 'dark must not remove it')
  const cs = app.window.getComputedStyle(a)
  if (cs && cs.textDecorationLine) assert.equal(cs.textDecorationLine, 'underline', 'computed underline (jsdom)')
})

test('a running session with assistant output in the snapshot shows no thinking placeholder', async (t) => {
  const T0 = 1700000000000
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 复核发现：重放清零 sawAssistantThisTurn 且 stepBubble 跳过置位，running
  // 会话重进时快照里已有的助手输出仍补了「思考中」占位——重放结束后应从
  // 尾部事件推导「当前回合已有助手输出」。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: true }, cursor: 2, hasMore: false,
    projections: { values: {} },
    records: [
      { event: { seq: 1, type: 'user/message', time: T0, data: { content: 'q', source: { kind: 'user' } } } },
      { event: { seq: 2, type: 'assistant/message', time: T0, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'a1' }] } } } },
    ],
  })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 2)
  assert.equal(app.document.querySelector('.thinking'), null, 'assistant output after the last user turn suppresses the placeholder')
  assert.deepEqual(app.errors, [])
})

test('a fetched page that starts with an assistant message still drops the empty note', async (t) => {
  const T0 = 1700000000000
  const injected = (seq) => ({ event: { seq, type: 'user/message', time: T0, data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: 'ctx ' + seq }] } } })
  const pageRecords = [
    { event: { seq: 3, type: 'assistant/message', time: T0, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'a1' }] } } } },
    { event: { seq: 4, type: 'assistant/message', time: T0, data: { turn: 1, step: 2, message: { content: [{ type: 'text', text: 'a2' }] } } } },
  ]
  const app = createApp({ rpc: { '/api/session/events': () => ({ records: pageRecords, hasMore: false }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 2, hasMore: true,
    projections: { values: {} },
    records: [injected(1), injected(2)],
  })
  await waitFor(() => app.document.querySelector('.older'))
  assert.ok(app.document.querySelector('.empty-note'), 'the empty note is on screen before paging')
  app.document.querySelector('.older').click()
  await waitFor(() => app.document.querySelectorAll('.msg').length === 2)
  // 复核发现：空态行只在 user/message 分支摘除，页首是 assistant 时空态行留在消息下面
  assert.equal(app.document.querySelector('.empty-note'), null, 'the empty note drops even when the page starts with an assistant message')
  const msgs = [...app.document.querySelectorAll('.msg')]
  assert.ok(msgs[0].textContent.includes('a1') && msgs[1].textContent.includes('a2'), 'the page keeps its order')
  assert.deepEqual(app.errors, [])
})

test('a single step longer than twice the fold window folds in whole', async (t) => {
  const T0 = 1700000000000
  const CHUNKS = 1000
  const records = [{ event: { seq: 1, type: 'user/message', time: T0, data: { content: 'q', source: { kind: 'user' } } } }]
  for (let i = 0; i < CHUNKS; i++) records.push({ event: { seq: 2 + i, type: 'assistant/chunk', time: T0, data: { turn: 1, step: 1, chunk: { index: i, type: 'text-delta', text: 'x'.repeat(100) } } } })
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 固定布局桩装在原型上（快照处理前就位；.chat 元素要等 snapshot 回调才挂载）：
  // .chat 的 scrollHeight 恒 10000 > clientHeight，fillViewport 的 while 不满足、
  // 不补积压——断言的是「首屏整段折入」。上限若回归（截断在分片中间），首屏
  // 只剩尾部分片，这里挂红；实例桩在 jsdom 里拿不到未挂载的元素，测不到首屏。
  const proto = app.dom.window.HTMLDivElement.prototype
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get: function () { return this.classList && this.classList.contains('chat') ? 10000 : 0 },
  })
  t.after(() => { delete proto.scrollHeight })
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: records.length, hasMore: false,
    projections: { values: {} },
    records,
  })
  // 复核发现：窗口起点回退曾设 FOLD_WINDOW 上限，超窗 step 从中间截断只显示
  // 尾部——回退到 step 首条后整段折入，全文一次渲染。
  await waitFor(() => {
    const body = app.document.querySelector('.msg.assistant .md')
    return body && body.textContent.length >= CHUNKS * 100
  })
  const body = app.document.querySelector('.msg.assistant .md')
  // markdown-it 输出尾部带换行，允许 ±2 的渲染差异；丢分片会是数量级缺失
  assert.ok(Math.abs(body.textContent.length - CHUNKS * 100) <= 2, 'no chunks are lost mid-step: ' + body.textContent.length)
  // 首屏 user 消息在窗口外（窗口起点回退到 step 首条 seq 2），固定桩不补积压：
  // 这里钉住的就是「首屏」形态——assistant 一条整段折入，上限回归时会截断挂红
  assert.equal(app.document.querySelectorAll('.msg').length, 1, 'the whole step renders as one message on first paint')
  assert.deepEqual(app.errors, [])
})

test('running sessions suppress the placeholder for packed chunkrow history too', async (t) => {
  const T0 = 1700000000000
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 二审发现：打包历史输出 chunkrow 同样走 stepBubble，推导漏了它会在
  // running 重进时误补「思考中」占位。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: true }, cursor: 2, hasMore: false,
    projections: { values: {} },
    records: [
      { event: { seq: 1, type: 'user/message', time: T0, data: { content: 'q', source: { kind: 'user' } } } },
      // 载荷按 app.js 文件头登记的文档形状：{turn, step, index, dt, texts}
      { event: { seq: 2, type: 'chunkrow/text-chunks', time: T0, data: { turn: 1, step: 1, index: 0, dt: 0, texts: ['packed history output'] } } },
    ],
  })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 2)
  // 渲染断言钉住打包分片的拼接路径（texts 整段丢掉时这里挂红，不能只靠推导断言）
  await waitFor(() => (app.document.querySelector('.msg.assistant .md') || {}).textContent)
  const packedText = app.document.querySelector('.msg.assistant .md').textContent
  assert.ok(packedText.includes('packed history output'), 'packed chunkrow text renders: ' + packedText)
  assert.equal(app.document.querySelector('.thinking'), null, 'packed chunkrow output suppresses the placeholder')
  assert.deepEqual(app.errors, [])
})

test('injected context before the turn boundary does not break the tail scan', async (t) => {
  const T0 = 1700000000000
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 二审发现：注入上下文 user/message（kind=plugin）不是回合边界——
  // assistant 输出夹在注入上下文之后同样要压住占位；只有真人消息停扫。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: true }, cursor: 3, hasMore: false,
    projections: { values: {} },
    records: [
      { event: { seq: 1, type: 'user/message', time: T0, data: { content: 'q', source: { kind: 'user' } } } },
      { event: { seq: 2, type: 'assistant/message', time: T0, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'a1' }] } } } },
      { event: { seq: 3, type: 'user/message', time: T0, data: { source: { kind: 'plugin' }, content: [{ type: 'text', text: 'ctx injected after the answer' }] } } },
    ],
  })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 2)
  assert.equal(app.document.querySelector('.thinking'), null, 'injected context after assistant output does not reset the flag')
  assert.deepEqual(app.errors, [])
})

test('a snapshot header without running adopts the host running state from session/state', async (t) => {
  const app = createApp({ rpc: { '/api/session/state': () => ({ running: true }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app, 's2')
  app.ws.emit('sf-s2', {
    type: 'snapshot', header: REAL_SNAPSHOT_HEADER('s2'), cursor: 10, hasMore: false,
    projections: { values: {} }, records: [],
  })
  await waitFor(() => sendLabel(app) === 'Stop')
  assert.ok(app.document.querySelector('.thinking'), 'a running session with no assistant output shows the thinking placeholder')
  const probe = app.calls.find((c) => c.path.endsWith('/api/session/state'))
  assert.ok(probe, 'session/state is queried after the snapshot')
  assert.equal(probe.body.method, 'session/state')
  assert.equal(probe.body.payload.args.request.sessionId, 's2')
  assert.deepEqual(app.errors, [])
})

test('a reconnect snapshot corrects a stale running state when the host reports idle', async (t) => {
  const app = createApp({ rpc: { '/api/session/state': () => ({ running: false }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app, 's2')
  const snapshot = { type: 'snapshot', header: REAL_SNAPSHOT_HEADER('s2'), cursor: 10, hasMore: false, projections: { values: {} }, records: [] }
  app.ws.emit('sf-s2', snapshot)
  await waitFor(() => sendLabel(app) === 'Send')
  app.window.__dshwm.dispatch('session/event', { sessionId: 's2', event: { seq: 11, type: 'turn/start', time: 1, data: {} } })
  await waitFor(() => sendLabel(app) === 'Stop')
  app.ws.emit('sf-s2', snapshot)
  await waitFor(() => sendLabel(app) === 'Send')
  assert.equal(app.document.querySelector('.thinking'), null, 'the idle state drops the thinking placeholder')
  assert.deepEqual(app.errors, [])
})

test('a late session/state reply cannot override a newer turn/end', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app, 's2')
  const baseFetch = app.window.fetch
  let release = null
  app.window.fetch = (url, init) => {
    if (String(url).endsWith('/api/session/state')) {
      return new Promise((resolve) => {
        release = () => resolve({
          ok: true, status: 200, headers: { get: () => null },
          json: async () => ({ result: { ok: true, value: { running: true } } }),
        })
      })
    }
    return baseFetch(url, init)
  }
  app.ws.emit('sf-s2', { type: 'snapshot', header: REAL_SNAPSHOT_HEADER('s2'), cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => release !== null)
  assert.equal(sendLabel(app), 'Send', 'the snapshot starts idle while the state reply is pending')
  app.window.__dshwm.dispatch('session/event', { sessionId: 's2', event: { seq: 11, type: 'turn/start', time: 1, data: {} } })
  await waitFor(() => sendLabel(app) === 'Stop')
  app.window.__dshwm.dispatch('session/event', { sessionId: 's2', event: { seq: 12, type: 'turn/end', time: 2, data: {} } })
  await waitFor(() => sendLabel(app) === 'Send')
  release()
  await sleep(40)
  assert.equal(sendLabel(app), 'Send', 'the stale running:true reply is ignored')
  assert.equal(app.document.querySelector('.thinking'), null)
  assert.deepEqual(app.errors, [])
})

test('api-session/status drives the open chat composer and ignores other sessions', async (t) => {
  const app = createApp({ rpc: { '/api/session/state': () => ({ running: false }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app, 's2')
  app.ws.emit('sf-s2', { type: 'snapshot', header: REAL_SNAPSHOT_HEADER('s2'), cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => sendLabel(app) === 'Send')
  app.ws.emit('ev', { type: 'emit', event: 'api-session/status', args: ['s2', true] })
  await waitFor(() => sendLabel(app) === 'Stop')
  assert.ok(app.document.querySelector('.thinking'))
  app.ws.emit('ev', { type: 'emit', event: 'api-session/status', args: ['s1', false] })
  await sleep(30)
  assert.equal(sendLabel(app), 'Stop', 'another session status leaves the open chat alone')
  app.ws.emit('ev', { type: 'emit', event: 'api-session/status', args: ['s2', false] })
  await waitFor(() => sendLabel(app) === 'Send')
  assert.equal(app.document.querySelector('.thinking'), null)
  assert.deepEqual(app.errors, [])
})

test('a finalized step folds in its reasoning and re-titles the live thinking summary', async (t) => {
  const T0 = 1700000000000
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: true }, cursor: 1, hasMore: false, projections: { values: {} },
    records: [{ event: { seq: 1, type: 'user/message', time: T0, data: { content: 'q', source: { kind: 'user' } } } }] })
  // #48-1：流式 reasoning 先建 live 折叠（「思考中…」），定稿带 reasoning 时改标题并写定正文
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 2, type: 'assistant/chunk', time: T0,
    data: { turn: 1, step: 1, chunk: { index: 0, type: 'reasoning-delta', text: '边想边做' } } } } )
  await waitFor(() => app.document.querySelector('.msg.assistant .reasoning'))
  assert.equal(app.document.querySelector('.msg.assistant .reasoning summary').textContent, 'Thinking…', 'live reasoning uses the live title')
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 3, type: 'assistant/message', time: T0,
    data: { turn: 1, step: 1, message: { content: [{ type: 'reasoning', text: '完整的思考' }, { type: 'text', text: '最终回答' }] } } } } )
  await waitFor(() => app.document.querySelector('.msg.assistant:not(.live) .reasoning'))
  const det = app.document.querySelector('.msg.assistant .reasoning')
  assert.equal(det.querySelector('summary').textContent, 'Thinking', 'the finalized summary leaves the live title')
  assert.equal(det.querySelector('.reasoning-body').textContent, '完整的思考')
  assert.ok(app.document.querySelector('.msg.assistant .md').textContent.includes('最终回答'))
  // 定稿直接带 reasoning、没有 live 阶段：折叠块此处首建
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 5, type: 'assistant/message', time: T0,
    data: { turn: 2, step: 1, message: { content: [{ type: 'reasoning', text: '一步到位的思考' }, { type: 'text', text: '直接定稿' }] } } } } )
  await waitFor(() => app.document.querySelectorAll('.msg.assistant .reasoning').length === 2)
  const second = [...app.document.querySelectorAll('.msg.assistant')].pop()
  assert.equal(second.querySelector('.reasoning-body').textContent, '一步到位的思考', 'a step finalized without a live phase folds reasoning in on first use')
  assert.deepEqual(app.errors, [])
})

test('without the markdown renderer live chunks paint as raw text and reasoning still folds', async (t) => {
  const T0 = 1700000000000
  const app = createApp({ noMarkdown: true })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: true }, cursor: 1, hasMore: false, projections: { values: {} },
    records: [{ event: { seq: 1, type: 'user/message', time: T0, data: { content: 'q', source: { kind: 'user' } } } }] })
  // #48-1：渲染器缺席时的 raw 回退——正文按纯文本上屏并挂 raw 类
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 2, type: 'assistant/chunk', time: T0,
    data: { turn: 1, step: 1, chunk: { index: 0, type: 'text-delta', text: '**raw** 未渲染' } } } } )
  await waitFor(() => app.document.querySelector('.msg.assistant .md') && app.document.querySelector('.msg.assistant .md').classList.contains('raw'))
  const body = app.document.querySelector('.msg.assistant .md')
  assert.equal(body.textContent, '**raw** 未渲染', 'no renderer: the text lands verbatim')
  assert.equal(body.querySelector('strong'), null, 'nothing is parsed')
  // live 态的 reasoning 折叠也在这一步首建
  app.window.__dshwm.dispatch('session/event', { sessionId: 's1', event: { seq: 3, type: 'assistant/chunk', time: T0,
    data: { turn: 1, step: 1, chunk: { index: 0, type: 'reasoning-delta', text: '裸渲染下的思考' } } } } )
  await waitFor(() => app.document.querySelector('.msg.assistant .reasoning'))
  assert.equal(app.document.querySelector('.msg.assistant .reasoning-body').textContent, '裸渲染下的思考')
  assert.equal(app.document.querySelector('.msg.assistant .reasoning summary').textContent, 'Thinking…')
  assert.deepEqual(app.errors, [])
})

test('returning from a deep link with no history falls back to the list after the timeout', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // #48-1：history.back() 不产生 hashchange（无历史可退）→ 250ms 后 replaceState 回列表
  app.window.history.replaceState(null, '', '#/s/s1')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  emitSnapshot(app, msgRecords(1, 2), 's1', 2)
  await waitFor(() => app.document.querySelector('.c-input'))
  app.document.querySelector('.hd .back').click()
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3, 15000)
  assert.ok(app.window.location.hash === '#/' || app.window.location.hash === '', 'the fallback lands on the list route')
  assert.equal(app.document.querySelector('.hd .back'), null, 'the chat header is gone')
  assert.deepEqual(app.errors, [])
})

test('a direct chat hash adopts the snapshot projection title', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // No list row for this id: mirrors a cold #/s/... entry, where state.byId and
  // state.titles have not been populated by session/list.
  app.window.history.replaceState(null, '', '#/s/deep-1')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.ws.sent.some((frame) => frame.streamId === 'sf-deep-1'))
  app.ws.emit('sf-deep-1', {
    type: 'snapshot',
    header: { running: false },
    cursor: 1,
    hasMore: false,
    projections: { values: { title: 'Deep Title' } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.hd h1').textContent === 'Deep Title')
  assert.equal(app.document.querySelector('.hd h1').textContent, 'Deep Title')
  assert.deepEqual(app.errors, [])
})

test('a file-only user message renders as an attachment row', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [{
    event: {
      seq: 1,
      type: 'user/message',
      time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'file', receiptId: 'r1' }] },
    },
  }])
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 1)
  assert.equal(app.document.querySelector('.msg.user').textContent.includes('Attachments'), true)
  assert.equal(app.document.querySelector('.empty-note'), null)
  assert.deepEqual(app.errors, [])
})

test('the jump button re-anchors above a tall composer', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  const composer = app.document.querySelector('.composer')
  const jump = app.document.querySelector('.jump-wrap')
  composer.getBoundingClientRect = () => ({ top: 400, bottom: 600, left: 0, right: 320, width: 320, height: 200 })
  app.window.dispatchEvent(new app.window.Event('resize'))
  await sleep(20)
  const expected = app.document.documentElement.clientHeight - 400 + 8
  assert.equal(jump.style.bottom, expected + 'px')
  assert.notEqual(jump.style.bottom, '102px')
})

test('a failed turn renders its error message in the chat log', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const now = Date.now()
  emitSnapshot(app, [
    {
      event: {
        seq: 1, type: 'user/message', time: now,
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] },
      },
    },
    {
      event: {
        seq: 2, type: 'turn/end', time: now,
        data: {
          turn: 1,
          reason: {
            kind: 'error',
            error: { message: '400: {"message":"data: {\\"error\\":{\\"code\\":\\"data_inspection_failed\\",\\"message\\":\\"Input text data may contain inappropriate content.\\"}}","code":400}' },
          },
        },
      },
    },
  ], 's1', 10)
  const notes = () => [...app.document.querySelectorAll('.chatnote-error')]
  await waitFor(() => notes().length === 1)
  assert.equal(notes()[0].textContent, 'Request failed: 400 Input text data may contain inappropriate content.')
  app.ws.emit('sf-s1', {
    type: 'event',
    event: { seq: 11, type: 'turn/end', time: now, data: { turn: 2, reason: { kind: 'error', error: {} } } },
  })
  await waitFor(() => notes().length === 2)
  assert.equal(notes()[1].textContent, 'Request failed: Unknown error')
  app.ws.emit('sf-s1', {
    type: 'event',
    event: { seq: 12, type: 'turn/end', time: now, data: { turn: 3, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
  })
  await sleep(30)
  assert.equal(notes().length, 2, 'a user-aborted turn is not reported as an error')
  app.ws.emit('sf-s1', {
    type: 'event',
    event: { seq: 13, type: 'turn/end', time: now, data: { turn: 4, reason: { kind: 'error', error: { message: 'This model is temporarily unavailable.' } } } },
  })
  await waitFor(() => notes().length === 3)
  assert.equal(notes()[2].textContent, 'Request failed: This model is temporarily unavailable.')
  assert.deepEqual(app.errors, [])
})
