// 列表页：分组、搜索、置顶、归档、行与工作区菜单、阅读状态绿灯
import test from 'node:test'
import assert from 'node:assert/strict'
import { cssSource, sleep, waitFor, SESSIONS, WORKSPACES, ARCHIVED, createApp, watchToasts, openChat, emitSnapshot, key } from './helpers.mjs'

test('list groups by workspace and hides archived, blank and subagent sessions', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const titles = [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  assert.deepEqual(titles, ['Alpha', 'Beta', 'Loose'])
  assert.equal(app.document.querySelectorAll('.srow .dot.run').length, 0, 'running sessions no longer show a breathing dot')
  assert.equal(app.document.querySelectorAll('.srow .dot.unread').length, 0)

  const groups = [...app.document.querySelectorAll('.ws-group')].map((node) => ({
    name: node.querySelector('.ws-name').textContent,
    rows: node.querySelectorAll('.srow').length,
  }))
  assert.deepEqual(groups, [
    { name: 'W One', rows: 2 },
    { name: 'Empty', rows: 0 },
    { name: 'Ungrouped', rows: 1 },
  ])
  assert.equal(app.document.querySelectorAll('.ws-empty-hint').length, 1)
  assert.equal(app.document.querySelectorAll('.ws-empty-cta').length, 1)
  assert.equal(app.document.querySelectorAll('.ws-group .empty-cta').length, 0, 'an empty group carries a light link, not the first screen\'s primary button')
  assert.deepEqual(app.errors, [])
})

test('an empty workspace path falls back to the localized default name', async (t) => {
  const workspaces = [{ workspaceId: 'w0', title: '', path: '', sessionIds: ['s1'] }]
  const en = createApp({ workspaces })
  t.after(() => en.dom.window.close())
  await waitFor(() => en.document.querySelector('.ws-head'))
  assert.equal(en.document.querySelector('.ws-name').textContent, 'Default workspace')

  const zh = createApp({ storage: { 'dsh-web-mobile-pmsfh:lang': 'zh' }, workspaces })
  t.after(() => zh.dom.window.close())
  await waitFor(() => zh.document.querySelector('.ws-head'))
  assert.equal(zh.document.querySelector('.ws-name').textContent, '默认工作区')
  assert.deepEqual(en.errors, [])
  assert.deepEqual(zh.errors, [])
})

test('side-origin sessions stay out of the list', async (t) => {
  const side = { sessionId: 's-side', updatedAt: 40, blank: false, origin: 'side', parentSessionId: 's1', projections: { values: { title: 'Side fork' } } }
  // 没有 parentSessionId 的 side 是防御面：旧过滤只看 origin !== 'subagent'，
  // 会把它当成顶层会话放出来；新规则按「有任何 origin 就不进列表」收口。
  const orphan = { sessionId: 's-side-orphan', updatedAt: 39, blank: false, origin: 'side', projections: { values: { title: 'Side orphan' } } }
  const app = createApp({ sessions: [...SESSIONS, side, orphan] })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.ok(!app.document.body.textContent.includes('Side fork'))
  assert.ok(!app.document.body.textContent.includes('Side orphan'))
  assert.deepEqual(app.errors, [])
})

test('long press opens the session action sheet', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const row = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Alpha')
  const touch = new app.window.Event('touchstart', { bubbles: true })
  Object.defineProperty(touch, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
  row.dispatchEvent(touch)
  await sleep(560)
  await waitFor(() => app.document.querySelector('.sheet-title'))

  assert.equal(app.document.querySelector('.sheet-title').textContent, 'Session actions')
  const actions = [...app.document.querySelectorAll('.sheet-item')].map((node) => node.textContent)
  assert.ok(actions.some((text) => text.includes('Archive this session')))
  assert.deepEqual(app.errors, [])
})

test('session rows expose an accessible name joining title and time', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const row = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Alpha')
  const label = row.getAttribute('aria-label') || ''
  assert.ok(label.startsWith('Alpha '))
  assert.ok(label.includes('ago'))
  assert.ok(label.includes('running'))
  // #41-2：可见文本（标题 空格 时间一行）与 aria-label 逐字一致——空格文本
  // 节点补在 .t 与 .m 之间，axe 的 label-content-name-mismatch 以此消除。
  assert.equal(row.querySelector('.body').textContent, label)
  // 装饰字形不进读屏树。
  assert.equal(row.querySelector('.go').getAttribute('aria-hidden'), 'true')
  assert.equal(app.document.querySelector('.ws-chev').getAttribute('aria-hidden'), 'true')
  assert.deepEqual(app.errors, [])
})

test('tapping the row menu glyph opens the session sheet without navigating', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const row = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Alpha')
  row.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet-title'))

  assert.equal(app.document.querySelector('.sheet-title').textContent, 'Session actions')
  assert.ok([...app.document.querySelectorAll('.sheet .sheet-item')]
    .some((node) => node.textContent.includes('Archive this session')))
  // 「⋯」拦住冒泡：行的点击仍是进入会话，这里停留在列表页。
  assert.equal(app.window.location.hash, '')
  assert.ok(app.document.querySelector('.srow'), 'still on the list page')
  assert.deepEqual(app.errors, [])
})

test('workspace headers expose a menu glyph for rename and delete; the ungrouped bucket has none', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // W One 与 Empty 是真实工作区，各带一个「⋯」；未分组桶没有可管理的动作。
  const menus = [...app.document.querySelectorAll('.ws-menu')]
  assert.equal(menus.length, 2)
  assert.equal(menus[0].getAttribute('aria-hidden'), 'true')
  // ⋯ 只开管理面板，不能触发组头的折叠点击：aria-expanded 保持展开。
  // 每次都重新查询——折叠会重渲染列表，旧节点引用看不到新状态。
  assert.equal(app.document.querySelector('.ws-head').getAttribute('aria-expanded'), 'true')
  menus[0].click()
  await waitFor(() => app.document.querySelector('.sheet-title'))
  assert.equal(app.document.querySelector('.ws-head').getAttribute('aria-expanded'), 'true')

  const actions = [...app.document.querySelectorAll('.sheet .sheet-item')].map((node) => node.textContent)
  assert.ok(actions.some((text) => text.includes('Rename workspace')))
  assert.ok(actions.some((text) => text.includes('Delete workspace')))
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(app.document.querySelector('.ws-head').getAttribute('aria-expanded'), 'true')
  assert.deepEqual(app.errors, [])
})

