// 连接与传输：mux 重连、基线与错误帧、超时反馈、回包乱序、顶栏提示
import test from 'node:test'
import assert from 'node:assert/strict'
import { sleep, waitFor, WORKSPACES, ARCHIVED, createApp, watchToasts, openChat, emitSnapshot } from './helpers.mjs'

test('a failed follow stream offers an in-place retry that reopens the chat', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)

  // 流错误帧：mux 直接回 { type:'error', streamId, error }。
  app.ws.onmessage({ data: JSON.stringify({ type: 'error', streamId: 'sf-s1', error: { message: 'boom' } }) })
  const retry = () => app.document.querySelector('.err .err-retry')
  await waitFor(() => retry() && retry().textContent === 'Retry')
  assert.ok(app.document.querySelector('.err').textContent.includes('Failed to load history'))
  const back = app.document.querySelector('.err .err-back')
  assert.ok(back, 'the error block offers a way back to the list')
  assert.equal(back.textContent, 'Back to sessions')

  const followSent = () => app.ws.sent.filter((f) => f.endpoint === 'session/follow').length
  const before = followSent()
  retry().click()
  // 重试重开会话骨架（loading 态）并重开 follow 流。
  await waitFor(() => followSent() > before)
  assert.ok(app.document.querySelector('.loading'), 'retry shows the loading state again')
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  assert.equal(app.document.querySelector('.err'), null, 'the error block is gone after a successful retry')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[follow]')), [])
})

test('a session that no longer exists says so and offers back to the list', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.onmessage({ data: JSON.stringify({ type: 'error', streamId: 'sf-s1', error: { code: 'session/not-found', message: 'session "s1" not found', details: { sessionId: 's1' } } }) })
  const err = () => app.document.querySelector('.err')
  await waitFor(() => err() && err().textContent.includes('Session not found'))
  assert.ok(err().textContent.includes('may have been deleted'))
  assert.equal(app.document.querySelector('.err .err-retry'), null, 'a gone session offers no pointless retry')
  const back = app.document.querySelector('.err .err-back')
  assert.ok(back && back.textContent === 'Back to sessions')
  back.click()
  await waitFor(() => app.window.location.hash === '#/' && app.document.querySelectorAll('.srow').length === 3)
  assert.deepEqual([...app.document.querySelectorAll('.srow .t')].map((n) => n.textContent), ['Alpha', 'Beta', 'Loose'])
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[follow]')), [])
})

test('a load failure upgrades to the archived notice once the archive set syncs', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.onmessage({ data: JSON.stringify({ type: 'error', streamId: 'sf-s1', error: { message: 'boom' } }) })
  await waitFor(() => app.document.querySelector('.err') && app.document.querySelector('.err').textContent.includes('Failed to load history'))
  assert.ok(app.document.querySelector('.err .err-retry'), 'a generic failure still retries')
  assert.ok(app.document.querySelector('.err .err-back'), 'a generic failure can go back')

  app.ws.emit('ws', { type: 'archived', archivedSessionIds: ['s5', 's1'] })
  await waitFor(() => app.document.querySelector('.err') && app.document.querySelector('.err').textContent.includes('Session archived'))
  assert.ok(app.document.querySelector('.err').textContent.includes('archived on the desktop'))
  assert.equal(app.document.querySelector('.err .err-retry'), null, 'archived sessions drop the retry')
  assert.ok(app.document.querySelector('.err .err-back'))
  assert.ok(app.ws.sent.some((f) => f.type === 'cancel' && f.streamId === 'sf-s1'), 'the failed follow stream is closed')
})

test('opening an archived session from a restored link shows the archived notice without opening a stream', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.window.history.replaceState(null, '', '#/s/s5')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelector('.err'))
  assert.ok(app.document.querySelector('.err').textContent.includes('Session archived'))
  assert.equal(app.document.querySelector('.err .err-retry'), null)
  assert.equal(app.ws.sent.some((f) => f.endpoint === 'session/follow'), false, 'no follow stream for an archived session')
  const back = app.document.querySelector('.err .err-back')
  assert.ok(back && back.textContent === 'Back to sessions')
  back.click()
  await waitFor(() => app.window.location.hash === '#/' && app.document.querySelectorAll('.srow').length === 3)
  assert.deepEqual([...app.document.querySelectorAll('.srow .t')].map((n) => n.textContent), ['Alpha', 'Beta', 'Loose'])
  assert.deepEqual(app.errors, [])
})

