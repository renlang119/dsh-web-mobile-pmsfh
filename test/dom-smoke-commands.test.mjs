// 斜杠指令：补全弹层与命令路由
import test from 'node:test'
import assert from 'node:assert/strict'
import { sleep, waitFor, createApp, watchToasts, openChat, emitSnapshot, key } from './helpers.mjs'

const CMDS = [
  { definitionId: '@deepseek-ai/dsh-command-compact', name: 'compact', description: 'Compact older conversation history' },
  { definitionId: '@deepseek-ai/dsh-command-goal', name: 'goal', description: 'WRONG DESC (i18n must win)' },
  { name: 'plan', description: 'Enter or leave plan mode', input: { hint: 'on|off', attachments: true } },
]

const cmdsApp = (extra = {}) => createApp(Object.assign({
  rpc: {
    '/api/commands/list': () => CMDS,
    '/api/commands/execute': () => ({ commandId: 'cmd-1', result: { kind: 'success', text: 'compact done' } }),
  },
}, extra))

test('slash popup opens on a leading slash and filters by prefix', async (t) => {
  const app = cmdsApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const input = app.document.querySelector('.c-input')
  assert.equal(app.document.querySelector('.slash-pop').style.display, 'none')
  input.value = '/'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(60)
  assert.equal(app.document.querySelectorAll('.slash-item').length, 3, 'every command is listed for a bare slash')
  assert.equal(app.document.querySelector('.slash-pop').getAttribute('role'), 'listbox')
  assert.ok(app.document.querySelector('.slash-pop').getAttribute('aria-label'), 'the listbox has an accessible name')
  assert.equal(app.document.querySelector('.slash-item').getAttribute('role'), 'option')
  assert.equal(app.document.querySelector('.c-input').getAttribute('aria-activedescendant'), 'slash-item-0')
  // 内建六条走 i18n 官方文案，不显示清单里的英文原文。
  const descs = [...app.document.querySelectorAll('.slash-desc')].map((n) => n.textContent)
  assert.ok(!descs.some((d) => d.includes('WRONG')), 'builtin descriptions come from i18n')
  assert.ok(descs.includes('Set or view the goal for a long-running task'))
  input.value = '/pl'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(60)
  assert.equal(app.document.querySelectorAll('.slash-item').length, 1)
  assert.equal(app.document.querySelector('.slash-name').textContent, '/plan')
  assert.equal(app.document.querySelector('.slash-hint').textContent, 'on|off', 'the input hint is shown')
  // 选中回填：命令名加空格，弹层关闭。
  app.document.querySelector('.slash-item').click()
  await sleep(60)
  assert.equal(input.value, '/plan ')
  assert.equal(app.document.querySelector('.slash-pop').style.display, 'none')
  // 带后续内容的行不再触发（用户已在写参数）。
  input.value = '/plan on'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(60)
  assert.equal(app.document.querySelector('.slash-pop').style.display, 'none')
})

test('enter picks the highlighted item instead of sending while the popup is open', async (t) => {
  const app = cmdsApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const input = app.document.querySelector('.c-input')
  input.value = '/'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(60)
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await sleep(30)
  assert.equal(app.document.querySelectorAll('.slash-item.is-active').length, 1)
  assert.equal(app.document.querySelector('.slash-item.is-active .slash-name').textContent, '/goal')
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await sleep(60)
  assert.equal(input.value, '/goal ', 'enter picks the highlighted command')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/session/prompt')).length, 0, 'nothing is sent')
  // IME 组合期间的回车不选中（与发送守卫同一条规则）。
  input.value = '/'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(60)
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  await sleep(60)
  assert.equal(app.document.querySelector('.slash-pop').style.display, 'block', 'the popup survives an IME enter')
  input.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(60)
  assert.equal(app.document.querySelector('.slash-pop').style.display, 'none', 'escape closes the popup')
})

test('a leading command routes to commands/execute instead of session/prompt', async (t) => {
  const app = cmdsApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const toasts = watchToasts(app)
  const input = app.document.querySelector('.c-input')
  input.value = '/compact'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await sleep(300)
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/execute')))
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/session/prompt')).length, 0, 'the slash line never reaches the model as plain text')
  const call = app.calls.find((c) => c.path.endsWith('/api/commands/execute'))
  assert.equal(call.body.payload.args.line, '/compact')
  assert.equal(call.body.payload.args.agentId, 's1')
  await waitFor(() => toasts.includes('compact done'))
  assert.equal(input.value, '', 'the sent line leaves the composer')
})

test('an unknown slash line falls back to a normal prompt send', async (t) => {
  const app = cmdsApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const input = app.document.querySelector('.c-input')
  input.value = '/nonsense'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/prompt')))
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/commands/execute')).length, 0)
})