test('the list search box filters rows by title, reports empty matches and keeps the input node', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const input = app.document.querySelector('.search-input')
  assert.ok(input, 'the list page has a search input')
  assert.equal(input.getAttribute('aria-label'), 'Search sessions')
  input.focus()
  input.value = 'alp'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 1)
  assert.equal(app.document.querySelector('.srow .t').textContent, 'Alpha')
  // 输入路径只重建列表主体：搜索行节点保持原样，焦点与输入法组词不打断。
  assert.equal(app.document.querySelector('.search-input'), input, 'the input node is reused')
  assert.equal(app.document.activeElement, input)

  input.value = 'zzz'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelector('.search-empty'))
  assert.equal(app.document.querySelectorAll('.srow').length, 0)
  assert.equal(app.document.querySelector('.search-empty').textContent, 'No matching sessions')

  // 清空复原：组结构回到全量，提示行消失。
  input.value = ''
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.ok(!app.document.querySelector('.search-empty'))
  assert.deepEqual(app.errors, [])
})

test('search matches inside folded groups and hides groups without matches', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 先折叠 W One：折叠态的行还在 DOM 里（display:none 隐藏），组头带计数。
  app.document.querySelector('.ws-head').click()
  await waitFor(() => app.document.querySelector('.ws-group.folded'))
  assert.ok(app.document.querySelector('.ws-count'), 'folded header shows the session count')

  // 搜索覆盖折叠：折叠组里的匹配行照样出现，折叠态的计数徽标不渲染；
  // state.collapsed 没被改动，清掉搜索词后回到折叠态。
  const input = app.document.querySelector('.search-input')
  input.value = 'beta'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 1)
  assert.equal(app.document.querySelector('.srow .t').textContent, 'Beta')
  assert.ok(!app.document.querySelector('.ws-group.folded'), 'search overrides the fold')
  assert.ok(!app.document.querySelector('.ws-count'))

  // 零匹配的组整组隐藏：空工作区（Empty）与未分组桶（Loose 不匹配）都不渲染。
  const heads = [...app.document.querySelectorAll('.ws-head')].map((node) => node.textContent)
  assert.equal(heads.length, 1)
  assert.ok(heads[0].includes('W One'))
  assert.ok(!heads.some((text) => text.includes('Empty')))

  input.value = ''
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelector('.ws-group.folded'))
  assert.equal(app.document.querySelectorAll('.srow').length, 3)
  assert.deepEqual(app.errors, [])
})

test('search-mode group header clicks leave the fold preference untouched', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 折叠 W One → 搜索 beta → 搜索态点组头是空操作 → 清空后仍折叠。
  app.document.querySelector('.ws-head').click()
  await waitFor(() => app.document.querySelector('.ws-group.folded'))

  const input = app.document.querySelector('.search-input')
  input.value = 'beta'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 1)
  assert.ok(!app.document.querySelector('.ws-group.folded'), 'search expands folded groups')
  assert.equal(app.document.querySelector('.ws-head').getAttribute('aria-expanded'), 'true')

  // 搜索态的组头点击不改写折叠偏好，也不触发整页重渲染。
  const headBefore = app.document.querySelector('.ws-head')
  headBefore.click()
  assert.equal(app.document.querySelector('.ws-head'), headBefore, 'no re-render in search mode')

  input.value = ''
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await waitFor(() => app.document.querySelector('.ws-group.folded'))
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:collapsed')), ['w1'])
  assert.deepEqual(app.errors, [])
})

test('a background refresh restores the search input focus and selection', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const input = app.document.querySelector('.search-input')
  input.focus()
  input.value = 'alp'
  input.setSelectionRange(1, 2)
  // 后台 mux 活性事件：整页重建后焦点与选区还回搜索框，输入不被打断。
  app.window.__dshwm.dispatch('api-session/activity', null)
  await waitFor(() => {
    const node = app.document.querySelector('.search-input')
    return node && node !== input && app.document.activeElement === node
  }, 3000)
  const rebuilt = app.document.querySelector('.search-input')
  assert.notEqual(rebuilt, input, 'the page was rebuilt by the refresh')
  assert.equal(rebuilt.value, 'alp', 'the typed value survives the rebuild')
  assert.equal(rebuilt.selectionStart, 1, 'the selection start is restored')
  assert.equal(rebuilt.selectionEnd, 2, 'the selection end is restored')
  assert.deepEqual(app.errors, [])
})

test('returning from a chat keeps the search filter', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const input = app.document.querySelector('.search-input')
  input.value = 'alp'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 1)

  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  // 返回列表：搜索词保留，列表继续按它过滤（有意行为，文档与此一致）。
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 1)
  const back = app.document.querySelector('.search-input')
  assert.ok(back, 'the list page has the search row again')
  assert.equal(back.value, 'alp', 'the search query survives the round trip')
  assert.equal(app.document.querySelector('.srow .t').textContent, 'Alpha')
  assert.deepEqual(app.errors, [])
})

test('pinning floats a session above its group, marks the meta line and persists', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 组内原序按最近更新：Alpha(100) 在 Beta(90) 前，Loose 在未分组桶。
  const titles = () => [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  assert.deepEqual(titles(), ['Alpha', 'Beta', 'Loose'])

  // ⋯ 打开 Beta 的会话操作面板 → 置顶项带图标，点击后面板关闭、行浮到组顶。
  const betaRow = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Beta')
  betaRow.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet-title'))
  const pin = [...app.document.querySelectorAll('.sheet .sheet-item')]
    .find((node) => node.textContent.includes('Pin to top'))
  assert.ok(pin, 'the sheet offers a pin item')
  assert.ok(pin.querySelector('svg'))
  assert.equal(pin.querySelector('svg').getAttribute('aria-hidden'), 'true')
  pin.click()
  await waitFor(() => !app.document.querySelector('.sheet'))

  assert.deepEqual(titles(), ['Beta', 'Alpha', 'Loose'])
  const betaRow2 = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Beta')
  assert.ok(betaRow2.querySelector('.m').textContent.includes('Pinned'), 'meta says Pinned')
  assert.ok((betaRow2.getAttribute('aria-label') || '').includes('Pinned'), 'accessible name follows the meta')
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), ['s2'])
  assert.deepEqual(app.errors, [])
})