test('archiving the open session replaces the loaded conversation with the archived notice', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  app.ws.emit('ws', { type: 'archived', archivedSessionIds: ['s5', 's1'] })
  await waitFor(() => app.document.querySelector('.err') && app.document.querySelector('.err').textContent.includes('Session archived'))
  assert.equal(app.document.querySelector('.c-input'), null, 'the composer is gone')
  assert.equal(app.document.querySelector('.err .err-retry'), null)
  assert.ok(app.document.querySelector('.err .err-back'))
  assert.ok(app.ws.sent.some((f) => f.type === 'cancel' && f.streamId === 'sf-s1'), 'the open follow stream is closed')

  // 在途快照/事件帧不得把已归档会话的内容画回来。
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: false }, cursor: 11, hasMore: false, projections: { values: {} }, records: [] })
  assert.equal(app.document.querySelector('.c-input'), null)
  assert.ok(app.document.querySelector('.err').textContent.includes('Session archived'))

  app.document.querySelector('.err .err-back').click()
  await waitFor(() => app.window.location.hash === '#/' && app.document.querySelectorAll('.srow').length === 2)
  assert.deepEqual([...app.document.querySelectorAll('.srow .t')].map((n) => n.textContent), ['Beta', 'Loose'], 'the archived session stays out of the list')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[follow]')), [])
})

test('a failed "load older" toasts, restores the button and stays retryable', async (t) => {
  let pageCalls = 0
  const app = createApp({ rpc: { '/api/session/events': () => { pageCalls++; return { __error: 'boom' } } } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // hasMore:true + cursor 才会渲染「加载更早」按钮（emitSnapshot 写死 hasMore:false，这里手动发）。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: true,
    projections: { values: {} },
    records: [{ event: { type: 'message', seq: 8, data: { role: 'user', content: 'hi' } } }],
  })
  await waitFor(() => app.document.querySelector('.older'))

  const toasts = watchToasts(app)
  const older = () => app.document.querySelector('.older')
  older().click()
  await waitFor(() => toasts.includes('Failed to load history'))
  // 按钮立刻恢复文案与可点状态：不卡「加载中…」，再点一次发出第二次分页请求。
  await waitFor(() => older().textContent === 'Load older messages')
  older().click()
  await waitFor(() => pageCalls === 2)
  assert.deepEqual(toasts, ['Failed to load history'], 'each failure announces once')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[older]')), [])
})

test('a reconnect baseline frame restores the search input focus and selection', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const input = app.document.querySelector('.search-input')
  input.focus()
  input.value = 'alp'
  input.setSelectionRange(1, 2)
  // 重连重基线：baseline 帧在列表页直渲染（不经 loadList），与后台刷新
  // 共用焦点保护——重连时正在输入不被打断。
  app.ws.emit('ws', { type: 'baseline', value: { items: WORKSPACES, archivedSessionIds: ARCHIVED } })
  await waitFor(() => {
    const node = app.document.querySelector('.search-input')
    return node && node !== input && app.document.activeElement === node
  }, 3000)
  const rebuilt = app.document.querySelector('.search-input')
  assert.notEqual(rebuilt, input, 'the page was rebuilt by the baseline frame')
  assert.equal(rebuilt.value, 'alp', 'the typed value survives the rebuild')
  assert.equal(rebuilt.selectionStart, 1, 'the selection start is restored')
  assert.equal(rebuilt.selectionEnd, 2, 'the selection end is restored')
  assert.deepEqual(app.errors, [])
})

test('a reconnect snapshot keeps the composer draft', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  const input = app.document.querySelector('.c-input')
  input.value = '半截草稿'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))

  // 重连：同一条 follow 流重发快照，整棵树重建
  emitSnapshot(app, [{
    event: {
      seq: 1, type: 'user/message', time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] },
    },
  }])
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 1)

  assert.equal(app.document.querySelector('.c-input').value, '半截草稿')
  assert.equal(app.document.querySelector('.c-send').disabled, false)
  assert.deepEqual(app.errors, [])
})