test('a command without declared attachments refuses to send with attachments', async (t) => {
  const app = createApp({
    rpc: {
      '/api/commands/list': () => CMDS,
      '/api/fileUploads/upload': () => ({ receiptId: 'rc1' }),
    },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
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
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Add attac')).click()
  await waitFor(() => picker)
  app.document.createElement = realCreate
  Object.defineProperty(picker, 'files', { value: [new app.window.File(['hello'], 'a.txt')] })
  picker.dispatchEvent(new app.window.Event('change'))
  await waitFor(() => app.document.querySelector('.c-chip-x'))
  const input = app.document.querySelector('.c-input')
  input.value = '/compact'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await sleep(120)
  await sleep(120)
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/commands/execute')).length, 0, 'the command is not dispatched')
  assert.ok(toasts.some((x) => x.includes('附件') || x.includes('attachments')), 'the refusal is announced')
  assert.equal(input.value, '/compact', 'the line stays in the composer for a retry')
})

test('a failed commands/list degrades silently: no popup and slash lines send as text', async (t) => {
  const app = createApp({ rpc: { '/api/commands/list': () => ({ __error: 'boom' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const toasts = watchToasts(app)
  const input = app.document.querySelector('.c-input')
  input.value = '/'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(80)
  assert.equal(app.document.querySelector('.slash-pop').style.display, 'none', 'no popup without a catalog')
  input.value = '/compact'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/prompt')))
  assert.deepEqual(toasts, [], 'the catalog failure stays silent')
})

test('a scoped command sharing a builtin name keeps its own description', async (t) => {
  const app = createApp({
    rpc: {
      '/api/commands/list': () => [
        { definitionId: '@deepseek-ai/dsh-command-goal', name: 'goal', description: 'builtin' },
        { name: 'goal', description: 'SCOPED DESC' },
      ],
    },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const input = app.document.querySelector('.c-input')
  input.value = '/'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(80)
  const descs = [...app.document.querySelectorAll('.slash-desc')].map((n) => n.textContent)
  // 内建按 definitionId 套 i18n 文案；同名 scoped 命令显示自己的描述。
  assert.ok(descs.includes('Set or view the goal for a long-running task'), 'the builtin keeps the i18n text')
  assert.ok(descs.includes('SCOPED DESC'), 'the scoped command keeps its own description')
  assert.ok(!descs.some((d) => d === 'builtin'), 'the builtin raw description never leaks')
})

test('a command declaring attachments carries the receipts and error results toast as errors', async (t) => {
  const app = createApp({
    rpc: {
      '/api/commands/list': () => CMDS,
      '/api/fileUploads/upload': () => ({ receiptId: 'rc1' }),
      '/api/commands/execute': (body) => {
        if (body && body.payload && body.payload.args && body.payload.args.line.indexOf('/plan') === 0) {
          return { commandId: 'cmd-2', result: { kind: 'error', text: 'plan rejected' } }
        }
        return { commandId: 'cmd-1', result: { kind: 'success', text: 'ok' } }
      },
    },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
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
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Add attac')).click()
  await waitFor(() => picker)
  app.document.createElement = realCreate
  Object.defineProperty(picker, 'files', { value: [new app.window.File(['hello'], 'a.txt')] })
  picker.dispatchEvent(new app.window.Event('change'))
  await waitFor(() => app.document.querySelector('.c-chip-x'))
  const input = app.document.querySelector('.c-input')
  input.value = '/plan on'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/execute')))
  const call = app.calls.find((c) => c.path.endsWith('/api/commands/execute'))
  assert.deepEqual(call.body.payload.args.submittedAttachments, [{ type: 'file', receiptId: 'rc1' }], 'the declared-attachments command carries the receipt')
  await waitFor(() => toasts.includes('plan rejected'))
  await sleep(40)
  assert.ok(app.document.querySelector('.mtoast').classList.contains('mtoast-error'), 'an error result toasts with the error style')
  assert.equal(input.value, '/plan on', 'the failed command line returns to the composer')
  assert.ok(app.document.querySelector('.c-chip-x'), 'the sent attachment stays selected for a retry')
})

test('a command with a malformed result restores the line to the composer', async (t) => {
  const app = createApp({
    rpc: {
      '/api/commands/list': () => CMDS,
      '/api/commands/execute': () => ({ commandId: 'cmd-1' }),
    },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const toasts = watchToasts(app)
  const input = app.document.querySelector('.c-input')
  input.value = '/compact'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => toasts.includes('Command failed'))
  await sleep(40)
  assert.equal(input.value, '/compact', 'a result without a success kind is not consumed as sent')
})

test('a failed command does not overwrite text typed while the request was in flight', async (t) => {
  const app = createApp({
    rpc: {
      '/api/commands/list': () => CMDS,
      '/api/commands/execute': () => ({ commandId: 'cmd-2', result: { kind: 'error', text: 'plan rejected' } }),
    },
  })
  t.after(() => app.dom.window.close())
  const real = app.window.fetch.bind(app.window)
  let release
  let executeStarted = false
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/commands/execute')) { executeStarted = true; await gate }
    return real(url, init)
  }
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/commands/list')))
  await sleep(120)
  const toasts = watchToasts(app)
  const input = app.document.querySelector('.c-input')
  input.value = '/plan on'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  app.document.querySelector('.c-send').click()
  await waitFor(() => executeStarted)
  input.value = 'new draft'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  release()
  await waitFor(() => toasts.includes('plan rejected'))
  await sleep(40)
  assert.equal(input.value, 'new draft', 'the failed line must not overwrite a newer draft')
})