test('the pin preference loads from storage and unpinning restores the recency order', async (t) => {
  const app = createApp({ storage: { 'dsh-web-mobile-pmsfh:pinned': JSON.stringify(['s2']) } })
  t.after(() => app.dom.window.close())
  // 读档路径：启动时 s2 已置顶，首屏直接浮到组顶。
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const titles = () => [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  assert.deepEqual(titles(), ['Beta', 'Alpha', 'Loose'])

  // 已置顶会话的面板标签是「去顶」，点击复原最近更新序并清掉落盘。
  const betaRow = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Beta')
  betaRow.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet-title'))
  const unpin = [...app.document.querySelectorAll('.sheet .sheet-item')]
    .find((node) => node.textContent.includes('Unpin'))
  assert.ok(unpin, 'a pinned session offers Unpin')
  unpin.click()
  await waitFor(() => !app.document.querySelector('.sheet'))

  await waitFor(() => titles()[0] === 'Alpha')
  assert.deepEqual(titles(), ['Alpha', 'Beta', 'Loose'])
  const betaRow2 = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Beta')
  assert.ok(!betaRow2.querySelector('.m').textContent.includes('Pinned'))
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), [])
  assert.deepEqual(app.errors, [])
})

test('archiving a pinned session clears its pin (mutual exclusion)', async (t) => {
  // 回包整体替换归档集：带上基线里已归档的 s5，避免把它洗回列表。
  const app = createApp({ rpc: { '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s2', 's5'] }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 先置顶 Beta（Beta 浮到组顶、落盘），再从同一个面板归档它。
  const betaRow = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Beta')
  betaRow.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet-title'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')]
    .find((node) => node.textContent.includes('Pin to top')).click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  await waitFor(() => app.document.querySelectorAll('.srow .t')[0].textContent === 'Beta')
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), ['s2'])

  const betaRow2 = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Beta')
  betaRow2.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet-title'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')]
    .find((node) => node.textContent.includes('Archive this session')).click()
  // 归档先过确认框（#34-1），确认后才发 RPC。
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => !app.document.querySelector('.sheet'))

  // 行随归档消失，置顶偏好不留陈旧项。
  await waitFor(() => app.document.querySelectorAll('.srow').length === 2)
  const titles = [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  assert.ok(!titles.includes('Beta'))
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), [])
  assert.deepEqual(app.errors, [])
})

test('a malformed archive response keeps the local archive set', async (t) => {
  const responses = [{}, { archivedSessionIds: 'oops' }]
  const app = createApp({ rpc: { '/api/workspace/archiveSession': () => responses.shift() } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const archiveCalls = () => app.calls.filter((c) => c.path.endsWith('/api/workspace/archiveSession'))
  const archiveBeta = async () => {
    const row = [...app.document.querySelectorAll('.srow')].find((node) => node.querySelector('.t').textContent === 'Beta')
    row.querySelector('.go').click()
    await waitFor(() => app.document.querySelector('.sheet-title'))
    ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((node) => node.textContent.includes('Archive this session')).click()
    await waitFor(() => app.document.querySelector('.cs-confirm'))
    const before = archiveCalls().length
    app.document.querySelector('.cs-confirm .btn-primary').click()
    await waitFor(() => archiveCalls().length > before)
  }
  await archiveBeta()
  await sleep(80)
  assert.equal([...app.document.querySelectorAll('.srow')].some((r) => r.textContent.includes('Archived')), false, 'missing archivedSessionIds keeps the archive set')
  assert.ok([...app.document.querySelectorAll('.srow')].some((r) => r.textContent.includes('Beta')), 'the session stays visible until the host confirms')
  await archiveBeta()
  await sleep(80)
  assert.equal([...app.document.querySelectorAll('.srow')].some((r) => r.textContent.includes('Archived')), false, 'a non-array archivedSessionIds keeps the archive set')
  assert.ok([...app.document.querySelectorAll('.srow')].some((r) => r.textContent.includes('Beta')), 'the second malformed response leaves the list unchanged')
  assert.deepEqual(app.errors, [])
})

test('server archive updates prune stale pins and persist the cleanup', async (t) => {
  // s5 在启动基线里已归档：读档的置顶偏好先被清理陈旧项并落盘（只剩 s2）；
  // 随后服务端 archived 帧再归档 s2（另一台设备归档的），同样清理并落盘。
  const app = createApp({
    storage: { 'dsh-web-mobile-pmsfh:pinned': JSON.stringify(['s2', 's5']) },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), ['s2'])

  const titles = () => [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  app.ws.emit('ws', { type: 'archived', archivedSessionIds: ['s2', 's5'] })
  await waitFor(() => app.document.querySelectorAll('.srow').length === 2)
  assert.ok(!titles().includes('Beta'), 'the newly archived session leaves the list')
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), [])
  assert.deepEqual(app.errors, [])
})

test('the chat page menu pins the open session and the list reflects it', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  app.document.querySelector('.hd button[aria-label="More"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  const rows = [...app.document.querySelectorAll('.sheet .sheet-item')]
  assert.ok(rows[2].textContent.includes('Pin to top'), 'the chat menu pins the open session')
  rows[2].click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(app.window.location.hash, '#/s/s1', 'pinning stays in the chat')

  // 回到列表：置顶已生效——Alpha 本就最新，改验落盘与 meta 标识。
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const alphaRow = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Alpha')
  assert.ok(alphaRow.querySelector('.m').textContent.includes('Pinned'))
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')), ['s1'])
  assert.deepEqual(app.errors, [])
})

test('the session page menu archives the open session and returns to the list', async (t) => {
  const app = createApp({ rpc: { '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s1', 's5'] }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  // 会话页入口读屏名与面板标题是「更多」（面板里含会话操作）；列表页同一
  // 面板仍是「设置」（既有用例守住）。
  const menuBtn = app.document.querySelector('.hd button[aria-label="More"]')
  assert.ok(menuBtn, 'chat header exposes the More entry')
  menuBtn.click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  assert.equal(app.document.querySelector('.sheet').getAttribute('aria-label'), 'More')
  assert.equal(app.document.querySelector('.sheet-title').textContent, 'More')
  // 会话页菜单比列表页多两行会话操作——「置顶」与「归档此会话」，紧挨退
  // 出登录之前；列表页没有当前会话，那一侧仍只有三行（既有用例守住）。
  const rows = [...app.document.querySelectorAll('.sheet .sheet-item')]
  assert.equal(rows.length, 5)
  assert.ok(rows[2].textContent.includes('Pin to top'))
  assert.ok(rows[2].querySelector('svg'))
  assert.equal(rows[2].querySelector('svg').getAttribute('aria-hidden'), 'true')
  assert.ok(rows[3].textContent.includes('Archive this session'))
  assert.ok(rows[3].querySelector('svg'))
  assert.equal(rows[3].querySelector('svg').getAttribute('aria-hidden'), 'true')

  rows[3].click()
  // 归档先过确认框（#34-1）。
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  // 归档的是当前会话：面板关掉后退回列表，Alpha 消失、Beta 与未分组仍在。
  await waitFor(() => app.document.querySelector('.ws-head'), 3000)
  const titles = [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  assert.ok(!titles.includes('Alpha'))
  assert.ok(titles.includes('Beta'))
  assert.ok(titles.includes('Loose'))
  const archive = app.calls.find((c) => c.path.endsWith('/api/workspace/archiveSession'))
  assert.ok(archive, 'the archive RPC went out once')
  assert.equal(archive.body.payload.args.request.sessionId, 's1')
  assert.deepEqual(app.errors, [])
})

test('archiving a deep-linked session replaces the route back to the list without navigating back', async (t) => {
  const app = createApp({ rpc: { '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s1', 's5'] }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // 深链：openChat 用 replaceState 落在 #/s/s1，历史栈里没有应用内上一条。
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))

  // 打桩 history.back：后退会落到应用外的历史条目把页面卸载，归档回列表
  // 必须走同页 replaceState，不能碰它。
  const backs = []
  const nativeBack = app.window.history.back
  app.window.history.back = function () { backs.push(app.window.location.hash) }

  app.document.querySelector('.hd button[aria-label="More"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  const rows = [...app.document.querySelectorAll('.sheet .sheet-item')]
  assert.equal(rows.length, 5)
  rows[3].click()
  // 归档先过确认框（#34-1）。
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => app.document.querySelector('.ws-head'), 3000)
  assert.equal(backs.length, 0, 'archiving must not call history.back')
  assert.equal(app.window.location.hash, '#/')
  const titles = [...app.document.querySelectorAll('.srow .t')].map((node) => node.textContent)
  assert.ok(!titles.includes('Alpha'))
  assert.ok(titles.includes('Beta'))
  assert.ok(titles.includes('Loose'))
  app.window.history.back = nativeBack
  assert.deepEqual(app.errors, [])
})

test('the chat header menu is labelled More before the first snapshot arrives', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // openChat 只等 session/follow 流打开，首帧快照还没发；这时头部 ⋯ 已经
  // 要按会话页播报「更多」，不能等快照到达后整树重渲染才改。
  await openChat(app)
  assert.ok(app.document.querySelector('.hd button[aria-label="More"]'), 'loading chat already labels the menu More')
  assert.equal(app.document.querySelector('.hd button[aria-label="Settings"]'), null)
  assert.deepEqual(app.errors, [])
})

test('archiving asks for confirmation and cancelling sends nothing', async (t) => {
  const app = createApp({ rpc: { '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s2'] }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const pickArchive = () => {
    ;[...app.document.querySelectorAll('.srow')]
      .find((node) => node.querySelector('.t').textContent === 'Beta').querySelector('.go').click()
    return waitFor(() => app.document.querySelector('.sheet-title')).then(() =>
      [...app.document.querySelectorAll('.sheet .sheet-item')]
        .find((node) => node.textContent.includes('Archive this session')).click())
  }

  await pickArchive()
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  assert.match(app.document.querySelector('.cs-confirm-title').textContent, /Archive session\?/)
  // 取消：面板已关、确认框收起，RPC 不发。
  app.document.querySelector('.cs-confirm .btn-ghost').click()
  await waitFor(() => !app.document.querySelector('.cs-confirm'))
  await sleep(40)
  assert.equal(app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')), false, 'cancel sends nothing')

  await pickArchive()
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')))
  assert.deepEqual(app.errors, [])
})

test('session rows and workspace headers open their menu from the keyboard', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const row = app.document.querySelector('.srow')
  assert.equal(row.getAttribute('aria-haspopup'), 'menu')
  row.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }))
  await waitFor(() => app.document.querySelector('.sheet'))
  assert.match(app.document.querySelector('.sheet').textContent, /Archive this session/)
  app.document.querySelector('.sheet-close').click()
  await waitFor(() => !app.document.querySelector('.sheet'))

  const head = app.document.querySelector('.ws-head')
  head.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))
  await waitFor(() => app.document.querySelector('.sheet'))
  assert.match(app.document.querySelector('.sheet').textContent, /Rename workspace/)
  assert.deepEqual(app.errors, [])
})