test('a 401 inside a session returns to login with the session hash in next', async (t) => {
  const app = createApp({ rpc: {
    'workspaceFiles/list': () => ({ entries: [{ name: 'a.txt', type: 'file' }] }),
    'workspaceFiles/readBytes': () => ({ __status: 401 }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  const realEncode = app.window.encodeURIComponent
  const targets = []
  app.window.encodeURIComponent = (value) => {
    if (typeof value === 'string' && value.startsWith('/dsh-web-mobile-pmsfh/')) targets.push(value)
    return realEncode(value)
  }
  t.after(() => { app.window.encodeURIComponent = realEncode })
  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => targets.length > 0)
  assert.deepEqual(targets, ['/dsh-web-mobile-pmsfh/#/s/s1'], 'an expired session login keeps the current session deep link')
})

test('only auth-gate polls the auth status endpoint after a dropped socket', async (t) => {
  const gated = createApp()
  t.after(() => gated.dom.window.close())
  await waitFor(() => gated.document.querySelectorAll('.srow').length === 3)
  gated.ws.onclose({})
  await waitFor(() => gated.calls.some((c) => c.path.endsWith('/auth/status')))

  const other = createApp({ gate: 'dsh-login' })
  t.after(() => other.dom.window.close())
  await waitFor(() => other.document.querySelectorAll('.srow').length === 3)
  const before = other.calls.length
  other.ws.onclose({})
  await sleep(50)
  assert.equal(other.calls.slice(before).some((c) => c.path.includes('/auth/status')), false)
})

test('a malformed session hash falls back to the list instead of stalling the router', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // %E0%A4%A 是截断的 UTF-8 序列，decodeURIComponent 对它抛 URIError。
  app.window.location.hash = '#/s/%E0%A4%A'
  await sleep(80)
  assert.equal(app.window.location.hash, '#/', 'the bad hash is replaced by the list route')
  assert.ok(app.document.querySelector('.search-input'), 'the list is rendered')
  assert.equal(app.document.querySelector('.chat'), null)
  assert.deepEqual(app.errors, [])
})

// 重连链路此前在 jsdom 下零覆盖：FakeWebSocket 只能 emit，退避与红灯判定又读真实
// 时钟。现在 ws.close() / error() 走断线，opts.reconnectMs 把退避（800ms 起）与
// 红灯定时器缩短，opts.mockNow + app.tick() 推进 Date.now（红灯判定读它）。

test('a dropped mux socket reconnects with backoff and reopens every stream', async (t) => {
  const timerLog = []
  const app = createApp({ reconnectMs: 15, timerLog })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const sockets = () => app.window.WebSocket.instances
  const conn = () => app.document.querySelector('.conn')
  assert.equal(sockets().length, 1)
  assert.equal(conn().hidden, true, 'connected shows no indicator')
  assert.equal(conn().textContent, '')
  await openChat(app)
  const old = sockets()[0]
  const sentBefore = old.sent.length
  old.close()
  assert.match(conn().className, /\bwait\b/)
  assert.equal(conn().hidden, false, 'a dropped connection shows the text pill')
  assert.equal(conn().textContent, 'Reconnecting')
  await waitFor(() => sockets().length === 2)
  const fresh = sockets()[1]
  assert.equal(fresh.sent.length, 0, 'nothing is sent before onopen')
  fresh.open()
  assert.equal(conn().hidden, true, 'the pill clears once connected again')
  assert.deepEqual(fresh.sent.filter((f) => f.type === 'open').map((f) => f.endpoint).sort(), ['$events', 'session/follow', 'sessionStatus/follow', 'workspace/follow'])
  assert.equal(old.sent.length, sentBefore, 'the superseded socket sends nothing')
  // 快照重基线落在新 socket 上
  fresh.emit('sf-s1', { type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await sleep(30)
  assert.ok(app.document.querySelector('.chat'))
  // 连接保持健康（按测试缩时的健康时长）后清零退避计数：再断一次首次退避回到
  // 800（连续短命失败才递增，见下一条用例）。红灯 10 秒与目录 60 秒的定时器不在其列。
  fresh.close()
  await waitFor(() => sockets().length === 3)
  const backoffs = timerLog.filter((ms) => ms === 800 || ms === 1280)
  assert.deepEqual(backoffs, [800, 800])
})

test('coming back online reconnects at once and resets the backoff', async (t) => {
  const timerLog = []
  const app = createApp({ reconnectMs: 15, timerLog })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const sockets = () => app.window.WebSocket.instances
  const conn = () => app.document.querySelector('.conn')
  sockets()[0].close()
  await waitFor(() => sockets().length === 2)
  sockets()[1].close() // 第一次重连失败：退避计数与失败次数都往上走
  const n = sockets().length
  app.window.dispatchEvent(new app.window.Event('online'))
  assert.equal(sockets().length, n + 1, 'online reconnects immediately, not after the backoff')
  await sleep(40)
  assert.equal(sockets().length, n + 1, 'the scheduled retry is cancelled, no extra socket')
  const fresh = sockets()[n]
  fresh.open()
  assert.equal(conn().hidden, true, 'online reconnect hides the pill once connected')
  // 800 → 1280 是连续失败的递增；online 清零后首次退避回到 800
  fresh.close()
  await waitFor(() => sockets().length === n + 2)
  const backoffs = timerLog.filter((ms) => ms === 800 || ms === 1280 || ms === 2048)
  assert.deepEqual(backoffs, [800, 1280, 800])
})

test('frames and late events from a superseded socket are ignored', async (t) => {
  const app = createApp({ reconnectMs: 15 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const sockets = () => app.window.WebSocket.instances
  const heads = () => app.document.querySelectorAll('.ws-head').length
  assert.equal(heads(), 3, 'two workspaces plus the Ungrouped bucket')
  const old = sockets()[0]
  old.close()
  await waitFor(() => sockets().length === 2)
  const fresh = sockets()[1]
  fresh.open()
  const sentBefore = fresh.sent.length
  const oldSent = old.sent.length
  // 旧 socket 迟到的 open：不重开流、不碰连接灯
  old.open()
  assert.equal(fresh.sent.length, sentBefore)
  assert.equal(old.sent.length, oldSent)
  // 旧 socket 上的帧：不渲染
  old.emit('ws', { type: 'baseline', value: { items: [], archivedSessionIds: [] } })
  await sleep(40)
  assert.equal(heads(), 3)
  // 同一帧走新 socket：生效（只剩 W One 与未分组桶）
  fresh.emit('ws', { type: 'baseline', value: { items: [WORKSPACES[0]], archivedSessionIds: [] } })
  await sleep(40)
  assert.equal(heads(), 2)
})

test('two failed reconnects ten seconds after the drop turn the light red', async (t) => {
  const app = createApp({ reconnectMs: 15, mockNow: true })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const sockets = () => app.window.WebSocket.instances
  const conn = () => app.document.querySelector('.conn')
  sockets()[0].close()
  await waitFor(() => sockets().length === 2)
  sockets()[1].close() // 第二次失败：次数够了，但断开还不满 10 秒
  await sleep(40)
  assert.match(conn().className, /\bwait\b/, 'still connecting inside the ten-second window')
  assert.equal(conn().textContent, 'Reconnecting')
  app.tick(10001)
  sockets()[2].close()
  await waitFor(() => /\bbad\b/.test(conn().className))
  assert.equal(conn().textContent, 'Disconnected')
})

test('a reply whose body never finishes is cut off at the timeout and said once', async (t) => {
  const app = createApp({ longTimerMs: 20 })
  t.after(() => app.dom.window.close())
  const real = app.window.fetch.bind(app.window)
  let bodyStarted = 0
  app.window.fetch = async (url, init) => {
    if (!String(url).endsWith('/api/workspaceFiles/list')) return real(url, init)
    // 响应头立刻到，body 一直不结束，直到被中止
    return {
      ok: true, status: 200, headers: { get: () => null },
      json: () => new Promise((_, reject) => { bodyStarted++; init.signal.addEventListener('abort', () => reject(new app.window.DOMException('aborted', 'AbortError'))) }),
    }
  }
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  const toasts = watchToasts(app)
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  assert.match(app.document.querySelector('.sheet').textContent, /Loading|加载中/, 'the file panel shows a loading state first')
  await waitFor(() => bodyStarted === 1)
  await sleep(80)
  assert.deepEqual(toasts, ['Request timed out, please retry'], 'the body-stage abort carries the timeout marker: one toast, no second one from the catch')
  // 文件列表现在先开 loading 面板；失败保留错误与重试，而不是静默关掉。
  const sheet = app.document.querySelector('.sheet')
  assert.ok(sheet, 'the loading sheet stays for the failure')
  assert.match(sheet.textContent, /Download failed|下载失败/)
  assert.ok(sheet.querySelector('.model-err-retry'), 'the failure offers retry')
})

test('malformed workspace and snapshot frames are ignored instead of throwing', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const errors = []
  app.window.addEventListener('error', (e) => errors.push(e.message))
  const groupOf = (title) => {
    const row = [...app.document.querySelectorAll('.srow')].find((r) => r.textContent.includes(title))
    const g = row && row.closest('.ws-group')
    return g ? g.querySelector('.ws-head').textContent.trim() : '(none)'
  }
  const send = (value) => app.ws.emit('ws', value)
  send({ type: 'order' })
  send({ type: 'order', workspaceIds: 'w1' })
  // 缺 workspaceId 但带着别人的会话：推入即幽灵组，重建归属时会把 s1 的映射覆盖成 undefined
  send({ type: 'upsert', workspace: { title: 'no id', sessionIds: ['s1'] } })
  send({ type: 'upsert' })
  await sleep(750)
  assert.deepEqual(errors, [])
  assert.equal(app.document.querySelectorAll('.ws-head').length, 3, 'no ghost group for a workspace without an id')
  assert.match(groupOf('Alpha'), /W One/, 's1 keeps its grouping')
  await openChat(app)
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: false }, cursor: 5, hasMore: false, projections: { values: {} }, records: 'oops' })
  await sleep(40)
  assert.deepEqual(errors, [])
  assert.equal(app.document.querySelectorAll('.msg').length, 0)
  // records 非数组按空处理后 chat.events 仍是数组：后续实时事件要能落进去并渲染
  app.ws.emit('sf-s1', { type: 'event', event: { seq: 6, type: 'assistant/message', time: 1, data: { turn: 1, step: 1, message: { content: [{ type: 'text', text: 'after the malformed snapshot' }] } } } })
  await waitFor(() => app.document.querySelectorAll('.msg').length === 1)
  assert.deepEqual(errors, [])
})

test('a null baseline keeps the known workspaces while an empty one clears them', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const heads = () => app.document.querySelectorAll('.ws-head').length
  const titles = () => [...app.document.querySelectorAll('.srow')].map((r) => r.textContent)
  assert.equal(heads(), 3)
  app.ws.emit('ws', { type: 'baseline', value: null })
  await sleep(40)
  assert.equal(heads(), 3, 'a missing baseline is a contract breach, not "no workspaces"')
  assert.equal(titles().filter((x) => x.includes('Archived')).length, 0, 'the archive set was kept too')
  app.ws.emit('ws', { type: 'baseline', value: { items: [], archivedSessionIds: [] } })
  await sleep(40)
  assert.equal(heads(), 1, 'an empty baseline is a legitimate state and applies: only the Ungrouped bucket is left')
  assert.equal(titles().filter((x) => x.includes('Archived')).length, 1)
})

test('an error frame on workspace/follow warns once and reopens the stream once', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const warns = []
  const realWarn = app.window.console.warn
  app.window.console.warn = (...a) => { warns.push(a.map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')) }
  t.after(() => { app.window.console.warn = realWarn })
  const raw = (frame) => app.ws.onmessage({ data: JSON.stringify(frame) })
  const opens = () => app.ws.sent.filter((f) => f.type === 'open' && f.endpoint === 'workspace/follow').length
  const n = opens()
  raw({ type: 'error', streamId: 'ws', error: { code: 'workspace/denied', message: 'denied' } })
  assert.equal(opens(), n + 1, 'workspace/follow is reopened once')
  raw({ type: 'error', streamId: 'ws', error: { message: 'denied again' } })
  assert.equal(opens(), n + 1, 'a second failure does not loop')
  assert.equal(warns.filter((w) => w.includes('ws')).length, 1, 'warned once per stream')
  raw({ type: 'error', streamId: 'ev', error: { message: 'denied' } })
  assert.equal(opens(), n + 1, '$events is not reopened')
  assert.equal(warns.length, 2)
  assert.match(warns[0], /workspace\/denied/)
})

test('a chat follow snapshot requests the smaller tail window', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const frame = app.ws.sent.find((f) => f.type === 'open' && f.endpoint === 'session/follow')
  assert.ok(frame, 'follow stream opened')
  assert.deepEqual(frame.payload.args.request.address, { kind: 'session', sessionId: 's1' })
  assert.equal(frame.payload.args.request.maxMessages, 20, 'only the recent tail is requested up front')
})

test('the mux sends protocol-valid keepalive frames and stops after close', async (t) => {
  const app = createApp({ reconnectMs: 15 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.ws.sent.some((f) => f.type === 'cancel' && f.streamId === '__mobile_keepalive'))
  const hb = app.ws.sent.find((f) => f.type === 'cancel' && f.streamId === '__mobile_keepalive')
  assert.deepEqual(Object.keys(hb).sort(), ['streamId', 'type'])
  app.ws.close()
  const count = app.ws.sent.length
  await sleep(60)
  assert.equal(app.ws.sent.length, count, 'the replaced socket sends no keepalive')
})

test('a short-lived reconnect keeps the backoff; a healthy connection resets it', async (t) => {
  const timerLog = []
  const app = createApp({ reconnectMs: 25, timerLog })
  t.after(() => app.dom.window.close())
  const sockets = () => app.window.WebSocket.instances
  const backoffs = () => timerLog.filter((ms) => ms === 800 || ms === 1280 || ms === 2048)
  sockets()[0].close()
  await waitFor(() => sockets().length === 2)
  sockets()[1].open()
  sockets()[1].close()
  await waitFor(() => sockets().length === 3)
  assert.deepEqual(backoffs(), [800, 1280], 'a connection that dies at once does not reset the backoff')
  sockets()[2].open()
  await sleep(80)
  sockets()[2].close()
  await waitFor(() => sockets().length === 4)
  assert.deepEqual(backoffs(), [800, 1280, 800], 'a connection that stayed healthy resets the backoff')
})

test('an identical reconnect snapshot keeps the existing chat DOM', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const records = [{
    event: {
      seq: 1, type: 'user/message', time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] },
    },
  }]
  emitSnapshot(app, records, 's1', 10)
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 1)
  const chatNode = app.document.querySelector('.chat')
  const msgNode = app.document.querySelector('.msg.user')
  emitSnapshot(app, records, 's1', 10)
  await sleep(40)
  assert.equal(app.document.querySelector('.chat'), chatNode, 'same snapshot does not rebuild the chat tree')
  assert.equal(app.document.querySelector('.msg.user'), msgNode)
  emitSnapshot(app, records, 's1', 11)
  await waitFor(() => app.document.querySelector('.msg.user') !== msgNode)
  assert.notEqual(app.document.querySelector('.chat'), chatNode, 'a different snapshot still rebuilds')
  assert.deepEqual(app.errors, [])
})

