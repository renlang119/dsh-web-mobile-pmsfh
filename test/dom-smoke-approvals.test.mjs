// 审批与提问弹窗：待处理队列、焦点圈定、超时与失败反馈
import test from 'node:test'
import assert from 'node:assert/strict'
import { sleep, waitFor, createApp, watchToasts, openChat, openChatWithCard, key } from './helpers.mjs'

test('a timed-out approval answer is announced once and stays pending for a retry', async (t) => {
  const app = createApp({ rpcHang: ['/api/$events/result'], longTimerMs: 20 })
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)
  const toasts = watchToasts(app)

  app.window.__dshwm.dispatch(
    'approval/request',
    { toolName: 'terminal_send', reason: 'run the probe', callId: 'c1' },
    { clientId: 'client-1', eventId: 'ap1', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.sheet'))
  await sleep(80)
  app.document.querySelector('.sheet-actions .btn-primary').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  await sleep(60)
  // 超时提示 rpc() 已弹过，应答的 catch 不再叠一条「提交失败」。
  assert.deepEqual(toasts, ['Request timed out, please retry'])
  // 条目留在待处理表：顶栏计数还在，点开能重答。
  assert.equal(app.document.querySelector('.hd .pending').hidden, false)
  assert.deepEqual(app.errors.filter((e) => !String(e).startsWith('[answer]')), [])
})

test('approval modal shows the command, traps focus and answers once', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)

  app.window.__dshwm.dispatch(
    'approval/request',
    { toolName: 'terminal_send', reason: 'run the probe', callId: 'c1' },
    { clientId: 'client-1', eventId: 'ap1', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.sheet'))
  await sleep(80)

  assert.equal(app.document.querySelector('.sheet').getAttribute('aria-label'), 'Approval required')
  assert.equal(app.document.querySelector('.ap-tool').textContent, 'terminal_send')
  assert.equal(app.document.querySelector('.ap-args').textContent, 'echo hi')
  assert.equal(app.document.getElementById('app').inert, true)
  assert.ok(app.document.activeElement.closest('.sheet'))

  app.document.querySelector('.sheet-actions .btn-primary').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  await waitFor(() => app.document.querySelector('.hd .pending').hidden === true)
  const answer = app.calls.find((call) => call.path.includes('$events/result'))
  assert.ok(answer)
  assert.equal(answer.body.payload.args.outcome.kind, 'result')
  // 主按钮是「拒绝」：点主按钮走的已是 rejected 路径。
  assert.equal(answer.body.payload.args.outcome.value, 'rejected')
  assert.equal(app.document.getElementById('app').inert, false)
  assert.equal(app.document.querySelector('.hd .pending').hidden, true)
  assert.deepEqual(app.errors, [])
})

test('approval keeps Deny on the primary button with Allow once as the secondary', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)

  app.window.__dshwm.dispatch(
    'approval/request',
    { toolName: 'terminal_send', reason: 'run the probe', callId: 'c1' },
    { clientId: 'client-1', eventId: 'ap1', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.sheet'))
  await sleep(80)

  const primary = app.document.querySelector('.sheet-actions .btn-primary')
  const ghost = app.document.querySelector('.sheet-actions .btn-ghost')
  assert.equal(primary.textContent, 'Deny')
  assert.equal(ghost.textContent, 'Allow once')

  ghost.click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  await waitFor(() => app.document.querySelector('.hd .pending').hidden === true)
  const answer = app.calls.find((call) => call.path.includes('$events/result'))
  assert.ok(answer)
  assert.equal(answer.body.payload.args.outcome.value, 'allowed-once')
  assert.deepEqual(app.errors, [])
})

test('question modal submits selected answers', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)

  app.window.__dshwm.dispatch(
    'user-questions/request',
    {
      questions: [{
        id: 'q1',
        header: 'Pick',
        question: 'Pick one',
        multiSelect: false,
        options: [{ label: 'A' }, { label: 'B' }],
      }],
    },
    { clientId: 'client-1', eventId: 'q1', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.q-text'))
  assert.equal(app.document.querySelector('.q-text').textContent, 'Pick one')

  const first = app.document.querySelector('.q-opt')
  assert.equal(first.getAttribute('role'), 'radio')
  assert.equal(first.getAttribute('aria-checked'), 'false')
  first.click()
  assert.equal(first.getAttribute('aria-checked'), 'true')
  assert.equal(app.document.querySelectorAll('.q-opt')[1].getAttribute('aria-checked'), 'false')
  app.document.querySelector('.sheet-actions .btn-primary').click()
  await waitFor(() => !app.document.querySelector('.sheet'))

  const answer = app.calls.find((call) => call.path.includes('$events/result'))
  assert.ok(answer)
  assert.deepEqual(answer.body.payload.args.outcome.value.answers[0].selected, ['A'])
  assert.deepEqual(app.errors, [])
})

test('Escape closes the modal and restores background interactivity', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)

  app.window.__dshwm.dispatch(
    'approval/request',
    { toolName: 'terminal_send', reason: 'run the probe', callId: 'c1' },
    { clientId: 'client-1', eventId: 'ap2', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.sheet'))
  await sleep(80)
  assert.equal(app.document.getElementById('app').inert, true)

  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(app.document.getElementById('app').inert, false)
  assert.deepEqual(app.errors, [])
})

test('a failed stop toasts instead of staying silent', async (t) => {
  const app = createApp({ rpc: { 'session/cancel': () => ({ __error: 'boom' }) } })
  t.after(() => app.dom.window.close())
  await openChat(app, 's1')
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: true }, cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => app.document.querySelector('.c-send.stopping svg'))
  const stopBtn = app.document.querySelector('.c-send.stopping')
  const rect = stopBtn.querySelector('rect')
  assert.ok(rect, 'the stop button draws a filled square, not a text glyph')
  assert.ok(!stopBtn.textContent.includes('■'), 'no raw glyph fallback remains')
  // 几何钉死（#34 复审-7）：坐标改错不再放行。
  assert.equal(rect.getAttribute('x'), '7')
  assert.equal(rect.getAttribute('y'), '7')
  assert.equal(rect.getAttribute('width'), '10')
  assert.equal(rect.getAttribute('height'), '10')
  assert.equal(rect.getAttribute('rx'), '1.5')
  const toasts = watchToasts(app)

  app.document.querySelector('.c-send').click()
  await waitFor(() => toasts.length > 0)
  assert.equal(toasts[0], 'Stop failed. Try again.')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[cancel]')), [])
})

