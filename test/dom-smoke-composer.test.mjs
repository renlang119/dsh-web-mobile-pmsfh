// 输入区与发送：发送超时、回车与 IME、附件上传、工作区文件下载
import test from 'node:test'
import assert from 'node:assert/strict'
import { sleep, waitFor, SESSIONS, createApp, watchToasts, openChat, emitSnapshot, key, msgRecords } from './helpers.mjs'

/** Upload one small file through the real attach sheet; waits for a settled chip. */
async function uploadSmokeFile(app, name) {
  const realCreate = app.document.createElement.bind(app.document)
  let picker = null
  try {
    app.document.createElement = (tag, ...rest) => {
      const node = realCreate(tag, ...rest)
      if (tag === 'input') { picker = node; node.click = () => {} }
      return node
    }
    app.document.querySelector('.c-attach').click()
    await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
    ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Add attachment')).click()
    await waitFor(() => picker)
  } finally {
    app.document.createElement = realCreate
  }
  Object.defineProperty(picker, 'files', { value: [new app.window.File(['hello'], name)] })
  picker.dispatchEvent(new app.window.Event('change'))
  await waitFor(() => !app.document.querySelector('.c-chip-uploading') && app.document.querySelector('.c-chip .c-chip-x'))
}

test('a hung RPC is cut off at the timeout and the page says so; a timely one is not', async (t) => {
  // 快照建好输入区就会拉模型目录（POST /api/session/modelCatalog）；这一次永不返回。
  const hung = createApp({ rpcHang: ['/api/session/modelCatalog'], longTimerMs: 20 })
  t.after(() => hung.dom.window.close())
  await waitFor(() => hung.document.querySelectorAll('.srow').length === 3)
  await openChat(hung)
  emitSnapshot(hung, [])
  await waitFor(() => hung.document.querySelector('.mtoast.show'))
  assert.equal(hung.document.querySelector('.mtoast').textContent, 'Request timed out, please retry')
  const call = hung.calls.find((c) => c.path.endsWith('/api/session/modelCatalog'))
  assert.ok(call.signal, 'the request carries an abort signal')
  assert.equal(call.signal.aborted, true, 'the fetch was aborted, not just reported')

  // 按时返回的请求把定时器清掉了：同样的压缩时长下不会冒出超时提示。
  const timely = createApp({ longTimerMs: 20 })
  t.after(() => timely.dom.window.close())
  await waitFor(() => timely.document.querySelectorAll('.srow').length === 3)
  await openChat(timely)
  emitSnapshot(timely, [])
  await waitFor(() => timely.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)
  assert.equal(timely.document.querySelector('.mtoast.show'), null)
  assert.equal(timely.calls.find((c) => c.path.endsWith('/api/session/modelCatalog')).signal.aborted, false)
  assert.deepEqual(timely.errors, [])
  // 模型目录的超时与其它调用点一样留一条 console 记录（席位本身仍静默，不弹第二条提示）。
  assert.deepEqual(hung.errors.filter((e) => !String(e).startsWith('[models]')), [])
})

test('an upload waits its own 300 seconds, and its timeout is announced once', async (t) => {
  const timerLog = []
  const app = createApp({ rpcHang: ['/api/fileUploads/upload'], longTimerMs: 20, timerLog })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)
  const toasts = watchToasts(app)

  // pickAndUpload 自建一个 file input 并点开系统选择器：截下这个 input，绕过对话框直接塞文件。
  const realCreate = app.document.createElement.bind(app.document)
  let picker = null
  app.document.createElement = (tag, ...rest) => {
    const n = realCreate(tag, ...rest)
    if (tag === 'input') { picker = n; n.click = () => {} }
    return n
  }
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Add attachment')).click()
  await waitFor(() => picker)
  app.document.createElement = realCreate
  Object.defineProperty(picker, 'files', { value: [new app.window.File(['hello'], 'a.txt')] })
  const timersBefore = timerLog.length
  picker.dispatchEvent(new app.window.Event('change'))

  const upload = () => app.calls.find((c) => c.path.endsWith('/api/fileUploads/upload'))
  await waitFor(() => upload())
  // 上传一启动就在附件行占位（不再只有转瞬即逝的 toast），失败后占位移除。
  const uploadingChip = () => app.document.querySelector('.c-chip-uploading')
  await waitFor(() => uploadingChip() && uploadingChip().textContent.includes('a.txt'))
  assert.ok(upload().signal, 'the upload carries an abort signal')
  // 上传的上限是 300 秒，不是其余一元请求的 60 秒。
  assert.deepEqual(timerLog.slice(timersBefore).filter((ms) => ms >= 60000), [300000])
  await waitFor(() => upload().signal.aborted)
  await sleep(60)
  // 超时提示 rpc() 已弹过，上传的 catch 不再叠一条「上传失败」；占位 chip 已清。
  assert.deepEqual(toasts, ['Request timed out, please retry'])
  assert.equal(uploadingChip(), null, 'the placeholder chip is removed once the upload settles')
  assert.deepEqual(app.errors.filter((e) => !String(e).startsWith('[upload]')), [])
})