test('a timed-out archive is announced once, like the upload', async (t) => {
  const app = createApp({ rpcHang: ['/api/workspace/archiveSession'], longTimerMs: 20 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const toasts = watchToasts(app)
  const row = [...app.document.querySelectorAll('.srow')].find((node) => node.querySelector('.t').textContent === 'Beta')
  row.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet-title'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((node) => node.textContent.includes('Archive')).click()
  // 归档先过确认框（#34-1）。
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  const archiveCall = () => app.calls.find((c) => c.path.endsWith('/api/workspace/archiveSession'))
  await waitFor(() => archiveCall() && archiveCall().signal.aborted)
  await sleep(60)
  // 超时提示由 rpc() 统一给出一次；归档自己的「失败」文案不再叠上来。
  assert.deepEqual(toasts, ['Request timed out, please retry'])
  assert.deepEqual(app.errors.filter((e) => !String(e).startsWith('[archive]')), [])
})

test('a corrupted collapse archive is ignored on load, not replayed as group keys', async (t) => {
  const app = createApp({ storage: { 'dsh-web-mobile-pmsfh:collapsed': '"garbage"' } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // 字符串不是数组：若逐字符当成键读进来，下一次保存会把它们一起落盘。
  app.document.querySelector('.ws-head').click()
  await waitFor(() => app.document.querySelector('.ws-group.folded'))
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:collapsed')), ['w1'])
  assert.deepEqual(app.errors, [])
})

test('timestamps, the session count and every remaining label read at 12px, not the old 11px', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 折叠组头出现计数徽标；会话页替换掉列表 DOM，徽标的样式先在列表页取。
  app.document.querySelector('.ws-head').click()
  await waitFor(() => app.document.querySelector('.ws-count'))
  const countPx = app.window.getComputedStyle(app.document.querySelector('.ws-count')).fontSize

  await openChat(app)
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  emitSnapshot(app, [
    { event: { seq: 1, type: 'user/message', time: now - day, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'yesterday' }] } } },
    { event: { seq: 2, type: 'user/message', time: now, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'today' }] } } },
  ])
  await waitFor(() => app.document.querySelectorAll('.msg.user').length === 2)
  await waitFor(() => app.document.querySelector('.tsep'))

  const px = (n) => app.window.getComputedStyle(n).fontSize
  assert.equal(countPx, '12px', 'the session count badge')
  assert.equal(px(app.document.querySelector('.msg.user .mt')), '12px', 'the user message timestamp')
  assert.equal(px(app.document.querySelector('.tsep')), '12px', 'the in-chat time anchor')
  // 三处收尾（连接状态、中止提示、排队徽标）也提到 12px 后，样式表剥掉注释
  // 就不该再有任何 11px 字号——哪天 11px 回潮，这里直接挂红。
  assert.ok(!cssSource.replace(/\/\*[\s\S]*?\*\//g, '').includes('font-size: 11px'),
    'no 11px text remains anywhere in the stylesheet')
  assert.deepEqual(app.errors, [])
})