test('the question modal disables submit until every optioned question has a pick', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)
  app.window.__dshwm.dispatch(
    'user-questions/request',
    {
      questions: [
        { id: 'q9a', header: 'Pick', question: 'Pick one', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] },
        { id: 'q9b', question: 'Free text only', options: [] },
      ],
    },
    { clientId: 'client-1', eventId: 'q9', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.q-text'))

  const okBtn = app.document.querySelector('.sheet-actions .btn-primary')
  assert.equal(okBtn.disabled, true, 'submit starts disabled while the optioned question has no pick')
  okBtn.click()
  await sleep(20)
  assert.equal(app.calls.filter((c) => c.path.includes('$events/result')).length, 0, 'no answer goes out while disabled')

  app.document.querySelector('.q-opt').click()
  assert.equal(okBtn.disabled, false, 'a pick unlocks submit')
  okBtn.click()
  await waitFor(() => app.calls.some((c) => c.path.includes('$events/result')))
  const answer = app.calls.find((c) => c.path.includes('$events/result'))
  assert.deepEqual(answer.body.payload.args.outcome.value.answers[0].selected, ['A'])
  assert.deepEqual(app.errors, [])
})

test('a non-empty custom answer unlocks submit on optioned questions', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)
  app.window.__dshwm.dispatch(
    'user-questions/request',
    {
      questions: [{
        id: 'q10',
        header: 'Pick',
        question: 'Pick one',
        multiSelect: false,
        options: [{ label: 'A' }, { label: 'B' }],
      }],
    },
    { clientId: 'client-1', eventId: 'q10', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.q-text'))

  const okBtn = app.document.querySelector('.sheet-actions .btn-primary')
  const input = app.document.querySelector('.q-custom')
  assert.equal(input.getAttribute('aria-label'), 'Other (type your own)')
  assert.equal(okBtn.disabled, true, 'starts disabled with no pick and no custom text')

  input.value = 'boot from the rescue image'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  assert.equal(okBtn.disabled, false, 'a non-empty custom answer unlocks submit')

  input.value = '   '
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  assert.equal(okBtn.disabled, true, 'whitespace-only custom text does not unlock submit')

  input.value = 'boot from the rescue image'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  okBtn.click()
  await waitFor(() => app.calls.some((c) => c.path.includes('$events/result')))
  const answer = app.calls.find((c) => c.path.includes('$events/result'))
  assert.deepEqual(answer.body.payload.args.outcome.value.answers[0].selected, [])
  assert.equal(answer.body.payload.args.outcome.value.answers[0].custom, 'boot from the rescue image')
  assert.deepEqual(app.errors, [])
})

test('a failed approval answer stays pending and is announced', async (t) => {
  const app = createApp({ rpc: { '/api/$events/result': () => ({ __error: 'gone' }) } })
  t.after(() => app.dom.window.close())
  await openChatWithCard(app)
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(120)
  const toasts = watchToasts(app)
  app.window.__dshwm.dispatch(
    'approval/request',
    { toolName: 'terminal_send', reason: 'run the probe', callId: 'c1' },
    { clientId: 'client-1', eventId: 'ap1', agentId: 's1' },
  )
  await waitFor(() => app.document.querySelector('.sheet'))
  await sleep(80)
  app.document.querySelector('.sheet-actions .btn-primary').click()
  await waitFor(() => toasts.length === 1)
  assert.deepEqual(toasts, ['Submit failed, please retry'])
  // 条目留在待处理表：顶栏计数还在，点开能重答。
  assert.equal(app.document.querySelector('.hd .pending').hidden, false)
  assert.deepEqual(app.errors.filter((e) => !String(e).startsWith('[answer]')), [])
})

test('pending list shows every unanswered request', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  for (const [id, agentId] of [['e1', 's1'], ['e2', 's2']]) {
    app.window.__dshwm.dispatch(
      'approval/request',
      { toolName: 'terminal_send', reason: id },
      { clientId: 'client-1', eventId: id, agentId },
    )
  }
  await waitFor(() => app.document.querySelector('.hd .pending').textContent.includes('2'))
  app.document.querySelector('.hd .pending').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 2)
  assert.equal(app.document.querySelectorAll('.sheet .sheet-item').length, 2)
  assert.deepEqual(app.errors, [])
})