test('while an upload is in flight the attach sheet greys out its upload entry, and re-enables it once settled', async (t) => {
  // 上传窗口留 1.5 秒：够在它挂起期间开面板验证置灰，之后超时中止走「结束后恢复」。
  const app = createApp({ rpcHang: ['/api/fileUploads/upload'], longTimerMs: 1500 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)

  const realCreate = app.document.createElement.bind(app.document)
  const pickers = []
  app.document.createElement = (tag, ...rest) => {
    const n = realCreate(tag, ...rest)
    if (tag === 'input') { pickers.push(n); n.click = () => {} }
    return n
  }
  const item = (text) => [...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes(text))
  const uploadCalls = () => app.calls.filter((c) => c.path.endsWith('/api/fileUploads/upload')).length

  app.document.querySelector('.c-attach').click()
  await waitFor(() => item('Add attachment'))
  assert.equal(item('Add attachment').disabled, false)
  item('Add attachment').click()
  await waitFor(() => pickers.length === 1)
  Object.defineProperty(pickers[0], 'files', { value: [new app.window.File(['hello'], 'slow.bin')] })
  pickers[0].dispatchEvent(new app.window.Event('change'))
  await waitFor(() => uploadCalls() === 1 && app.document.querySelector('.c-chip-uploading'))

  // 占位按会话单键存放，一次只传一个：上传进行中再开面板，「上传」入口置灰改口，
  // 点了不再弹第二个系统选择器；「下载」照常可用。
  app.document.querySelector('.c-attach').click()
  await waitFor(() => item('Uploading…'))
  const greyed = item('Uploading…')
  assert.equal(greyed.disabled, true)
  assert.equal(item('Add attachment'), undefined)
  assert.equal(item('Download workspace file').disabled, false)
  greyed.click()
  await sleep(60)
  assert.equal(pickers.length, 1, 'a disabled entry never opens a second picker')
  assert.equal(uploadCalls(), 1, 'so no second upload can take over the placeholder')
  assert.ok(app.document.querySelector('.c-chip-uploading'), 'the in-flight placeholder is untouched')
  app.document.querySelector('.sheet-close').click()

  // 上传结束（这里是超时中止）占位清掉，入口恢复。
  await waitFor(() => !app.document.querySelector('.c-chip-uploading'), 5000)
  app.document.createElement = realCreate
  app.document.querySelector('.c-attach').click()
  await waitFor(() => item('Add attachment'))
  assert.equal(item('Add attachment').disabled, false)
  assert.equal(item('Uploading…'), undefined)
  assert.deepEqual(app.errors.filter((e) => !String(e).startsWith('[upload]')), [])
})

test('a successful upload swaps the placeholder chip for a real attachment', async (t) => {
  const app = createApp({ rpc: { '/api/fileUploads/upload': () => ({ receiptId: 'r1' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await sleep(120)

  const realCreate = app.document.createElement.bind(app.document)
  let picker = null
  app.document.createElement = (tag, ...rest) => {
    const n = realCreate(tag, ...rest)
    if (tag === 'input') { picker = n; n.click = () => {} }
    return n
  }
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Add attachment')).click()
  await waitFor(() => picker)
  app.document.createElement = realCreate
  Object.defineProperty(picker, 'files', { value: [new app.window.File(['hello'], 'b.txt')] })
  picker.dispatchEvent(new app.window.Event('change'))

  const uploadingChip = () => app.document.querySelector('.c-chip-uploading')
  await waitFor(() => uploadingChip() && uploadingChip().textContent.includes('b.txt'))
  const chips = () => [...app.document.querySelectorAll('.attach-row .c-chip, [class*="attach"] .c-chip, .c-chip')]
  await waitFor(() => !uploadingChip() && chips().some((c) => c.textContent.includes('b.txt') && c.querySelector('.c-chip-x')))
  // 正式附件带移除按钮，占位不带（receiptId 未到手时无从移除）。
  assert.ok(chips().find((c) => c.textContent.includes('b.txt') && c.querySelector('.c-chip-x')), 'settled chip is removable')
  assert.deepEqual(app.errors, [])
})

test('a timed-out send is announced once and the text goes back in the composer', async (t) => {
  const app = createApp({ rpcHang: ['/api/session/prompt'], longTimerMs: 20 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)
  const toasts = watchToasts(app)

  const input = app.document.querySelector('.c-input')
  input.value = '发不出去的话'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => app.document.querySelector('.c-send').disabled === false)
  await sleep(60)
  // 超时提示 rpc() 已弹过，发送的 catch 不再叠一条「发送失败」；文字照常放回输入框。
  assert.deepEqual(toasts, ['Request timed out, please retry'])
  assert.equal(input.value, '发不出去的话')
  assert.deepEqual(app.errors.filter((e) => !String(e).startsWith('[prompt]')), [])
})

test('sending clears the draft so a rebuild does not bring it back', async (t) => {
  const app = createApp({ rpc: { '/api/session/prompt': () => ({ ok: true }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  const input = app.document.querySelector('.c-input')
  input.value = '要发的话'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => input.value === '')

  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  assert.equal(app.document.querySelector('.c-input').value, '')
  assert.deepEqual(app.errors, [])
})

test('a failed send puts the text back in the composer', async (t) => {
  const app = createApp({ rpc: { '/api/session/prompt': () => ({ __error: 'boom' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  const input = app.document.querySelector('.c-input')
  input.value = '发不出去的话'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => input.value === '发不出去的话')

  assert.equal(app.document.querySelector('.c-send').disabled, false)
  // 重建后草稿也还在
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  assert.equal(app.document.querySelector('.c-input').value, '发不出去的话')
})

test('file bytes encode to base64 across chunk boundaries', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())

  const small = new app.window.File(['hello world'], 'a.txt')
  const smallB64 = await new Promise((resolve, reject) => {
    app.window.__dshwm.encodeFile(small, resolve, () => reject(new Error('encode failed')))
  })
  assert.equal(smallB64, 'aGVsbG8gd29ybGQ=')

  const bytes = new Uint8Array(100000).fill(65)
  const big = new app.window.File([bytes.buffer], 'big.bin')
  const bigB64 = await new Promise((resolve, reject) => {
    app.window.__dshwm.encodeFile(big, resolve, () => reject(new Error('encode failed')))
  })
  const decoded = Buffer.from(bigB64, 'base64')
  assert.equal(decoded.length, bytes.length)
  assert.equal(decoded[0], 65)
  assert.equal(decoded[bytes.length - 1], 65)
})

test('an oversized workspace file is marked and blocked before any read', async (t) => {
  const LIMIT = 8 * 1024 * 1024
  const app = createApp({ rpc: {
    'workspaceFiles/list': () => ({ entries: [
      { name: 'ok.txt', type: 'file', size: 1024 },
      { name: 'edge.bin', type: 'file', size: LIMIT },
      { name: 'huge.bin', type: 'file', size: LIMIT + 1 },
    ] }),
    'workspaceFiles/readBytes': () => ({ data: btoa('x') }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 3)
  const items = [...app.document.querySelectorAll('.sheet .sheet-item')]
  const item = (name) => items.find((b) => b.textContent.includes(name))
  assert.equal(item('ok.txt').textContent.includes('Over 8 MB'), false, 'a small file carries no limit tag')
  assert.equal(item('edge.bin').textContent.includes('Over 8 MB'), false, 'a file exactly at the 8 MB limit is allowed')
  assert.match(item('huge.bin').textContent, /Over 8 MB/, 'an oversized file is marked in the list')
  const toasts = watchToasts(app)
  item('huge.bin').click()
  await waitFor(() => toasts.length > 0)
  assert.equal(toasts[0], 'File too large to download (8 MB limit)', 'clicking the oversized file explains the limit')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/workspaceFiles/readBytes')).length, 0, 'no full read starts for an oversized file')
  assert.ok(app.document.querySelector('.sheet'), 'the file list stays open after the blocked click')
  assert.deepEqual(app.errors, [])
})

test('downloading a workspace file announces that it started', async (t) => {
  const app = createApp({ rpc: {
    'workspaceFiles/list': () => ({ entries: [{ name: 'a.txt', type: 'file' }] }),
    'workspaceFiles/readBytes': () => ({ __error: 'boom' }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  const toasts = watchToasts(app)

  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => toasts.length > 0)
  assert.equal(toasts[0], 'Download started', 'the click is acknowledged right away')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[download]')), [])
})

test('Enter sends on fine pointers; shift, IME composition and coarse pointers keep the newline', async (t) => {
  const app = createApp({ rpc: { '/api/session/prompt': () => ({}) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)

  const input = app.document.querySelector('.c-input')
  const sent = () => app.calls.filter((c) => c.path.endsWith('/api/session/prompt')).length
  // 桩 matchMedia：jsdom 不求值媒体查询，按查询串给 matches（风格同 reduced-motion 用例）。
  const fine = (on) => {
    app.window.matchMedia = (q) => ({ matches: on && q.includes('pointer: fine'), media: q, addEventListener() {}, removeEventListener() {} })
  }
  fine(true)

  input.value = 'enter sends'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await waitFor(() => sent() === 1)
  assert.equal(input.value, '', 'the composer clears like the send button')

  // Shift+Enter：换行不发。
  input.value = 'not yet'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }))
  await sleep(60)
  assert.equal(sent(), 1, 'Shift+Enter keeps the newline')
  assert.equal(input.value, 'not yet')

  // IME 组合中的 Enter 是选词。
  const ime = new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
  Object.defineProperty(ime, 'isComposing', { value: true })
  input.dispatchEvent(ime)
  await sleep(60)
  assert.equal(sent(), 1, 'Enter inside an IME composition does not send')
  assert.equal(input.value, 'not yet')

  // 触屏（coarse pointer）保持系统换行行为。
  fine(false)
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await sleep(60)
  assert.equal(sent(), 1, 'a coarse pointer keeps Enter as newline')
  assert.equal(input.value, 'not yet')

  // Safari 变体：compositionend 之后才派发 keydown，isComposing 已是 false，
  // 只有 keyCode 229 还带着输入法的痕迹——同样不能发送。
  fine(true)
  const safariIme = new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
  Object.defineProperty(safariIme, 'isComposing', { value: false })
  Object.defineProperty(safariIme, 'keyCode', { value: 229 })
  input.dispatchEvent(safariIme)
  await sleep(60)
  assert.equal(sent(), 1, 'the Safari post-composition Enter (keyCode 229) does not send')
  assert.equal(input.value, 'not yet')
  assert.deepEqual(app.errors, [])
})

test('a download that never answers is cut off at the upload timeout and said so once', async (t) => {
  const app = createApp({
    rpc: { 'workspaceFiles/list': () => ({ entries: [{ name: 'a.txt', type: 'file' }] }) },
    rpcHang: ['/api/workspaceFiles/readBytes'], longTimerMs: 20,
  })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  const toasts = watchToasts(app)
  app.document.querySelector('.sheet .sheet-item').click()
  const call = () => app.calls.find((c) => c.path.endsWith('/api/workspaceFiles/readBytes'))
  await waitFor(() => call() && call().signal.aborted)
  await sleep(60)
  // 开始反馈一次，超时由定时器提示一次；中止后的 catch 不再叠一条。
  assert.deepEqual(toasts, ['Download started', 'Download failed'])
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[download]')), [])
})

test('a failed upload is announced and the pending chip cleared', async (t) => {
  const app = createApp({ rpc: { '/api/fileUploads/upload': () => ({ __error: 'too large' }) } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)
  const toasts = watchToasts(app)
  const realCreate = app.document.createElement.bind(app.document)
  let picker = null
  app.document.createElement = (tag, ...rest) => {
    const n = realCreate(tag, ...rest)
    if (tag === 'input') { picker = n; n.click = () => {} }
    return n
  }
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Add attachment')).click()
  await waitFor(() => picker)
  app.document.createElement = realCreate
  Object.defineProperty(picker, 'files', { value: [new app.window.File(['hello'], 'a.txt')] })
  picker.dispatchEvent(new app.window.Event('change'))
  await waitFor(() => toasts.length === 1)
  assert.deepEqual(toasts, ['Upload failed'])
  assert.equal(app.document.querySelector('.c-chip'), null, 'no attachment chip is left behind')
  assert.equal(app.document.querySelector('.c-chip-uploading, .c-chip.pending'), null)
})

test('a download reply after leaving the session does not pop the file panel on the list', async (t) => {
  const app = createApp({ rpc: { '/api/workspaceFiles/list': () => ({ entries: [{ type: 'file', name: 'a.txt' }] }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  // 闸门挡住 workspaceFiles/list：点了 Download 后回包被扣住
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/workspaceFiles/list')) await gate
    return real(url, init)
  }
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await sleep(40)
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelector('.srow'))
  release()
  await sleep(80)
  assert.equal(app.document.querySelector('.sheet'), null, 'no download panel pops on the list after the user left')
  // 对照：留在会话页时面板正常弹出（闸门移除后重开一次）
  app.window.fetch = real
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => [...app.document.querySelectorAll('.sheet .sheet-item')].some((b) => b.textContent.includes('a.txt')))
})

test('a successful download lands the bytes as a file link and revokes the object url later', async (t) => {
  const app = createApp({ rpc: {
    'workspaceFiles/list': () => ({ entries: [{ name: 'a.txt', type: 'file' }] }),
    'workspaceFiles/readBytes': () => ({ data: btoa('hello file') }),
  } })
  t.after(() => app.dom.window.close())
  // #48-1：成功落盘路径——base64 解码 → Blob → objectURL → a[download] 点击后移除 → 1500ms 后 revoke
  let url = ''
  app.window.URL.createObjectURL = (blob) => { url = 'blob:fake/' + blob.size; return url }
  app.window.URL.revokeObjectURL = (u) => { app.window.__revoked = u }
  app.window.HTMLAnchorElement.prototype.click = function () { app.window.__downloaded = { name: this.download, href: this.href } }
  await openChat(app)
  emitSnapshot(app, msgRecords(1, 2), 's1', 2)
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('a.txt')).click()
  await waitFor(() => app.window.__downloaded)
  assert.equal(app.window.__downloaded.name, 'a.txt', 'the helper link carries the file name')
  assert.equal(app.window.__downloaded.href, url, 'the link points at the object url')
  assert.equal(url, 'blob:fake/10', 'hello file decodes to 10 bytes')
  assert.equal(app.document.querySelector('a[download]'), null, 'the helper link is removed right after the click')
  await waitFor(() => app.window.__revoked === url)
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[download]')), [])
})

test('sending an attachment clears its chip and repaints the send button', async (t) => {
  const app = createApp({ rpc: {
    '/api/fileUploads/upload': () => ({ receiptId: 'r1' }),
    '/api/session/prompt': () => ({}),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  await uploadSmokeFile(app, 'attach-send.txt')
  const send = app.document.querySelector('.c-send')
  assert.equal(send.disabled, false, 'an attachment enables send')
  send.click()
  await waitFor(() => app.calls.some((call) => call.path.endsWith('/api/session/prompt')))
  await waitFor(() => !app.document.querySelector('.c-chip') && send.disabled === true)
  assert.equal(app.document.querySelector('.c-chip'), null)
  assert.equal(send.disabled, true, 'empty composer is disabled after the receipt')
  assert.deepEqual(app.errors, [])
})

test('an attachment added while the prompt is in flight is not discarded', async (t) => {
  const app = createApp({ rpc: {
    '/api/fileUploads/upload': (body) => ({ receiptId: body && body.payload && body.payload.args && body.payload.args.request.name || 'r' }),
    '/api/session/prompt': () => ({}),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  await uploadSmokeFile(app, 'first.txt')
  const realFetch = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/session/prompt')) {
      // Call the real fetch first so the request is recorded, then hold its
      // response until the test has added the second attachment.
      const response = realFetch(url, init)
      await gate
      return response
    }
    return realFetch(url, init)
  }
  app.document.querySelector('.c-send').click()
  await waitFor(() => app.calls.some((call) => call.path.endsWith('/api/session/prompt')))
  await uploadSmokeFile(app, 'second.txt')
  release()
  await waitFor(() => app.document.querySelector('.c-chip') && app.document.querySelector('.c-chip').textContent.includes('second.txt'))
  assert.equal(app.document.querySelector('.c-chip').textContent.includes('first.txt'), false, 'sent chip is removed')
  assert.equal(app.document.querySelector('.c-chip').textContent.includes('second.txt'), true, 'in-flight addition survives')
  assert.deepEqual(app.errors, [])
})

test('removing a settled attachment disables send again', async (t) => {
  const app = createApp({ rpc: { '/api/fileUploads/upload': () => ({ receiptId: 'r1' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  await uploadSmokeFile(app, 'remove.txt')
  app.document.querySelector('.c-chip-x').click()
  await waitFor(() => !app.document.querySelector('.c-chip'))
  assert.equal(app.document.querySelector('.c-send').disabled, true)
  assert.deepEqual(app.errors, [])
})

test('a multipart workspace download reads the attachment part', async (t) => {
  const app = createApp({ rpc: { 'workspaceFiles/list': () => ({ entries: [{ name: 'b.txt', type: 'file' }] }) } })
  t.after(() => app.dom.window.close())
  let downloaded = null
  let url = ''
  app.window.URL.createObjectURL = (blob) => { url = 'blob:multipart/' + blob.size; return url }
  app.window.URL.revokeObjectURL = () => {}
  app.window.HTMLAnchorElement.prototype.click = function () { downloaded = this.download }
  await openChat(app)
  emitSnapshot(app, msgRecords(1, 2), 's1', 2)
  await waitFor(() => app.document.querySelector('.c-attach'))
  const realFetch = app.window.fetch.bind(app.window)
  app.window.fetch = async (path, init) => {
    if (String(path).endsWith('/api/workspaceFiles/readBytes')) {
      return {
        ok: true,
        status: 200,
        headers: { get: (key) => key.toLowerCase() === 'content-type' ? 'multipart/form-data; boundary=x' : null },
        formData: async () => new Map([
          ['metadata', JSON.stringify({ result: { ok: true, value: {} }, attachments: [{ part: 'file' }] })],
          ['file', { arrayBuffer: async () => new Uint8Array([104, 105]).buffer }],
        ]),
      }
    }
    return realFetch(path, init)
  }
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('b.txt')).click()
  await waitFor(() => downloaded === 'b.txt')
  assert.equal(downloaded, 'b.txt')
  assert.equal(url, 'blob:multipart/2')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[download]')), [])
})

test('composer and pending controls expose accessible labels', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  assert.equal(app.document.querySelector('.c-input').getAttribute('aria-label'), 'Message the agent')
  app.window.__dshwm.dispatch('approval/request', { toolName: 'terminal_send', reason: 'label test' }, { clientId: 'c', eventId: 'label-1', agentId: 's1' })
  await waitFor(() => app.document.querySelector('.hd .pending'))
  assert.equal(app.document.querySelector('.hd .pending').textContent, 'Pending 1')
  assert.equal(app.document.querySelector('.hd .pending').getAttribute('aria-label'), 'Pending 1')
})

test('the file panel sends the DSH 0.4 location paths on a new host', async (t) => {
  const seen = []
  const sessions = SESSIONS.map((s) => (s.sessionId === 's1' ? { ...s, cwd: '/w9/proj' } : s))
  const app = createApp({ sessions, rpc: {
    'workspaceFiles/list': (body) => {
      seen.push(body.payload.args)
      return { entries: [{ name: 'a.txt', type: 'file' }] }
    },
    'workspaceFiles/readBytes': (body) => {
      seen.push(body.payload.args)
      return { data: btoa('hello file') }
    },
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  assert.equal(app.document.querySelector('.sheet .sheet-item').textContent, 'a.txt')
  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => seen.length === 2)
  assert.deepEqual(seen[0], { workspaceFileScopeId: 's1', location: { path: '/w9/proj' } })
  assert.deepEqual(seen[1], { workspaceFileScopeId: 's1', location: { path: '/w9/proj/a.txt' }, options: {} })
  assert.deepEqual(app.errors, [])
})

test('the file panel falls back to the legacy path shape on old hosts', async (t) => {
  const seen = []
  const app = createApp({ rpc: {
    'workspaceFiles/list': (body) => {
      const args = body.payload.args
      seen.push(args)
      if (args.location) return { __error: { message: 'args invalid', code: 'gateway/arguments-invalid' } }
      return { entries: [{ name: 'a.txt', type: 'file' }] }
    },
    'workspaceFiles/readBytes': (body) => {
      seen.push(body.payload.args)
      return { data: btoa('legacy') }
    },
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  assert.equal(app.document.querySelector('.sheet .sheet-item').textContent, 'a.txt')
  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => seen.length === 3)
  assert.deepEqual(seen[0], { workspaceFileScopeId: 's1', location: { path: '/w1' } }, 'first try uses the 0.4 location shape')
  assert.deepEqual(seen[1], { workspaceFileScopeId: 's1', path: '.' }, 'an arguments error falls back to the legacy list shape')
  assert.deepEqual(seen[2], { workspaceFileScopeId: 's1', path: 'a.txt', options: {} }, 'the download then keeps the legacy shape')
  assert.deepEqual(app.errors, [])
})