test('a same-snapshot reconnect refreshes the model seat when projections change', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const records = [{
    event: {
      seq: 1, type: 'user/message', time: Date.now(),
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] },
    },
  }]
  const frame = (model) => ({
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'p', model } } } },
    records,
  })
  app.ws.emit('sf-s1', frame('m1'))
  await waitFor(() => app.document.querySelector('.hd .hd-model') && app.document.querySelector('.hd .hd-model').textContent === 'm1')
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(40)
  const chatNode = app.document.querySelector('.chat')
  app.ws.emit('sf-s1', frame('m2'))
  await sleep(60)
  assert.equal(app.document.querySelector('.chat'), chatNode, 'same snapshot still avoids a full rebuild')
  assert.equal(app.document.querySelector('.hd .hd-model').textContent, 'm2', 'the seat follows the new projection')
  assert.deepEqual(app.errors, [])
})

test('a same-snapshot reconnect repaints the composer when header running changes', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  const frame = (running) => ({
    type: 'snapshot', header: { running }, cursor: 10, hasMore: false,
    projections: { values: {} }, records: [],
  })
  app.ws.emit('sf-s1', frame(false))
  await waitFor(() => app.document.querySelector('.c-send') && !app.document.querySelector('.c-send.stopping'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(40)
  const chatNode = app.document.querySelector('.chat')
  app.ws.emit('sf-s1', frame(true))
  await sleep(60)
  assert.equal(app.document.querySelector('.chat'), chatNode, 'same snapshot still avoids a full rebuild')
  assert.ok(app.document.querySelector('.c-send.stopping'), 'the stop button follows the changed running header')
  assert.deepEqual(app.errors, [])
})

test('the header stays quiet on first load and only says Connecting after the first failure', async (t) => {
  const app = createApp({ manualOpen: true, reconnectMs: 15 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.conn'))
  const conn = () => app.document.querySelector('.conn')
  assert.equal(conn().hidden, true, 'the initial connecting state shows nothing')
  assert.equal(conn().textContent, '')
  app.ws.close()
  await waitFor(() => conn().hidden === false)
  assert.match(conn().className, /\bwait\b/)
  assert.equal(conn().textContent, 'Connecting', 'never connected yet, so it is Connecting rather than Reconnecting')
  assert.deepEqual(app.errors, [])
})