test('a refreshed list takes the title the server last reported', async (t) => {
  let title = 'Old default title'
  const app = createApp({ rpc: {
    '/api/session/list': () => ({ items: [...SESSIONS, { sessionId: 's9', updatedAt: 999, blank: false, projections: { values: { title } } }] }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 4)
  const rowTitle = () => { const r = [...app.document.querySelectorAll('.srow')].find((x) => x.textContent.includes('title') || x.textContent.includes('Generated')); return r && r.querySelector('.t').textContent }
  // 服务端 added 帧带着当时的标题
  app.ws.emit('ev', { type: 'emit', event: 'api-session/added', args: [{ sessionId: 's9', projections: { values: { title: 'Old default title' } } }] })
  await sleep(750)
  assert.equal(rowTitle(), 'Old default title')
  // 首条消息后服务端生成了新标题；activity 帧触发重拉，session.list 已返回新标题
  title = 'Generated from first message'
  app.ws.emit('ev', { type: 'emit', event: 'api-session/activity', args: [{ sessionId: 's9' }] })
  await sleep(750)
  assert.equal(rowTitle(), 'Generated from first message', 'the stale added-frame title no longer wins over the refreshed projection')
})

test('a session created here keeps its workspace grouping until the server projection takes over', async (t) => {
  let created = null
  const app = createApp({ rpc: {
    '/api/session/list': () => ({ items: [...SESSIONS, ...(created ? [created] : [])] }),
    '/api/session/create': () => { created = { sessionId: 's9', updatedAt: 999, blank: false, projections: { values: { title: 'ZZ New' } } }; return { sessionId: 's9' } },
    '/api/commands/execute': () => ({ commandId: 'cmd-1', result: { kind: 'success' } }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length >= 3)
  const groupOf = (title) => {
    const row = [...app.document.querySelectorAll('.srow')].find((r) => r.textContent.includes(title))
    if (!row) throw new Error('groupOf: no list row matches ' + title)
    const g = row.closest('.ws-group')
    return g ? g.querySelector('.ws-head').textContent.trim() : '(ungrouped)'
  }
  const back = async () => { app.window.history.replaceState(null, '', '#/'); app.window.dispatchEvent(new app.window.Event('hashchange')); await sleep(80) }
  const stale = { type: 'upsert', workspace: { workspaceId: 'w1', title: 'W One', path: '/w1', sessionIds: ['s1', 's2', 's3', 's5'] } }
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-ws'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  app.document.querySelector('.cs-create').click()
  await waitFor(() => app.document.location.hash === '#/s/s9')
  // 服务端工作区投影尚未包含新会话：任何工作区帧都会重建 memberOf
  app.ws.emit('ws', stale)
  await back()
  assert.equal(groupOf('ZZ New'), '›W One⋯', 'the local grouping survives a stale workspace frame')
  // 投影接手后再回退，以服务端为准：登记已随接手移除
  app.ws.emit('ws', { type: 'upsert', workspace: { ...stale.workspace, sessionIds: ['s1', 's2', 's3', 's5', 's9'] } })
  app.ws.emit('ws', stale)
  await sleep(750)
  assert.match(groupOf('ZZ New'), /Ungrouped/, 'once the projection listed it, a later frame without it is the server speaking')
})

test('a removed frame clears the draft of that session', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app, 's2')
  emitSnapshot(app, [], 's2')
  await waitFor(() => app.document.querySelector('.c-input'))
  const input = app.document.querySelector('.c-input')
  input.value = 'draft text'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(30)
  // 对照：没被删的会话草稿留着
  await openChat(app, 's1')
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  app.document.querySelector('.c-input').value = 'kept'
  app.document.querySelector('.c-input').dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(30)
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('ev', { type: 'emit', event: 'api-session/removed', args: ['s2'] })
  await sleep(750)
  await openChat(app, 's2')
  emitSnapshot(app, [], 's2')
  await waitFor(() => app.document.querySelector('.c-input'))
  assert.equal(app.document.querySelector('.c-input').value, '', 'the removed session keeps no draft')
  await openChat(app, 's1')
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  assert.equal(app.document.querySelector('.c-input').value, 'kept', 'other drafts are untouched')
})

test('a removed frame for the open session returns to the list and says so', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-input'))
  const toasts = watchToasts(app)
  app.ws.emit('ev', { type: 'emit', event: 'api-session/removed', args: ['s1'] })
  await waitFor(() => app.document.location.hash === '#/')
  await waitFor(() => app.document.querySelector('.srow'))
  assert.equal(toasts.includes('Session was deleted'), true)
  assert.equal(app.document.querySelector('.chat'), null)
  assert.deepEqual(toasts, ['Session was deleted'])
  // 其它会话被删：留在会话页，不提示
  await openChat(app, 's2')
  emitSnapshot(app, [], 's2')
  await waitFor(() => app.document.querySelector('.c-input'))
  app.ws.emit('ev', { type: 'emit', event: 'api-session/removed', args: ['s3'] })
  await sleep(60)
  assert.equal(app.document.location.hash, '#/s/s2')
  assert.deepEqual(toasts, ['Session was deleted'])
})

test('a failed session list shows the error state and the header refresh recovers', async (t) => {
  let fail = true
  const app = createApp({ rpc: { '/api/session/list': () => (fail ? { __error: 'boom' } : { items: SESSIONS }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.err'))
  assert.match(app.document.querySelector('.err').textContent, /Load failed/)
  assert.equal(app.document.querySelectorAll('.srow').length, 0)
  fail = false
  app.document.querySelector('.hd button[aria-label="Refresh"]').click()
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.equal(app.document.querySelector('.err'), null)
})

test('a failed rename keeps the form and re-enables save', async (t) => {
  const app = createApp({ rpc: { '/api/workspace/rename': () => ({ __error: 'workspace/not-found' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const toasts = watchToasts(app)
  app.document.querySelectorAll('.ws-menu')[0].click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Rename workspace')).click()
  await waitFor(() => app.document.querySelector('.sheet input'))
  const input = app.document.querySelector('.sheet input')
  assert.equal(input.getAttribute('aria-label'), 'Rename workspace')
  input.value = 'Renamed'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  const save = [...app.document.querySelectorAll('.sheet-actions button')].find((b) => !b.textContent.includes('Cancel'))
  save.click()
  await waitFor(() => toasts.length === 1)
  assert.deepEqual(toasts, ['Rename failed'])
  assert.equal(save.disabled, false, 'save is re-enabled for another try')
  assert.ok(app.document.querySelector('.sheet input'), 'the rename form stays')
  assert.equal(app.document.querySelectorAll('.ws-head')[0].textContent.includes('Renamed'), false)
})

test('a failed workspace delete is announced and the group stays', async (t) => {
  const app = createApp({ rpc: { '/api/workspace/delete': () => ({ __error: 'boom' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const toasts = watchToasts(app)
  app.document.querySelectorAll('.ws-menu')[0].click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Delete workspace')).click()
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => toasts.length === 1)
  assert.deepEqual(toasts, ['Delete failed'])
  assert.equal(app.document.querySelectorAll('.ws-head').length, 3, 'the group is still there')
  assert.equal(app.document.querySelector('.cs-confirm'), null)
})

test('a long press on a row re-rendered mid-hold does not open the session sheet', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const row = [...app.document.querySelectorAll('.srow')].find((n) => n.textContent.includes('Alpha'))
  const touch = new app.window.Event('touchstart', { bubbles: true })
  Object.defineProperty(touch, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
  row.dispatchEvent(touch)
  // 计时未到先重渲染：搜索输入即时重建行，旧节点已摘出文档
  await sleep(120)
  const search = app.document.querySelector('.search-input')
  search.value = 'alph'
  search.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  await sleep(560)
  assert.equal(app.document.querySelector('.sheet-title'), null, 'the detached node no longer opens the sheet')
  assert.equal(app.errors.length, 0)
  // 对照：新行上的长按照常工作
  const fresh = [...app.document.querySelectorAll('.srow')].find((n) => n.textContent.includes('Alpha'))
  const touch2 = new app.window.Event('touchstart', { bubbles: true })
  Object.defineProperty(touch2, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
  fresh.dispatchEvent(touch2)
  await sleep(560)
  assert.equal(app.document.querySelector('.sheet-title').textContent, 'Session actions')
})

test('list rows keep a single-line flex layout with a pre-whitespace separator', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const row = app.document.querySelector('.srow')
  const body = row.querySelector('.body')
  const sep = row.querySelector('.t-sep')
  // 分隔是 white-space:pre 的空格 span：flex 容器不渲染纯空白文本节点，
  // 空格必须自己占一个 item 才保得住可见宽度；textContent 关系不变。
  assert.ok(sep, 'the space separator is a .t-sep element')
  assert.equal(sep.textContent, ' ')
  assert.equal(body.textContent, row.getAttribute('aria-label'))
  // 样式表锚点（真实渲染的单行断言在 browser-smoke）：flex+baseline 单行
  // 容器，.t 吃满剩余宽度（不再有 70% 上限魔数），.m 装不下先收缩。
  assert.match(cssSource, /\.srow \.body \{[^}]*display: flex[^}]*align-items: baseline/, '.body is a baseline flex row')
  assert.match(cssSource, /\.srow \.t \{[^}]*flex: 1[^}]*min-width: 0/, '.t fills the rest with ellipsis')
  assert.match(cssSource, /\.srow \.m \{[^}]*flex: 0 1 auto[^}]*min-width: 0[^}]*text-overflow: ellipsis/, '.m shrinks with ellipsis')
  assert.doesNotMatch(cssSource, /\.srow \.t \{[^}]*max-width/, 'no magic max-width on .t')
  assert.match(cssSource, /\.srow \.t-sep \{[^}]*white-space: pre/, 'separator keeps its one-space width')
})

test('malformed workspace arrays do not erase the visible list', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const heads = () => app.document.querySelectorAll('.ws-head').length
  const groupOf = (title) => {
    const row = [...app.document.querySelectorAll('.srow')].find((r) => r.textContent.includes(title))
    const group = row && row.closest('.ws-group')
    return group ? group.querySelector('.ws-head').textContent.trim() : '(none)'
  }
  app.ws.emit('ws', { type: 'baseline', value: { items: 'oops', archivedSessionIds: ARCHIVED } })
  await sleep(80)
  assert.equal(heads(), 3, 'bad items do not clear the workspace list')
  assert.equal(app.document.querySelectorAll('.srow').length, 3)
  app.ws.emit('ws', { type: 'baseline', value: { items: WORKSPACES, archivedSessionIds: 'oops' } })
  await sleep(80)
  assert.equal([...app.document.querySelectorAll('.srow')].some((r) => r.textContent.includes('Archived')), false, 'bad archivedSessionIds keeps the archive set')
  app.ws.emit('ws', { type: 'upsert', workspace: { workspaceId: 'w1', title: 'W One', path: '/w1', sessionIds: 'oops' } })
  await sleep(700)
  assert.match(groupOf('Alpha'), /W One/, 'bad sessionIds keep the old workspace membership')
  app.ws.emit('ws', { type: 'archived', archivedSessionIds: 'oops' })
  await sleep(80)
  assert.equal([...app.document.querySelectorAll('.srow')].some((r) => r.textContent.includes('Archived')), false, 'bad archive set does not unhide archived sessions')
  assert.deepEqual(app.errors, [])
})

test('a workspace remove frame without a workspace id leaves the list intact', async (t) => {
  const app = createApp({ storage: { 'dsh-web-mobile-pmsfh:collapsed': JSON.stringify(['w1', 'ungrouped']) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const groupOf = (title) => {
    const row = [...app.document.querySelectorAll('.srow')].find((r) => r.textContent.includes(title))
    const group = row && row.closest('.ws-group')
    return group ? group.querySelector('.ws-head').textContent.trim() : '(none)'
  }
  const heads = () => app.document.querySelectorAll('.ws-head').length
  assert.equal(heads(), 3)
  // 等启动时的去抖刷新落完，之后再出现 session/list 只能是坏帧触发的。
  await sleep(700)
  const listCalls = () => app.calls.filter((c) => c.path.endsWith('/api/session/list')).length
  const before = listCalls()
  app.ws.emit('ws', { type: 'remove' })
  app.ws.emit('ws', { type: 'remove', workspaceId: '' })
  app.ws.emit('ws', { type: 'remove', workspaceId: 42 })
  await sleep(80)
  assert.deepEqual(JSON.parse(app.window.localStorage.getItem('dsh-web-mobile-pmsfh:collapsed')), ['w1', 'ungrouped'], 'bad remove frames do not prune collapsed workspace keys')
  await sleep(650)
  assert.equal(listCalls(), before, 'bad remove frames are ignored without a list refresh')
  assert.equal(heads(), 3, 'bad remove frames do not clear the workspace list')
  assert.match(groupOf('Alpha'), /W One/, 'the session keeps its workspace group')
  assert.deepEqual(app.errors, [])
})

test('a malformed session list response shows the error state instead of emptying the list', async (t) => {
  const app = createApp({ rpc: { '/api/session/list': () => ({ items: 'oops' }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.err'))
  assert.equal(app.document.querySelector('.err').textContent.includes('Load failed'), true)
  assert.equal(app.document.querySelectorAll('.srow').length, 0)
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[list]')), [])
})

test('removed sessions and workspaces prune local preferences', async (t) => {
  const app = createApp({ storage: {
    'dsh-web-mobile-pmsfh:pinned': JSON.stringify(['s1', 's2']),
    'dsh-web-mobile-pmsfh:collapsed': JSON.stringify(['w1', 'ungrouped']),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.window.__dshwm.dispatch('api-session/removed', ['s1'])
  await waitFor(() => {
    const raw = app.window.localStorage.getItem('dsh-web-mobile-pmsfh:pinned')
    return raw === JSON.stringify(['s2'])
  })
  app.ws.emit('ws', { type: 'remove', workspaceId: 'w1' })
  await waitFor(() => {
    const raw = app.window.localStorage.getItem('dsh-web-mobile-pmsfh:collapsed')
    return raw === JSON.stringify(['ungrouped'])
  })
  assert.deepEqual(app.errors, [])
})

test('a session without updatedAt renders no time meta and no NaN', async (t) => {
  const sessions = [{ sessionId: 'no-time', blank: false, projections: { values: { title: 'No Time' } } }]
  const app = createApp({ sessions })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 1)
  const row = app.document.querySelector('.srow')
  assert.equal(row.querySelector('.m'), null)
  assert.equal(row.getAttribute('aria-label'), 'No Time')
  assert.equal(row.textContent.includes('NaN'), false)
  assert.deepEqual(app.errors, [])
})

// 宿主 sessionStatus/follow 的记录是唯一真值：completedTurn > readTurn 或
// manualUnread 为真即未读；进入会话发 sessionStatus/mark 标读，灯灭。

test('reading state lights the row dot until the session is opened, then host read clears it', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', {
    type: 'baseline',
    items: [
      { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false },
      { sessionId: 's6', completedTurn: 0, failed: false, readTurn: 0, manualUnread: true },
      { sessionId: 's2', completedTurn: 3, failed: false, readTurn: 3, manualUnread: false },
    ],
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 2)
  const rowOf = (title) => [...app.document.querySelectorAll('.srow')].find((r) => r.querySelector('.t').textContent === title)
  assert.ok(rowOf('Alpha').querySelector('.dot.unread'), 'a completion past the read turn lights green')
  assert.ok(rowOf('Loose').querySelector('.dot.unread'), 'a manual unread mark lights green')
  assert.equal(rowOf('Beta').querySelector('.dot.unread'), null)
  assert.equal(app.document.querySelectorAll('.srow .dot.run').length, 0)

  await openChat(app, 's1')
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/sessionStatus/mark')))
  const marks = app.calls.filter((c) => c.path.endsWith('/api/sessionStatus/mark'))
  assert.equal(marks.length, 1)
  assert.deepEqual(marks[0].body.payload.args, { sessionId: 's1', action: { type: 'read', throughTurn: 2 } })

  // 宿主确认已读位置推进；回到列表只剩 Loose 还亮着。
  app.ws.emit('rd', { type: 'changed', state: { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 2, manualUnread: false } })
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.equal(app.document.querySelectorAll('.srow .dot.unread').length, 1)
  assert.ok(rowOf('Loose').querySelector('.dot.unread'))
  assert.deepEqual(app.errors, [])
})

test('a malformed reading changed frame keeps the previous unread record', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', {
    type: 'baseline',
    items: [{ sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false }],
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 1)
  app.ws.emit('rd', { type: 'changed', state: { sessionId: 's1' } })
  await sleep(20)
  assert.ok(app.document.querySelector('.srow[data-sid="s1"] .dot.unread'), 'the invalid frame must not clear the unread state')
  app.ws.emit('rd', {
    type: 'changed',
    state: { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 2, manualUnread: false },
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 0)
  assert.deepEqual(app.errors, [])
})

test('an unread row exposes its state in the accessible name without changing visible text', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', {
    type: 'baseline',
    items: [
      { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false },
      { sessionId: 's2', completedTurn: 3, failed: false, readTurn: 3, manualUnread: false },
    ],
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 1)
  const row = app.document.querySelector('.srow[data-sid="s1"]')
  const visible = row.querySelector('.body').textContent
  assert.equal(row.getAttribute('aria-label'), visible + ' Unread')
  assert.equal(row.querySelector('.body').textContent, visible, 'the visible row text is unchanged')
  app.ws.emit('rd', {
    type: 'changed',
    state: { sessionId: 's1', completedTurn: 2, failed: false, readTurn: 2, manualUnread: false },
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 0)
  assert.equal(row.getAttribute('aria-label'), visible, 'clearing the unread dot removes the suffix')
  assert.deepEqual(app.errors, [])
})

test('a session opened before the reading baseline sends its read mark once the baseline arrives', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app, 's2')
  assert.equal(app.calls.some((c) => c.path.endsWith('/api/sessionStatus/mark')), false)
  app.ws.emit('rd', {
    type: 'baseline',
    items: [{ sessionId: 's2', completedTurn: 4, failed: false, readTurn: 0, manualUnread: false }],
  })
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/sessionStatus/mark')))
  const mark = app.calls.find((c) => c.path.endsWith('/api/sessionStatus/mark'))
  assert.deepEqual(mark.body.payload.args, { sessionId: 's2', action: { type: 'read', throughTurn: 4 } })
  assert.deepEqual(app.errors, [])
})

test('a completion arriving while its session is open is marked read at once', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', { type: 'baseline', items: [] })
  await openChat(app, 's1')
  assert.equal(app.calls.some((c) => c.path.endsWith('/api/sessionStatus/mark')), false, 'nothing to ack before the completion arrives')
  app.ws.emit('rd', {
    type: 'changed',
    state: { sessionId: 's1', completedTurn: 5, failed: true, readTurn: 0, manualUnread: false },
  })
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/sessionStatus/mark')))
  const marks = () => app.calls.filter((c) => c.path.endsWith('/api/sessionStatus/mark'))
  assert.equal(marks().length, 1)
  assert.deepEqual(marks()[0].body.payload.args, { sessionId: 's1', action: { type: 'read', throughTurn: 5 } })
  app.ws.emit('rd', {
    type: 'changed',
    state: { sessionId: 's1', completedTurn: 5, failed: true, readTurn: 5, manualUnread: false },
  })
  await sleep(20)
  assert.equal(marks().length, 1, 'the host ack does not loop another mark')
  assert.deepEqual(app.errors, [])
})

test('a hidden or unfocused page defers marking the open session read', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  let visible = 'hidden'
  let focused = true
  Object.defineProperty(app.document, 'visibilityState', { configurable: true, get: () => visible })
  app.document.hasFocus = () => focused
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', {
    type: 'baseline',
    items: [{ sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false }],
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 1)
  await openChat(app, 's1')
  await sleep(30)
  const marks = () => app.calls.filter((c) => c.path.endsWith('/api/sessionStatus/mark'))
  assert.equal(marks().length, 0, 'opening a hidden page does not mark read')
  visible = 'visible'
  focused = false
  app.document.dispatchEvent(new app.window.Event('visibilitychange'))
  await sleep(30)
  assert.equal(marks().length, 0, 'a visible but unfocused page does not mark read')
  focused = true
  app.window.dispatchEvent(new app.window.Event('focus'))
  await waitFor(() => marks().length === 1)
  assert.deepEqual(marks()[0].body.payload.args, { sessionId: 's1', action: { type: 'read', throughTurn: 2 } })
  assert.deepEqual(app.errors, [])
})

test('a completion arriving while the page is hidden is marked when focus returns', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', { type: 'baseline', items: [] })
  await openChat(app, 's1')
  let visible = 'hidden'
  let focused = true
  Object.defineProperty(app.document, 'visibilityState', { configurable: true, get: () => visible })
  app.document.hasFocus = () => focused
  app.ws.emit('rd', {
    type: 'changed',
    state: { sessionId: 's1', completedTurn: 5, failed: false, readTurn: 0, manualUnread: false },
  })
  await sleep(30)
  const marks = () => app.calls.filter((c) => c.path.endsWith('/api/sessionStatus/mark'))
  assert.equal(marks().length, 0, 'a completion on a hidden page is not acknowledged yet')
  visible = 'visible'
  focused = false
  app.document.dispatchEvent(new app.window.Event('visibilitychange'))
  await sleep(30)
  assert.equal(marks().length, 0, 'focus is still required')
  focused = true
  app.window.dispatchEvent(new app.window.Event('focus'))
  await waitFor(() => marks().length === 1)
  assert.deepEqual(marks()[0].body.payload.args, { sessionId: 's1', action: { type: 'read', throughTurn: 5 } })
  assert.deepEqual(app.errors, [])
})

test('a transient reading stream error keeps the reading state and reopens the stream after reconnect', async (t) => {
  const app = createApp({ reconnectMs: 15 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.emit('rd', {
    type: 'baseline',
    items: [{ sessionId: 's1', completedTurn: 2, failed: false, readTurn: 1, manualUnread: false }],
  })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 1)
  app.ws.onmessage({ data: JSON.stringify({
    type: 'error',
    streamId: 'rd',
    error: { code: 'gateway/service-unavailable', message: 'temporarily unavailable' },
  }) })
  await sleep(20)
  assert.equal(app.document.querySelectorAll('.srow .dot.unread').length, 1, 'unread state survives a transient stream error')
  const sockets = app.window.WebSocket.instances
  sockets[0].close()
  await waitFor(() => sockets.length === 2)
  sockets[1].open()
  const reopened = sockets[1].sent.filter((f) => f.type === 'open' && f.endpoint === 'sessionStatus/follow')
  assert.equal(reopened.length, 1, 'reconnect reopens the reading stream')
  assert.deepEqual(app.errors, [])
})

test('a modern gateway reporting no active reading endpoint downgrades without retrying', async (t) => {
  const app = createApp({ reconnectMs: 15 })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.ws.onmessage({ data: JSON.stringify({
    type: 'error',
    streamId: 'rd',
    error: { code: 'gateway/invocation-unavailable', message: 'no active Remote method exports this endpoint' },
  }) })
  const sockets = app.window.WebSocket.instances
  sockets[0].close()
  await waitFor(() => sockets.length === 2)
  sockets[1].open()
  assert.equal(
    sockets[1].sent.some((f) => f.type === 'open' && f.endpoint === 'sessionStatus/follow'),
    false,
    'a known missing endpoint is not retried on reconnect',
  )
  assert.deepEqual(app.errors, [])
})

test('a host without the reading stream falls back to page-local completion tracking', async (t) => {
  // 其它用例会把共享 SESSIONS 里 s1.running 改成 false；这里要一条初始在跑的。
  const sessions = SESSIONS.map((s) => (s.sessionId === 's1' ? { ...s, running: true } : s))
  const app = createApp({ sessions })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // 0.2.2 没有 sessionStatus/follow：网关回 error 帧，页面退回本地记忆。
  app.ws.onmessage({ data: JSON.stringify({ type: 'error', streamId: 'rd', error: { message: 'unknown endpoint' } }) })
  assert.equal(app.document.querySelectorAll('.srow .dot.unread').length, 0)
  // 状态事件说 s1 跑完了，而人还在列表页 → 本地记未读亮灯。
  app.ws.emit('ev', { type: 'emit', event: 'api-session/status', args: ['s1', false] })
  await waitFor(() => app.document.querySelectorAll('.srow .dot.unread').length === 1)
  assert.ok([...app.document.querySelectorAll('.srow')].find((r) => r.querySelector('.t').textContent === 'Alpha').querySelector('.dot.unread'))

  await openChat(app, 's1')
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.equal(app.document.querySelectorAll('.srow .dot.unread').length, 0, 'opening the session clears the local marker')
  assert.equal(app.calls.some((c) => c.path.endsWith('/api/sessionStatus/mark')), false, 'no host mark on the fallback path')
  assert.deepEqual(app.errors, [])
})
