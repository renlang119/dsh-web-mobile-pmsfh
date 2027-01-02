// 面板：新建会话与工作区、模型与推理等级、设置与字号语言、登录门登出、布局与弹层壳
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { html, cssSource, sleep, waitFor, createApp, watchToasts, openChat, emitSnapshot, key } from './helpers.mjs'

// 界面语言跟随 navigator.language，jsdom 下是 en-US，断言用英文词条。
const FONT_KEY = 'dsh-web-mobile-pmsfh:font'

const cssVar = (app, name) => app.document.documentElement.style.getPropertyValue(name)

// 行内变量写的是 var(--font-<id>) 引用；解析后的字体栈从 computed style 取。
const cssComputed = (app, name) => app.window.getComputedStyle(app.document.documentElement).getPropertyValue(name)

const tabStops = (root, selector) => [...root.querySelectorAll(selector)].filter((node) => node.tabIndex === 0).map((node) => node.dataset.scale || node.dataset.family || node.dataset.lang || node.dataset.step)

async function openFontPanel(app) {
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  app.document.querySelector('.sheet .si-row').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .fs-step-btn').length === 2)
  return app.document.querySelector('.sheet')
}

// jsdom 的 navigator.language 是 en-US：无存档时界面走英文、English 项高亮。
const LANG_KEY = 'dsh-web-mobile-pmsfh:lang'

async function openLangPanel(app) {
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  const rows = app.document.querySelectorAll('.sheet .sheet-item')
  rows[1].click()
  await waitFor(() => app.document.querySelectorAll('.sheet .lang-opt').length === 2)
  return app.document.querySelector('.sheet')
}

// 重载证据：jsdom 不支持真实导航，location.reload() 调用会以 Not implemented
// jsdomError 的形式冒进 errors——正好用它证明「真的调了 reload」。
const navErrors = (app) => app.errors.filter((e) => String((e && e.message) || e).includes('navigation'))

const otherErrors = (app) => app.errors.filter((e) => !String((e && e.message) || e).includes('navigation'))

const DIR_LIST = {
  path: '/home/ubuntu',
  crumbs: [{ name: 'home', path: '/home' }],
  entries: [{ name: 'proj', path: '/home/ubuntu/proj', hidden: false }],
  truncated: false,
}

const createCalls = (app) => app.calls.filter((c) => c.path.endsWith('/api/workspace/create'))

const deleteCalls = (app) => app.calls.filter((c) => c.path.endsWith('/api/workspace/delete'))

async function openNewSheet(app) {
  await waitFor(() => app.document.querySelector('.srow') || app.document.querySelector('.empty-cta'))
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
}

// 入口选择页 →「新建工作区」→ 目录浏览器 →「使用此目录」→ 待创建面板
async function openFolderPicker(app) {
  await openNewSheet(app)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New workspace')).click()
  await waitFor(() => app.document.querySelector('.sheet .dir-row'))
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Use this folder')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-ws.active'))
}

// 每家门禁的登出接口：确认后 POST 到各自路径，方法、凭据与重定向语义一致。
const LOGOUT_CASES = [
  ['dsh-login', '/api/auth/logout'],
  ['web-startup-auth', '/api/auth/logout'],
  ['dsh-remote', '/auth/logout'],
  ['auth-gateway', '/login/logout'],
  ['frontgate', '/__gate/logout'],
  ['webui-auth', '/dsh-webui-auth/logout'],
]

test('icon buttons and sheet items carry inline SVG glyphs instead of emoji text', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 列表页先长按会话行：归档项带 SVG 图标。
  const row = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Alpha')
  const touch = new app.window.Event('touchstart', { bubbles: true })
  Object.defineProperty(touch, 'touches', { value: [{ clientX: 10, clientY: 10 }] })
  row.dispatchEvent(touch)
  await sleep(560)
  await waitFor(() => app.document.querySelector('.sheet-title'))
  const archive = [...app.document.querySelectorAll('.sheet .sheet-item')]
    .find((node) => node.textContent.includes('Archive this session'))
  assert.ok(archive)
  assert.ok(archive.querySelector('svg'))
  // 工厂统一挂 aria-hidden：装饰性图标不进读屏树。
  assert.equal(archive.querySelector('svg').getAttribute('aria-hidden'), 'true')
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))

  // 进会话：附件按钮是回形针 SVG，附件面板两行同样。
  await openChat(app)
  const now = Date.now()
  emitSnapshot(app, [
    { event: { seq: 1, type: 'tool/call', time: now, data: { callId: 'c1', name: 'terminal_send', arguments: JSON.stringify({ text: 'echo hi' }) } } },
  ])
  await waitFor(() => app.document.querySelector('.tcard'))

  const attach = app.document.querySelector('.c-attach')
  assert.ok(attach.querySelector('svg'))
  assert.equal(attach.querySelector('svg').getAttribute('aria-hidden'), 'true')
  attach.click()
  await waitFor(() => app.document.querySelector('.sheet'))
  const items = [...app.document.querySelectorAll('.sheet .sheet-item')]
  assert.equal(items.length, 2)
  for (const item of items) {
    assert.ok(item.querySelector('svg'), `missing svg: ${item.textContent}`)
    assert.equal(item.querySelector('svg').getAttribute('aria-hidden'), 'true')
    assert.ok(!/[📎⇪⇩]/.test(item.textContent))
  }
  assert.deepEqual(app.errors, [])
})

test('settings sheet lists the font entry above sign-out and re-renders in place', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))

  const sheet = app.document.querySelector('.sheet')
  assert.equal(sheet.getAttribute('aria-label'), 'Settings')
  const rows = [...sheet.querySelectorAll('.sheet-item')]
  assert.equal(rows.length, 3)
  assert.ok(rows[0].classList.contains('si-row'), 'font entry comes first')
  assert.equal(rows[0].querySelector('.si-label').textContent, 'Font & size')
  assert.ok(rows[1].classList.contains('si-row'), 'language entry sits between font and sign-out')
  assert.equal(rows[1].querySelector('.si-label').textContent, 'Language')
  // 语言读数显示生效语言本身（jsdom 默认 en-US → English），不随词条翻译。
  assert.equal(rows[1].querySelector('.si-value').textContent, 'English')
  assert.equal(rows[2].textContent, 'Sign out')
  assert.equal(rows[0].querySelector('.si-value').textContent, '14px')
  assert.equal(rows[0].querySelector('.si-value.is-custom'), null)
  assert.equal(cssVar(app, '--font-scale'), String(14 / 15))

  rows[0].click()
  await waitFor(() => sheet.querySelectorAll('.fs-step-btn').length === 2)
  assert.equal(app.document.querySelectorAll('.sheet').length, 1, 'same shell — no second dialog')
  assert.equal(sheet.getAttribute('aria-label'), 'Font & size')
  assert.equal(app.document.activeElement, sheet, 'focus lands on the re-labelled dialog')
  assert.equal(sheet.querySelector('.sheet-nav-title').textContent, 'Font & size')
  assert.equal(sheet.querySelector('.sheet-back').textContent, '‹ Settings')
  // 与官方网页端一致的 -/+ 步进：两个触控钮（可访问名称）夹一个整数 px 读数。
  assert.deepEqual(
    [...sheet.querySelectorAll('.fs-step-btn')].map((node) => [
      node.getAttribute('data-step'), node.getAttribute('aria-label'), node.disabled,
    ]),
    [['-1', 'Decrease text size', false], ['1', 'Increase text size', false]],
  )
  assert.equal(sheet.querySelector('.fs-step').getAttribute('role'), 'group')
  assert.equal(sheet.querySelector('.fs-px').textContent, '14px')
  assert.deepEqual(
    [...sheet.querySelectorAll('.fs-chip')].map((node) => [
      node.getAttribute('data-family'), node.getAttribute('aria-checked'), node.textContent,
    ]),
    [['sans', 'true', 'AaSystem'], ['serif', 'false', 'AaSerif'], ['mono', 'false', 'AaMonospace']],
  )
  assert.equal(sheet.querySelector('.fs-meta b').textContent, '14px')
  // Nothing has been written yet: the status line stays empty until a real change.
  assert.equal(sheet.querySelector('.fs-status').textContent, '')
  assert.equal(sheet.querySelector('.fs-status').getAttribute('role'), 'status')
  // Roving tabindex on the family group; both stepper buttons are plain Tab stops.
  assert.deepEqual(tabStops(sheet, '.fs-chip'), ['sans'])
  assert.deepEqual(tabStops(sheet, '.fs-step-btn'), ['-1', '1'])

  // Stepping is 1px each way and every change is written at once.
  sheet.querySelector('.fs-step-btn[data-step="1"]').click()
  assert.equal(cssVar(app, '--font-scale'), '1')
  assert.equal(sheet.querySelector('.fs-px').textContent, '15px')
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":15,"family":"sans"}')
  sheet.querySelector('.fs-step-btn[data-step="-1"]').click()
  assert.equal(cssVar(app, '--font-scale'), String(14 / 15))
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":14,"family":"sans"}')
  // Re-picking the current family stays a no-op.
  sheet.querySelector('.fs-chip[data-family="sans"]').click()
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":14,"family":"sans"}')

  sheet.querySelector('.sheet-back').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  assert.equal(app.document.querySelectorAll('.fs-step-btn').length, 0)
  assert.equal(sheet.getAttribute('aria-label'), 'Settings')
  assert.deepEqual(app.errors, [])
})

test('language panel: picking the other language persists it and reloads the page', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())

  const sheet = await openLangPanel(app)
  assert.equal(sheet.getAttribute('aria-label'), 'Language')
  assert.equal(sheet.querySelector('.sheet-nav-title').textContent, 'Language')
  assert.equal(sheet.querySelector('.sheet-note').textContent, 'The page reloads to apply your choice.')
  assert.deepEqual(
    [...sheet.querySelectorAll('.lang-opt')].map((node) => [
      node.getAttribute('data-lang'), node.getAttribute('role'), node.getAttribute('aria-checked'),
      node.querySelector('.lang-opt-name').textContent,
    ]),
    [
      ['zh', 'radio', 'false', '中文'],
      ['en', 'radio', 'true', 'English'],
    ],
  )
  assert.deepEqual(tabStops(sheet, '.lang-opt'), ['en'])

  // 点当前生效语言：no-op——不写存档、不重载（与字号页点当前档同款）。
  sheet.querySelector('.lang-opt[data-lang="en"]').click()
  assert.equal(app.window.localStorage.getItem(LANG_KEY), null)
  assert.equal(navErrors(app).length, 0)
  assert.deepEqual(otherErrors(app), [])

  // 点另一语言：写入存档并触发重载，界面语言在新一轮启动时生效。
  sheet.querySelector('.lang-opt[data-lang="zh"]').click()
  assert.equal(app.window.localStorage.getItem(LANG_KEY), 'zh')
  await waitFor(() => navErrors(app).length === 1)
  assert.deepEqual(otherErrors(app), [])
})

test('a saved language wins over the browser at boot, both for wording and html lang', async (t) => {
  const app = createApp({ storage: { [LANG_KEY]: 'zh' } })
  t.after(() => app.dom.window.close())

  // 存档优先于浏览器语言：词条表整体切到中文，面板文案与语言行读数对齐。
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  assert.equal(app.document.documentElement.lang, 'zh-CN')
  app.document.querySelector('.hd button[aria-label="设置"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  const rows = app.document.querySelectorAll('.sheet .sheet-item')
  assert.equal(rows[1].querySelector('.si-label').textContent, '语言')
  assert.equal(rows[1].querySelector('.si-value').textContent, '中文')

  rows[1].click()
  await waitFor(() => app.document.querySelectorAll('.sheet .lang-opt').length === 2)
  const sheet = app.document.querySelector('.sheet')
  assert.equal(sheet.querySelector('.sheet-note').textContent, '切换后页面会重新加载。')
  assert.deepEqual(tabStops(sheet, '.lang-opt'), ['zh'])

  sheet.querySelector('.lang-opt[data-lang="en"]').click()
  assert.equal(app.window.localStorage.getItem(LANG_KEY), 'en')
  await waitFor(() => navErrors(app).length === 1)
  assert.deepEqual(otherErrors(app), [])
})

test('an unknown stored language falls back to the browser language at boot', async (t) => {
  const app = createApp({ storage: { [LANG_KEY]: 'fr' } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // 非法存档按浏览器语言回退（en-US → English）；index.html 静态兜底是 zh-CN，
  // 启动后覆写成 en，正好证明读档路径生效。boot 不改写存档本身。
  assert.equal(app.document.documentElement.lang, 'en')
  assert.equal(app.window.localStorage.getItem(LANG_KEY), 'fr')
  const sheet = await openLangPanel(app)
  assert.deepEqual(tabStops(sheet, '.lang-opt'), ['en'])
  assert.deepEqual(app.errors, [])
})

test('picking a size or family applies at once, keeps the panel open and persists', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  const sheet = await openFontPanel(app)

  sheet.querySelector('.fs-step-btn[data-step="1"]').click()
  sheet.querySelector('.fs-step-btn[data-step="1"]').click()
  assert.equal(cssVar(app, '--font-scale'), String(16 / 15))
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":16,"family":"sans"}')
  assert.equal(app.document.querySelector('.sheet'), sheet, 'panel stays open for preview')
  assert.equal(app.document.getElementById('app').inert, true)
  assert.equal(sheet.querySelector('.fs-px').textContent, '16px')
  assert.equal(sheet.querySelector('.fs-meta b').textContent, '16px')
  assert.equal(sheet.querySelector('.fs-status').textContent, 'Saved on this device · 16px')

  sheet.querySelector('.fs-chip[data-family="serif"]').click()
  assert.deepEqual(tabStops(sheet, '.fs-chip'), ['serif'])
  // JS only names the family; the stack itself comes from the stylesheet.
  assert.equal(cssVar(app, '--font-family'), 'var(--font-serif)')
  assert.equal(cssComputed(app, '--font-family'), cssComputed(app, '--font-serif'))
  assert.match(cssComputed(app, '--font-family'), /Songti SC/)
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":16,"family":"serif"}')
  assert.equal(sheet.querySelectorAll('.fs-chip.on').length, 1)
  assert.equal(sheet.querySelector('.fs-chip.on').getAttribute('data-family'), 'serif')
  assert.equal(sheet.querySelector('.fs-status').textContent, 'Saved on this device · 16px · Serif')

  // Back on the settings page the entry row mirrors the new setting.
  sheet.querySelector('.sheet-back').click()
  const value = app.document.querySelector('.sheet .si-value')
  assert.equal(value.textContent, '16px · Serif')
  assert.ok(value.classList.contains('is-custom'))

  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(cssVar(app, '--font-scale'), String(16 / 15), 'closing the panel keeps the setting')
  assert.deepEqual(app.errors, [])
})

test('saved font prefs apply at boot; legacy scales migrate and bad values fall back', async (t) => {
  const good = createApp({ storage: { [FONT_KEY]: '{"px":19,"family":"mono"}' } })
  t.after(() => good.dom.window.close())
  assert.equal(cssVar(good, '--font-scale'), String(19 / 15), 'applied while app.js boots')
  assert.match(cssComputed(good, '--font-family'), /ui-monospace/)
  const sheet = await openFontPanel(good)
  assert.equal(sheet.querySelector('.fs-px').textContent, '19px')
  assert.equal(sheet.querySelector('.fs-chip.on').getAttribute('data-family'), 'mono')
  // Saved earlier, not in this visit: opening the panel alone never claims a save.
  assert.equal(sheet.querySelector('.fs-status').textContent, '')
  assert.deepEqual(tabStops(sheet, '.fs-chip'), ['mono'])
  assert.deepEqual(good.errors, [])

  // 旧五档倍率存档按迁移表换成整数 px（倍率 × 15 基准就近取整）并按新格式重写。
  for (const [scale, px] of [[0.875, 13], [1, 15], [1.125, 17], [1.25, 19], [1.375, 21]]) {
    const app = createApp({ storage: { [FONT_KEY]: JSON.stringify({ scale, family: 'sans' }) } })
    t.after(() => app.dom.window.close())
    await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
    assert.equal(cssVar(app, '--font-scale'), String(px / 15), `scale ${scale} -> ${px}px`)
    assert.equal(app.window.localStorage.getItem(FONT_KEY), JSON.stringify({ px, family: 'sans' }), 'rewritten in the new format')
    assert.equal(app.document.querySelector('.sheet .si-value'), null, 'settings sheet not open yet')
  }

  // [stored value, expected settings-row label]: px must be an integer within 10–22,
  // family one of the three ids; each field falls back on its own. Numeric-ish
  // size fields rewrite the archive at boot; unparseable junk is left untouched.
  const dirty = [
    ['{"px":9,"family":"comic"}', '14px', true],
    ['{"px":23,"family":"serif"}', '14px · Serif', true],
    ['{"px":15.5,"family":"sans"}', '14px', true],
    ['{"px":"15","family":"sans"}', '14px', true],
    ['{"scale":1.07,"family":"serif"}', '14px · Serif', true],
    ['{not json', '14px', false],
    ['[]', '14px', false],
    ['null', '14px', false],
  ]
  for (const [raw, label, rewritten] of dirty) {
    const app = createApp({ storage: { [FONT_KEY]: raw } })
    t.after(() => app.dom.window.close())
    await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
    app.document.querySelector('.hd button[aria-label="Settings"]').click()
    await waitFor(() => app.document.querySelector('.sheet .si-value'))
    assert.equal(app.document.querySelector('.sheet .si-value').textContent, label, raw)
    assert.equal(cssVar(app, '--font-family'), label.endsWith('Serif') ? 'var(--font-serif)' : 'var(--font-sans)')
    const stored = app.window.localStorage.getItem(FONT_KEY)
    if (rewritten) assert.equal(stored, JSON.stringify({ px: 14, family: label.endsWith('Serif') ? 'serif' : 'sans' }), `boot rewrites: ${raw}`)
    else assert.equal(stored, raw, `boot leaves junk alone: ${raw}`)
    assert.deepEqual(app.errors, [])
  }
})

test('stepping stops at both ends: the boundary button is disabled and tapping it changes nothing', async (t) => {
  const app = createApp({ storage: { [FONT_KEY]: '{"px":20,"family":"sans"}' } })
  t.after(() => app.dom.window.close())
  const sheet = await openFontPanel(app)
  const minus = () => sheet.querySelector('.fs-step-btn[data-step="-1"]')
  const plus = () => sheet.querySelector('.fs-step-btn[data-step="1"]')
  const read = () => sheet.querySelector('.fs-px').textContent
  const tap = (node) => node.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }))

  // Up to 22px: + goes disabled there, and a forced click on it neither moves
  // the readout nor rewrites the archive (the handler also clamps as a backstop).
  plus().click()
  plus().click()
  assert.equal(read(), '22px')
  assert.equal(plus().disabled, true)
  assert.equal(minus().disabled, false)
  const storedAtMax = app.window.localStorage.getItem(FONT_KEY)
  tap(plus()) // disabled buttons swallow real clicks; bypass to prove the clamp
  assert.equal(read(), '22px')
  assert.equal(cssVar(app, '--font-scale'), String(22 / 15))
  assert.equal(app.window.localStorage.getItem(FONT_KEY), storedAtMax)

  // Down to 10px: - goes disabled there, same guarantees.
  for (let i = 0; i < 12; i++) minus().click()
  assert.equal(read(), '10px')
  assert.equal(minus().disabled, true)
  assert.equal(plus().disabled, false)
  const storedAtMin = app.window.localStorage.getItem(FONT_KEY)
  tap(minus())
  assert.equal(read(), '10px')
  assert.equal(cssVar(app, '--font-scale'), String(10 / 15))
  assert.equal(app.window.localStorage.getItem(FONT_KEY), storedAtMin)

  // Moving away from the end re-enables the boundary button.
  plus().click()
  assert.equal(minus().disabled, false)
  assert.equal(plus().disabled, false)
  assert.equal(read(), '11px')
  assert.deepEqual(app.errors, [])
})

test('reset returns to defaults, writes them back and keeps the panel open', async (t) => {
  const app = createApp({ storage: { [FONT_KEY]: '{"px":21,"family":"serif"}' } })
  t.after(() => app.dom.window.close())
  const sheet = await openFontPanel(app)
  assert.equal(sheet.querySelector('.fs-px').textContent, '21px')

  sheet.querySelector('.fs-reset').click()
  assert.equal(cssVar(app, '--font-scale'), String(14 / 15))
  assert.equal(cssVar(app, '--font-family'), 'var(--font-sans)')
  assert.deepEqual(tabStops(sheet, '.fs-chip'), ['sans'])
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":14,"family":"sans"}')
  assert.equal(app.document.querySelector('.sheet'), sheet)
  assert.equal(sheet.querySelector('.fs-px').textContent, '14px')
  assert.equal(sheet.querySelector('.fs-chip.on').getAttribute('data-family'), 'sans')
  assert.equal(sheet.querySelector('.fs-meta b').textContent, '14px')
  assert.equal(sheet.querySelector('.fs-status').textContent, 'Saved on this device · 14px')
  assert.deepEqual(app.errors, [])
})

test('the base size falls back to 15px when --font-base cannot be read', async (t) => {
  // 两条读不到的路径：样式表未就绪（变量不存在），值在但不是 px（parseFloat 得 NaN）。
  const unreadable = [
    ['stylesheet missing', createApp({ css: false })],
    ['value is not px', createApp({ cssVars: { '--font-base': 'inherit' } })],
  ]
  for (const [, app] of unreadable) {
    t.after(() => app.dom.window.close())
    // 前提：这个环境里确实读不出数字，否则下面的断言测的不是兜底。
    const read = parseFloat(cssComputed(app, '--font-base'))
    assert.ok(Number.isNaN(read), `--font-base must not parse as a number here, got ${read}`)
    const sheet = await openFontPanel(app)
    // 基准读不到时兜 15px：px 是绝对值，读数与换算都不受影响，也不漏 NaN。
    assert.equal(sheet.querySelector('.fs-px').textContent, '14px')
    assert.equal(cssVar(app, '--font-scale'), String(14 / 15))
    assert.equal(sheet.querySelector('.fs-meta b').textContent, '14px')
    assert.ok(!/NaN/.test(sheet.textContent), `no NaN leaks into the panel: ${sheet.textContent}`)
    sheet.querySelector('.sheet-back').click()
    await waitFor(() => app.document.querySelector('.sheet .si-row'))
    assert.equal(app.document.querySelector('.sheet .si-value').textContent, '14px')
    assert.deepEqual(app.errors, [])
  }
})

test('arrow keys step through the family group and the whole panel keeps its Tab order', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  const sheet = await openFontPanel(app)
  const chip = (family) => sheet.querySelector(`.fs-chip[data-family="${family}"]`)

  // The stepper buttons take taps only (no arrow-key semantics, same as the
  // official desktop); arrow keys below cover the family group alone.

  // Family group: ArrowRight picks the next family, ArrowLeft the previous one, both wrap.
  chip('sans').focus()
  key(app, chip('sans'), 'ArrowRight')
  assert.equal(app.document.activeElement, chip('serif'))
  assert.equal(chip('serif').getAttribute('aria-checked'), 'true')
  assert.equal(cssVar(app, '--font-family'), 'var(--font-serif)')
  assert.deepEqual(tabStops(sheet, '.fs-chip'), ['serif'])
  key(app, chip('serif'), 'ArrowLeft')
  assert.equal(cssVar(app, '--font-family'), 'var(--font-sans)')
  key(app, chip('sans'), 'ArrowLeft')
  assert.equal(cssVar(app, '--font-family'), 'var(--font-mono)', 'left from the first wraps to the last')
  key(app, chip('mono'), 'ArrowDown')
  assert.equal(cssVar(app, '--font-family'), 'var(--font-sans)')
  key(app, chip('sans'), 'ArrowUp')
  assert.equal(cssVar(app, '--font-family'), 'var(--font-mono)')

  // A keyboard pick is a real save, exactly like tapping.
  assert.equal(sheet.querySelector('.fs-status').textContent, 'Saved on this device · 14px · Monospace')
  assert.equal(app.window.localStorage.getItem(FONT_KEY), '{"px":14,"family":"mono"}')
  assert.equal(app.document.querySelector('.sheet'), sheet, 'panel stays open')
  // Tab order across the whole panel: close, back, one stop per group, reset.
  assert.deepEqual(
    [...sheet.querySelectorAll('button')].filter((node) => node.tabIndex === 0).map((node) => node.classList[0]),
    ['sheet-close', 'sheet-back', 'fs-step-btn', 'fs-step-btn', 'effort-chip', 'fs-reset'],
  )
  assert.deepEqual(app.errors, [])
})

test('Escape steps back from the font page before it closes the panel', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  const sheet = await openFontPanel(app)
  const escape = () => app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

  // First Esc: back to the settings page, same shell, nothing closed.
  escape()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  assert.equal(app.document.querySelector('.sheet'), sheet, 'same shell — still open')
  assert.equal(sheet.querySelectorAll('.fs-step-btn').length, 0)
  assert.equal(sheet.getAttribute('aria-label'), 'Settings')
  assert.equal(app.document.getElementById('app').inert, true)

  // Second Esc: closes, as on any other panel.
  escape()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(app.document.getElementById('app').inert, false)

  // The close button is not a back button: on the font page it closes the whole panel.
  await openFontPanel(app)
  sheet.querySelector('.sheet-close').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(app.document.getElementById('app').inert, false)
  assert.deepEqual(app.errors, [])
})

test('the base text size lives in the stylesheet alone; readouts and rendering follow it', async (t) => {
  const app = createApp({ cssVars: { '--font-base': '16px' } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .si-row'))
  assert.equal(app.document.querySelector('.sheet .si-value').textContent, '14px')
  app.document.querySelector('.sheet .si-row').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .fs-step-btn').length === 2)
  const sheet = app.document.querySelector('.sheet')
  // px 是绝对值：--font-base 只影响换算倍率，读数与正文实际大小都是 14px。
  assert.equal(sheet.querySelector('.fs-px').textContent, '14px')
  assert.equal(sheet.querySelector('.fs-meta b').textContent, '14px')
  assert.equal(app.window.getComputedStyle(app.document.body).fontSize, '14px', 'body text is sized from the same value')

  sheet.querySelector('.fs-step-btn[data-step="1"]').click()
  assert.equal(sheet.querySelector('.fs-status').textContent, 'Saved on this device · 15px')
  assert.equal(app.window.getComputedStyle(app.document.body).fontSize, '15px')
  assert.deepEqual(app.errors, [])
})

test('picking a folder only stages the workspace; creating the session materializes it', async (t) => {
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/workspace/create': () => ({ workspace: { workspaceId: 'w9', path: '/home/ubuntu', title: 'ubuntu' } }),
    '/api/session/create': () => ({ sessionId: 's9' }),
  } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)
  assert.equal(createCalls(app).length, 0, 'picking a folder must not write a workspace yet')
  assert.match(app.document.querySelector('.sheet .cs-ws.active').textContent, /ubuntu/)
  assert.match(app.document.querySelector('.sheet .cs-perm.active').textContent, /Workspace Write/, 'permission defaults to workspace write')
  assert.equal(app.document.querySelector('.sheet .cs-perm.active .ws-sub').textContent, 'Write inside the workspace and permitted temporary directories; operations outside the workspace require approval')
  assert.deepEqual(
    [...app.document.querySelectorAll('.sheet .cs-perm > div:first-child')].map((node) => node.textContent),
    ['Read Only', 'Workspace Write', 'Full access'],
    'permission labels come from the locale table verbatim',
  )

  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create workspace and session')).click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/create')))
  const wsCall = createCalls(app)[0]
  const sesCall = app.calls.find((c) => c.path.endsWith('/api/session/create'))
  assert.equal(wsCall.body.payload.args.request.path, '/home/ubuntu')
  assert.equal(sesCall.body.payload.args.request.workspaceId, 'w9')
  assert.ok(app.calls.indexOf(wsCall) < app.calls.indexOf(sesCall), 'workspace is created before the session')
  assert.deepEqual(app.errors, [])
})

test('leaving the create sheet after picking a folder leaves nothing behind', async (t) => {
  const app = createApp({ rpc: { '/api/directoryPicker/list': () => DIR_LIST } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(createCalls(app).length, 0)
  assert.equal(deleteCalls(app).length, 0)
  assert.deepEqual(app.errors, [])
})

test('a zh new-session sheet shows the three permission labels from the locale table', async (t) => {
  const app = createApp({
    storage: { 'dsh-web-mobile-pmsfh:lang': 'zh' },
    rpc: { '/api/directoryPicker/list': () => DIR_LIST },
  })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  app.document.querySelector('.hd button[aria-label="新建会话"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('新建工作区')).click()
  await waitFor(() => app.document.querySelector('.sheet .dir-row'))
  app.document.querySelector('.sheet .cs-create').click()
  await waitFor(() => app.document.querySelector('.sheet .cs-ws.active'))
  assert.deepEqual(
    [...app.document.querySelectorAll('.sheet .cs-perm > div:first-child')].map((node) => node.textContent),
    ['仅可查看', '工作区内修改', '完全权限'],
    'zh permission labels come from the locale table verbatim',
  )
  assert.equal(app.document.querySelector('.sheet .cs-perm.active .ws-sub').textContent, '可写入工作区与允许的临时目录；越界操作需审批')
  assert.deepEqual(app.errors, [])
})

test('a failed session removes the workspace it just created', async (t) => {
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/workspace/create': () => ({ workspace: { workspaceId: 'w9', path: '/home/ubuntu' } }),
    '/api/session/create': () => ({ __error: 'boom' }),
  } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create workspace and session')).click()
  await waitFor(() => deleteCalls(app).length === 1)
  assert.equal(deleteCalls(app)[0].body.payload.args.request.workspaceId, 'w9')
})

test('a failed permission landing keeps the sheet open and retries the same session', async (t) => {
  let permOk = false
  const app = createApp({ rpc: {
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/commands/execute': () => (permOk ? { commandId: 'cmd-1', result: { kind: 'success' } } : { __error: 'perm boom' }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-create'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  app.document.querySelector('.cs-create').click()
  await waitFor(() => app.document.querySelector('.cs-create').textContent === 'Retry creation', 3000)

  // 落定失败：面板还开着、没有跳转、按钮变重试，会话只建过一次。
  assert.ok(app.document.querySelector('.sheet .cs-create'), 'the sheet stays open on failure')
  assert.equal(app.document.location.hash, '', 'no navigation before the permission lands')
  assert.equal(app.document.querySelector('.cs-create').textContent, 'Retry creation')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/session/create')).length, 1, 'the session is created once')

  // 重试成功：复用同一 sessionId 只重落权限，不再新建；导航进会话等 follow 首帧。
  permOk = true
  app.document.querySelector('.cs-create').click()
  await waitFor(() => app.document.location.hash === '#/s/s9', 3000)
  await waitFor(() => app.ws.sent.some((f) => f.streamId === 'sf-s9'))
  app.ws.emit('sf-s9', { type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => app.document.querySelector('.c-input'), 3000)
  assert.equal(app.document.location.hash, '#/s/s9', 'navigation happens after the permission lands')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/session/create')).length, 1, 'the retry reuses the same session')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[permission]')), [])
})

test('a permission command that resolves with an error result keeps the sheet open', async (t) => {
  const app = createApp({ rpc: {
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/commands/execute': () => ({ commandId: 'cmd-1', result: { kind: 'error', text: 'preset rejected' } }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-create'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  app.document.querySelector('.cs-create').click()
  await waitFor(() => {
    const b = app.document.querySelector('.cs-create')
    return b && b.textContent === 'Retry creation'
  }, 3000)

  assert.ok(app.document.querySelector('.sheet .cs-create'), 'the sheet stays open on an error result')
  assert.equal(app.document.location.hash, '', 'no navigation before the permission lands')
  assert.equal(app.document.querySelector('.cs-create').textContent, 'Retry creation')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[permission]')), [])
})

test('closing the sheet during permission landing archives the orphan session', async (t) => {
  const app = createApp({ rpc: {
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/commands/execute': () => ({ __error: 'perm boom' }),
    '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s9'] }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-create'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  app.document.querySelector('.cs-create').click()
  await waitFor(() => app.document.querySelector('.cs-create').textContent === 'Retry creation', 3000)
  assert.ok(app.document.querySelector('.sheet'), 'precondition: the sheet is open on failure')

  // 中途关面板视为取消：刚建的空会话被归档，不留在服务端；重试入口随面板关掉。
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')))
  const archive = app.calls.find((c) => c.path.endsWith('/api/workspace/archiveSession'))
  assert.equal(archive.body.payload.args.request.sessionId, 's9', 'the orphan session is archived')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/session/create')).length, 1)
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[permission]')), [])
})

test('closing the sheet while the permission is landing archives instead of navigating', async (t) => {
  const app = createApp({ rpc: {
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/commands/execute': () => ({ commandId: 'cmd-1', result: { kind: 'success' } }),
    '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s9'] }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  // 延迟桩：commands/execute 挂起，落定中途关面板。
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/commands/execute')) await gate
    return real(url, init)
  }
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-create'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  app.document.querySelector('.cs-create').click()
  // gate 在 harness 的 calls.push 之前，等待信号用「创建钮已禁用」+ 短暂
  // 让路（session.create 无延迟，onCreated 的微任务此时已落地）。
  await waitFor(() => app.document.querySelector('.cs-create').disabled)
  await sleep(50)

  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')))
  release()
  await sleep(80)
  assert.equal(app.document.location.hash, '', 'no navigation into the archived session')
  assert.equal(app.document.querySelector('.c-input'), null, 'the archived session never opens')
  const archives = app.calls.filter((c) => c.path.endsWith('/api/workspace/archiveSession'))
  assert.equal(archives.length, 1, 'the orphan is archived exactly once')
  assert.deepEqual(app.errors, [])
})

test('closing the sheet while the session is being created archives it on return', async (t) => {
  const app = createApp({ rpc: {
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/commands/execute': () => ({ commandId: 'cmd-1', result: { kind: 'success' } }),
    '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s9'] }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  // 延迟桩：session.create 挂起，会话未落地时关面板。
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/session/create')) await gate
    return real(url, init)
  }
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-create'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  app.document.querySelector('.cs-create').click()
  // gate 在 harness 的 calls.push 之前，等待信号用「创建钮已禁用」。
  await waitFor(() => app.document.querySelector('.cs-create').disabled)
  // 让 session.create 的挂起与 Esc 的同步链彻底分层（DBG 实证的时序）。
  await sleep(50)

  // 此刻 createdSid 还没值，关面板无从归档——会话回来后在取消检查里归档。
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(50)
  release()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')), 3000)
  await sleep(60)
  assert.equal(app.document.location.hash, '', 'no navigation after a cancelled create')
  const archives = app.calls.filter((c) => c.path.endsWith('/api/workspace/archiveSession'))
  assert.equal(archives.length, 1, 'the just-created session is archived exactly once')
  assert.deepEqual(app.errors, [])
})

test('closing the sheet while the workspace is being created rolls the workspace back', async (t) => {
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/workspace/create': () => ({ workspace: { workspaceId: 'w9', path: '/home/ubuntu' } }),
  } })
  t.after(() => app.dom.window.close())
  // 延迟桩：workspace.create 挂起，工作区未落地时关面板。
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/workspace/create')) await gate
    return real(url, init)
  }
  await openFolderPicker(app)
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create workspace and session')).click()
  // gate 在 harness 的 calls.push 之前，等待信号用「创建钮已禁用」。
  await waitFor(() => app.document.querySelector('.cs-create').disabled)

  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  release()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/delete')))
  await sleep(60)
  assert.equal(app.calls.some((c) => c.path.endsWith('/api/session/create')), false, 'no session is created after cancel')
  assert.equal(app.document.location.hash, '', 'no navigation after a cancelled create')
  assert.deepEqual(app.errors, [])
})

test('cancelling a pending-path create rolls the workspace back with the session', async (t) => {
  // 工作区已落地、会话已建、权限落定挂起时关面板（#34 二轮-1）：会话归档
  // 与工作区回滚各恰好一次，不再导航。
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/workspace/create': () => ({ workspace: { workspaceId: 'w9', path: '/home/ubuntu' } }),
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s9'] }),
  } })
  t.after(() => app.dom.window.close())
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/commands/execute')) await gate
    return real(url, init)
  }
  await openFolderPicker(app)
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create workspace and session')).click()
  await waitFor(() => app.document.querySelector('.cs-create').disabled)
  await sleep(60) // workspace.create 与 session.create 均为即时桩，此刻都已落地

  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/delete')))
  release()
  await sleep(80)
  assert.equal(app.document.location.hash, '', 'no navigation into the cancelled create')
  assert.equal(app.document.querySelector('.c-input'), null, 'the archived session never opens')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/workspace/archiveSession')).length, 1, 'the session is archived exactly once')
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/workspace/delete')).length, 1, 'the workspace is rolled back exactly once')
  assert.deepEqual(app.errors, [])
})

test('double-clicking create sends the session RPC once', async (t) => {
  const app = createApp({ rpc: {
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/commands/execute': () => ({ commandId: 'cmd-1', result: { kind: 'success' } }),
  } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.srow'))
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-create'))
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  await waitFor(() => !app.document.querySelector('.cs-create').disabled)
  // 同 tick 连点两次：在途守卫 + disabled 挡住第二次（#34 复审-2）。
  app.document.querySelector('.cs-create').click()
  app.document.querySelector('.cs-create').click()
  await sleep(80)
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/session/create')).length, 1, 'the second click is swallowed')
  assert.deepEqual(app.errors, [])
})

// 触控 44×44 的 CSS 静态钉（#34 复审-3）：browser-smoke 只能量到可达场景
// （返回/菜单/附件/发送/组头），pending、工具卡头、加载更早、附件删除这类
// 要特定内容才出现的控件，用规则文本钉住手法与数值。
test('the touch-target floor pins every control touched this round', async (t) => {
  const css = fs.readFileSync(new URL('../mobile/app.css', import.meta.url), 'utf8')
  const pin = (re, name) => assert.match(css, re, `${name} 的 44×44 手法被改动`)
  pin(/\.hd button::before \{ content: ''; position: absolute; inset: -2px; \}/, '页头按钮')
  pin(/\.hd \.pending::before \{[\s\S]*?top: -4px;[\s\S]*?left: -7px;[\s\S]*?right: -7px;/, '待应答计数')
  pin(/\.jump-wrap \{[\s\S]*?width: 44px;[\s\S]*?height: 44px;/, '回到底部钮')
  pin(/\.c-attach::before \{ content: ''; position: absolute; inset: -2px; \}/, '附件钮')
  pin(/\.c-send::before \{ content: ''; position: absolute; inset: -2px; \}/, '发送钮')
  pin(/\.dir-mk::before \{ content: ''; position: absolute; inset: -2px 0; \}/, '新建目录钮')
  pin(/\.fs-reset::before \{ content: ''; position: absolute; inset: -2px 0; \}/, '字体重置钮')
  pin(/\.c-chip-x \{[\s\S]*?min-width: 44px;[\s\S]*?min-height: 44px;/, '附件删除钮')
  pin(/\.ws-head \{[\s\S]*?min-height: 44px;/, '工作区组头')
  pin(/\.tc-head \{[\s\S]*?min-height: 44px;/, '工具卡头')
  pin(/\.older \{[\s\S]*?min-height: 44px;/, '加载更早')
  pin(/\.md-code-copy \{[\s\S]*?min-height: 44px;[\s\S]*?min-width: 72px;/, '代码块复制钮')
})

test('a new workspace always comes with a session', async (t) => {
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/workspace/create': () => ({ workspace: { workspaceId: 'w9', path: '/home/ubuntu' } }),
    '/api/session/create': () => ({ sessionId: 's9' }),
  } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)
  assert.equal(app.document.querySelector('.sheet .cs-create-only'), null, 'no workspace-only action')
  assert.deepEqual(
    [...app.document.querySelectorAll('.sheet .cs-create')].map((b) => b.textContent),
    ['Create workspace and session'],
  )
  app.document.querySelector('.sheet .cs-create').click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/create')))
  assert.equal(createCalls(app).length, 1)
  assert.deepEqual(app.errors, [])
})

test('an existing-workspace session never offers workspace creation', async (t) => {
  const app = createApp({ rpc: { '/api/session/create': () => ({ sessionId: 's9' }) } })
  t.after(() => app.dom.window.close())
  await openNewSheet(app)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New session')).click()
  await waitFor(() => app.document.querySelector('.sheet .cs-ws'))
  assert.equal(app.document.querySelector('.sheet .cs-ws-new'), null, 'no workspace-creation entry in this flow')
  assert.equal(app.document.querySelectorAll('.sheet .cs-ws').length, 2)
  app.document.querySelectorAll('.sheet .cs-ws')[0].click()
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create session')).click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/create')))
  assert.equal(createCalls(app).length, 0)
  assert.deepEqual(app.errors, [])
})

test('with no workspace the only entry is the workspace flow', async (t) => {
  const app = createApp({ workspaces: [], sessions: [], rpc: { '/api/directoryPicker/list': () => DIR_LIST } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.empty-cta'))
  assert.equal(app.document.querySelector('.empty-cta').textContent, 'New workspace')
  app.document.querySelector('.empty-cta').click()
  await waitFor(() => app.document.querySelector('.sheet .dir-row'))
  assert.equal(app.document.querySelectorAll('.sheet .cs-ws').length, 0)
  assert.equal(app.document.querySelector('.sheet .cs-ws-new'), null)
  assert.deepEqual(app.errors, [])
})

test('a failed directory listing closes the sheet instead of looping', async (t) => {
  const app = createApp({ rpc: { '/api/directoryPicker/list': () => ({ __error: 'boom' }) } })
  t.after(() => app.dom.window.close())
  await openNewSheet(app)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New workspace')).click()
  await waitFor(() => app.document.querySelector('.sheet .btn-ghost'))
  assert.match(app.document.querySelector('.sheet .btn-ghost').textContent, /Close/)
  const before = app.calls.filter((c) => c.path.endsWith('/api/directoryPicker/list')).length
  app.document.querySelector('.sheet .btn-ghost').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/directoryPicker/list')).length, before)
})

test('a toast stays readable while a sheet is open', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  ;[...app.document.querySelectorAll('.hd button')].find((b) => /Settings|设置/.test(b.getAttribute('aria-label') || '')).click()
  await waitFor(() => app.document.querySelector('.sheet'))
  assert.equal(app.document.getElementById('app').getAttribute('aria-hidden'), 'true', 'background is hidden from assistive tech')

  app.window.__dshwm.toast('上传中')
  const toast = app.document.querySelector('.mtoast')
  assert.equal(toast.textContent, '上传中')
  assert.equal(toast.hasAttribute('aria-hidden'), false, 'toast is not hidden from assistive tech')
  assert.notEqual(toast.inert, true)
})

test('a toast rides above the composer and drops back to the stylesheet offset on the list', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  // 列表页没有输入区：不留内联偏移，位置沿用样式表的默认值。
  app.window.__dshwm.toast('已归档')
  const toast = app.document.querySelector('.mtoast')
  assert.equal(toast.style.bottom, '')

  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.composer'))
  // jsdom 没有布局：给出视口高度与输入区上沿，toast 底边应落在上沿之上 8px，
  // 而不是样式表里按默认高度写死的 96px。
  const composer = app.document.querySelector('.composer')
  composer.getBoundingClientRect = () => ({ top: 512.4, height: 100 })
  Object.defineProperty(app.document.documentElement, 'clientHeight', { value: 844, configurable: true })
  app.window.__dshwm.toast('上传中')
  assert.equal(toast.style.bottom, '340px', '844 - 512 + 8: pinned to the composer top')

  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelector('.composer') === null)
  // 会话页的 toast 还在显示时切回列表：不再次调用 toast，路由本身也要清掉
  // 内联偏移，否则这条提示会带着会话页的位置在半空停留到消失。
  assert.equal(toast.style.bottom, '', 'route clears the inline offset before the next toast')
  app.window.__dshwm.toast('已归档')
  assert.equal(toast.style.bottom, '', 'back on the list the inline offset is cleared')
})

test('workspace and permission choices expose their pressed state', async (t) => {
  const app = createApp({ rpc: { '/api/directoryPicker/list': () => DIR_LIST } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)

  const ws = app.document.querySelector('.sheet .cs-ws')
  assert.equal(ws.getAttribute('aria-pressed'), 'true', 'staged folder is selected')
  const perms = [...app.document.querySelectorAll('.sheet .cs-perm')]
  assert.deepEqual(perms.map((b) => b.getAttribute('aria-pressed')), ['false', 'true', 'false'])

  perms[0].click()
  assert.deepEqual(perms.map((b) => b.getAttribute('aria-pressed')), ['true', 'false', 'false'])
  assert.deepEqual(app.errors, [])
})

test('the model entry sits under the header title, not on a composer row of its own', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  // 骨架阶段：席位已在页头，没有模型信息时显示「选择模型」。
  let seat = app.document.querySelector('.hd .hd-model')
  assert.ok(seat, 'the model entry is part of the header')
  assert.equal(seat.parentNode.className, 'hd-title')
  assert.equal(seat.previousElementSibling.tagName, 'H1')
  assert.equal(seat.textContent, 'Select model')
  assert.equal(app.document.querySelector('.c-meta'), null)
  assert.equal(app.document.querySelector('.c-model'), null)
  // 命中区守护：席位必须横向铺满标题块整行——`.hd .hd-model` 规则块内不得有
  // 收缩交叉轴的声明（此前 align-self: flex-start 让席位按内容宽收缩，短模型名
  // 命中区不足 44px，标题一侧还有一条会打开模型面板的隐形热区）。
  const hdModelBlock = cssSource.match(/\.hd \.hd-model\s*\{([^}]*)\}/)
  assert.ok(hdModelBlock, 'the .hd .hd-model rule block is in the stylesheet')
  assert.equal(hdModelBlock[1].includes('align-self'), false, 'the seat must not shrink to its content width')

  // 快照重建整棵树后席位仍在页头，并落上快照里的模型名；输入区没有多出一行。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'p', model: 'm1' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.c-input'))
  seat = app.document.querySelector('.hd .hd-model')
  assert.equal(seat.textContent, 'm1')
  assert.equal(app.document.querySelector('.c-meta'), null)
  assert.equal(app.document.querySelector('.c-model'), null)
  assert.equal(app.document.querySelector('.composer').children.length, 4, 'queue chip, slash popup, attach row, input row — nothing else')

  seat.click()
  await waitFor(() => app.document.querySelector('.sheet'))
  assert.equal(app.document.querySelector('.sheet').getAttribute('aria-label'), 'Select model')
  assert.deepEqual(app.errors, [])
})

test('the empty-workspace action is a light link that opens the session sheet for that workspace', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const group = [...app.document.querySelectorAll('.ws-group')]
    .find((node) => node.querySelector('.ws-name').textContent === 'Empty')
  const cta = group.querySelector('.ws-empty-cta')
  assert.ok(cta, 'the empty group carries the light link')
  assert.equal(cta.textContent, 'New session')
  assert.equal(cta.classList.contains('btn-primary'), false, 'not a primary button')
  assert.equal(cta.classList.contains('empty-cta'), false, 'the first screen keeps its own CTA class')
  assert.ok(group.querySelector('.ws-empty-hint').compareDocumentPosition(cta) & app.window.Node.DOCUMENT_POSITION_FOLLOWING, 'the link follows the hint')

  cta.click()
  await waitFor(() => app.document.querySelector('.sheet .cs-ws.active'))
  assert.match(app.document.querySelector('.sheet .cs-ws.active').textContent, /Empty/)
  assert.equal(app.document.querySelector('.sheet .cs-ws-new'), null, 'no workspace-creation entry from here')
  assert.deepEqual(app.errors, [])
})

test('the folder picker keeps its confirm button at the bottom of the scrolling area, bound to the current folder', async (t) => {
  const NESTED = {
    path: '/home/ubuntu/proj',
    crumbs: [{ name: 'home', path: '/home' }, { name: 'ubuntu', path: '/home/ubuntu' }, { name: 'proj', path: '/home/ubuntu/proj' }],
    entries: [],
    truncated: false,
  }
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': (body) => (body && body.payload && body.payload.args && body.payload.args.path ? NESTED : DIR_LIST),
    '/api/workspace/create': (body) => ({ workspace: { workspaceId: 'w9', path: body.payload.args.request.path } }),
    '/api/session/create': () => ({ sessionId: 's9' }),
  } })
  t.after(() => app.dom.window.close())
  await openNewSheet(app)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New workspace')).click()
  await waitFor(() => app.document.querySelector('.sheet .dir-row'))
  // 「使用此目录」包在钉底的条里，条是滚动内容的最后一项。
  let bar = app.document.querySelector('.sheet .dir-use')
  assert.ok(bar, 'the confirm button has its own sticky bar')
  assert.equal(bar.parentNode.className, 'sheet-content')
  assert.equal(bar.parentNode.lastElementChild, bar)
  assert.equal(bar.children.length, 1)
  assert.ok(bar.querySelector('.btn-primary.cs-create'), 'the bar carries the confirm button')
  assert.equal(app.document.querySelectorAll('.sheet .cs-create').length, 1)

  // 进入子目录后整块重绘：条还在，按钮指向当前目录。
  ;[...app.document.querySelectorAll('.sheet .dir-row')].find((b) => b.textContent.includes('proj')).click()
  await waitFor(() => app.document.querySelector('.sheet .dir-path') && app.document.querySelector('.sheet .dir-path').textContent === '/home/ubuntu/proj')
  bar = app.document.querySelector('.sheet .dir-use')
  assert.ok(bar, 'the bar survives the re-render (rebuilt with the listing)')
  assert.equal(app.document.querySelector('.sheet .sheet-content').lastElementChild, bar)
  bar.querySelector('.cs-create').click()
  await waitFor(() => app.document.querySelector('.sheet .cs-ws.active'))
  assert.match(app.document.querySelector('.sheet .cs-ws.active').textContent, /proj/)
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create workspace and session')).click()
  await waitFor(() => createCalls(app).length === 1)
  assert.equal(createCalls(app)[0].body.payload.args.request.path, '/home/ubuntu/proj')
  assert.deepEqual(app.errors, [])
})

test('sign-out asks for confirmation before sending the logout request', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  // 登出走同源 fetch POST（原生 form 在 0.3 会带 Origin: null 被 403），记录请求。
  const real = app.window.fetch.bind(app.window)
  const logouts = []
  app.window.fetch = (url, init = {}) => {
    if (String(url).includes('/auth/logout')) logouts.push({ url: String(url), init })
    return real(url, init)
  }

  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].at(-1).click()
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  assert.equal(logouts.length, 0, 'nothing is sent before the confirm')
  assert.match(app.document.querySelector('.cs-confirm-title').textContent, /Sign out/)

  // 取消：弹层关掉，留在设置面板，依旧没有请求。
  app.document.querySelector('.cs-confirm .btn-ghost').click()
  await waitFor(() => !app.document.querySelector('.cs-confirm'))
  assert.ok(app.document.querySelector('.sheet'), 'the settings sheet stays open on cancel')
  assert.equal(logouts.length, 0)

  // 再来一次并确认：这次才发登出请求。
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].at(-1).click()
  await waitFor(() => app.document.querySelector('.cs-confirm'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => logouts.length === 1)
  assert.match(logouts[0].url, /\/auth\/logout\?next=%2Fdsh-web-mobile-pmsfh%2F/)
  assert.equal(logouts[0].init.method, 'POST')
  assert.equal(logouts[0].init.credentials, 'same-origin')
  assert.equal(logouts[0].init.redirect, 'manual')
  // jsdom 对同地址的 location.replace 静默忽略，整页浏览器导航留给真实浏览器 e2e 验。
  assert.deepEqual(app.errors, [])
})

test('sign-out is hidden when the host detected no supported gate', async (t) => {
  for (const gate of [null, 'unknown-gate']) {
    const app = createApp({ gate })
    t.after(() => app.dom.window.close())
    await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
    app.document.querySelector('.hd button[aria-label="Settings"]').click()
    await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
    const items = [...app.document.querySelectorAll('.sheet .sheet-item')]
    assert.equal(items.length, 2, `${gate}: font and language only`)
    assert.equal(items.some((b) => b.textContent.includes('Sign out')), false, `${gate}: no sign-out row`)
    assert.equal(app.document.querySelector('.sheet .sheet-item.danger'), null)
    assert.deepEqual(app.errors, [])
  }
})

for (const [gate, endpoint] of LOGOUT_CASES) {
  test(`sign-out uses the ${gate} endpoint`, async (t) => {
    const app = createApp({ gate })
    t.after(() => app.dom.window.close())
    await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
    const real = app.window.fetch.bind(app.window)
    const logouts = []
    app.window.fetch = (url, init = {}) => {
      if (String(url) === endpoint) logouts.push({ url: String(url), init })
      return real(url, init)
    }
    app.document.querySelector('.hd button[aria-label="Settings"]').click()
    await waitFor(() => app.document.querySelector('.sheet .sheet-item.danger'))
    app.document.querySelector('.sheet .sheet-item.danger').click()
    await waitFor(() => app.document.querySelector('.cs-confirm'))
    app.document.querySelector('.cs-confirm .btn-primary').click()
    await waitFor(() => logouts.length === 1)
    assert.equal(logouts[0].init.method, 'POST')
    assert.equal(logouts[0].init.credentials, 'same-origin')
    assert.equal(logouts[0].init.redirect, 'manual')
  })
}

test('a 401 during sign-out does not hijack the logout redirect', async (t) => {
  const app = createApp({ gate: 'frontgate', rpc: {
    'workspaceFiles/list': () => ({ entries: [{ name: 'a.txt', type: 'file' }] }),
    'workspaceFiles/readBytes': () => ({ __status: 401 }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.c-attach'))

  // 登出请求挂起：确认后页面停在「退出中」，模拟响应还没回来的窗口。
  const real = app.window.fetch.bind(app.window)
  let release = null
  const held = new Promise((resolve) => { release = resolve })
  const logouts = []
  app.window.fetch = (url, init = {}) => {
    if (String(url) === '/__gate/logout') {
      logouts.push(String(url))
      return held.then(() => ({ ok: false, status: 302, headers: { get: () => null }, json: async () => ({}) }))
    }
    return real(url, init)
  }

  app.document.querySelector('.hd button[aria-label="More"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item.danger'))
  app.document.querySelector('.sheet .sheet-item.danger').click()
  await waitFor(() => app.document.querySelector('.cs-confirm .btn-primary'))
  app.document.querySelector('.cs-confirm .btn-primary').click()
  await waitFor(() => logouts.length === 1)

  // 登出后 cookie 已清，仍在路上的 RPC 回 401：它走的 gotoLogin 不能抢导航。
  const realEncode = app.window.encodeURIComponent
  const targets = []
  app.window.encodeURIComponent = (value) => {
    if (typeof value === 'string' && value.startsWith('/dsh-web-mobile-pmsfh/')) targets.push(value)
    return realEncode(value)
  }
  t.after(() => { app.window.encodeURIComponent = realEncode })
  app.document.querySelector('.c-attach').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Download')).click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => app.calls.some((c) => c.path.endsWith('workspaceFiles/readBytes')))
  await sleep(30)
  assert.deepEqual(targets, [], 'the 401 does not build a competing login redirect')

  // 登出响应回来，唯一一次导航来自退出落点。
  release()
  await waitFor(() => navErrors(app).length >= 1)
  assert.equal(navErrors(app).length, 1)
})

test('the danger confirm button and the stop button resolve to --danger-fill through the cascade', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].at(-1).click()
  await waitFor(() => app.document.querySelector('.cs-confirm .btn-danger'))
  // 基础规则直接绑 --danger-fill（两套令牌都是 #dc2626），不靠媒体块里的覆盖，
  // 级联里没有源序可输：contrast.test 只读声明，这里读真实计算值。
  assert.equal(app.window.getComputedStyle(app.document.querySelector('.cs-confirm .btn-danger')).backgroundColor, 'rgb(220, 38, 38)')

  // 停止钮同一令牌：回合进行中发送钮变为停止图形（SVG）。
  await openChat(app)
  app.ws.emit('sf-s1', { type: 'snapshot', header: { running: true }, cursor: 10, hasMore: false, projections: { values: {} }, records: [] })
  await waitFor(() => app.document.querySelector('.c-send.stopping'))
  assert.equal(app.window.getComputedStyle(app.document.querySelector('.c-send.stopping')).backgroundColor, 'rgb(220, 38, 38)')
  assert.deepEqual(app.errors, [])
})

test('the model catalog reads models/catalog first on 0.2.3-alpha.4', async (t) => {
  const app = createApp({ rpc: {
    '/api/models/catalog': () => ({ groups: [{ id: 'prov1', models: [{ id: 'm1', name: 'Model One', model: 'm1' }] }] }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  assert.match(app.document.querySelector('.sheet .sheet-item').textContent, /Model One/)
  assert.equal(app.calls.filter((c) => c.path.endsWith('/api/models/catalog')).length, 1)
  assert.ok(!app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')), 'the new endpoint hit means no legacy probe')
  assert.deepEqual(app.errors, [])
})

test('the model catalog falls back to session/modelCatalog when the new endpoint is missing', async (t) => {
  const app = createApp({ rpc: {
    '/api/models/catalog': () => ({ __status: 404 }),
    '/api/session/modelCatalog': () => ({ groups: [{ id: 'prov1', models: [{ id: 'm1', name: 'Model One', model: 'm1' }] }] }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  assert.match(app.document.querySelector('.sheet .sheet-item').textContent, /Model One/)
  assert.ok(app.calls.some((c) => c.path.endsWith('/api/models/catalog')))
  assert.ok(app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  assert.deepEqual(app.errors, [])
})

test('a missing model catalog shows the retry state instead of a dead loading row', async (t) => {
  const app = createApp({ rpc: {
    '/api/models/catalog': () => ({ __status: 404 }),
    '/api/session/modelCatalog': () => ({ __status: 404 }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelector('.model-err-text'))
  assert.equal(app.document.querySelector('.model-err-text').textContent, 'Model list unavailable')
  assert.ok(app.document.querySelector('.model-err-retry'))
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[models]')), [])
})

test('a failed model switch toasts and keeps the model sheet open', async (t) => {
  const app = createApp({ rpc: {
    'session/modelCatalog': () => ({ groups: [{ id: 'prov1', models: [{ id: 'm1', name: 'Model One', model: 'm1' }] }] }),
    'session/selectModel': () => ({ __error: 'boom' }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  const toasts = watchToasts(app)

  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => toasts.length > 0)
  assert.equal(toasts[0], 'Failed to switch model')
  assert.ok(app.document.querySelector('.sheet'), 'the sheet stays open so the switch can be retried')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[selectModel]')), [])
})

test('a failed effort pick toasts the effort message and stays in the sheet', async (t) => {
  const app = createApp({ rpc: {
    'session/modelCatalog': () => ({ groups: [{ id: 'prov1', models: [{
      id: 'm1', name: 'Model One', model: 'm1',
      reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    }] }] }),
    'session/selectModel': () => ({ __error: 'boom' }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  // 快照带上当前模型选中态（provider/model/effort 与目录对齐）。
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'prov1', model: 'm1', reasoningEffort: 'low' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.hd .hd-model') && app.document.querySelector('.hd .hd-model').textContent === 'm1')
  app.document.querySelector('.hd .hd-model').click()
  // 两页式：列表页点当前模型（m1）进推理等级页。
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  assert.equal(app.document.querySelectorAll('.effort-chip').length, 0, 'the list page no longer carries the effort row')
  app.document.querySelector('.sheet .sheet-item').click()
  await waitFor(() => app.document.querySelectorAll('.effort-chip').length === 2)
  const toasts = watchToasts(app)

  ;[...app.document.querySelectorAll('.effort-chip')].find((c) => c.textContent === 'High').click()
  await waitFor(() => toasts.length > 0)
  assert.equal(toasts[0], 'Failed to set reasoning effort', 'the effort failure says so, not “model list unavailable”')
  assert.ok(app.document.querySelector('.sheet'), 'the sheet stays open so another effort can be picked')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[selectModel effort]')), [])
})

test('picking a model opens its effort page in place of the list and picking an effort closes the sheet', async (t) => {
  const calls = []
  const app = createApp({ rpc: {
    'session/modelCatalog': () => ({ groups: [{ id: 'prov1', name: 'Provider One', models: [
      { id: 'm1', name: 'Model One', model: 'm1', reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
      { id: 'm2', name: 'Model Two', model: 'm2', reasoning: { defaultEffort: 'fast', efforts: [{ id: 'fast', name: 'Fast' }, { id: 'deep', name: 'Deep' }] } },
    ] }] }),
    'session/selectModel': (body) => {
      calls.push(body.payload.args.request)
      return { selected: { provider: 'prov1', model: 'm2' } }
    },
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'prov1', model: 'm1', reasoningEffort: 'low' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.hd .hd-model') && app.document.querySelector('.hd .hd-model').textContent === 'm1 · Low')
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 2)
  assert.equal(app.document.querySelectorAll('.effort-chip').length, 0, 'the list page carries no effort row')
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Model Two')).click()
  await waitFor(() => app.document.querySelectorAll('.effort-chip').length === 2)
  assert.deepEqual(calls[0], { sessionId: 's1', provider: 'prov1', model: 'm2' }, 'the model switch lands first without an effort')
  assert.equal(app.document.querySelectorAll('.sheet-item').length, 0, 'the model list gives way to the effort page')
  assert.equal(app.document.querySelector('.sheet-nav-title').textContent, 'Effort')
  assert.equal(app.document.querySelector('.sheet-back').textContent, '‹ Select model')
  assert.equal(app.document.querySelector('.sheet-note').textContent, 'Provider One · Model Two')
  assert.deepEqual([...app.document.querySelectorAll('.effort-chip')].map((c) => c.textContent), ['Fast', 'Deep'])
  assert.equal(app.document.querySelector('.effort-chip.on').textContent, 'Fast', 'the adapter default is marked for the new model')
  ;[...app.document.querySelectorAll('.effort-chip')].find((c) => c.textContent === 'Deep').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.deepEqual(calls[1], { sessionId: 's1', provider: 'prov1', model: 'm2', reasoningEffort: 'deep' })
  assert.deepEqual(app.errors, [])
})

test('switching to a model without effort options closes the sheet once the switch lands', async (t) => {
  const calls = []
  const app = createApp({ rpc: {
    'session/modelCatalog': () => ({ groups: [{ id: 'prov1', name: 'Provider One', models: [
      { id: 'm1', name: 'Model One', model: 'm1', reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
      { id: 'm2', name: 'Plain Model', model: 'm2' },
    ] }] }),
    'session/selectModel': (body) => {
      calls.push(body.payload.args.request)
      return { selected: { provider: 'prov1', model: 'm2' } }
    },
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'prov1', model: 'm1', reasoningEffort: 'low' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.hd .hd-model') && app.document.querySelector('.hd .hd-model').textContent === 'm1 · Low')
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 2)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Plain Model')).click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.deepEqual(calls, [{ sessionId: 's1', provider: 'prov1', model: 'm2' }])
  assert.equal(app.document.querySelector('.hd .hd-model').textContent, 'm2', 'the seat shows the new model')
  // 当前模型本身没有等级选项：再点它照旧直接关面板。
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelector('.sheet-item.active'))
  app.document.querySelector('.sheet-item.active').click()
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.equal(calls.length, 1, 'tapping the active model sends no request')
  assert.deepEqual(app.errors, [])
})

test('the active model opens its effort page and back returns to the list at the same scroll position', async (t) => {
  const app = createApp({ rpc: {
    'session/modelCatalog': () => ({ groups: [{ id: 'prov1', name: 'Provider One', models: [
      { id: 'm1', name: 'Model One', model: 'm1', reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
      { id: 'm2', name: 'Model Two', model: 'm2' },
    ] }] }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'prov1', model: 'm1', reasoningEffort: 'high' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.hd .hd-model') && app.document.querySelector('.hd .hd-model').textContent === 'm1 · High')
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 2)
  const sheetContent = app.document.querySelector('.sheet-content')
  let top = 0
  Object.defineProperty(sheetContent, 'scrollTop', { configurable: true, get: () => top, set: (v) => { top = v } })
  top = 140 // 列表滚到中途，点当前模型进等级页
  app.document.querySelector('.sheet-item.active').click()
  await waitFor(() => app.document.querySelectorAll('.effort-chip').length === 2)
  assert.equal(app.document.querySelector('.sheet-nav-title').textContent, 'Effort')
  assert.equal(app.document.querySelector('.sheet-note').textContent, 'Provider One · Model One')
  assert.equal(app.document.querySelector('.effort-chip.on').textContent, 'High', 'the current effort is marked')
  assert.equal(top, 0, 'the effort page opens at the top')
  // Esc 先退回模型列表（面板不关），列表恢复进等级页前的滚动位置。
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 2)
  assert.equal(top, 140, 'back restores the list scroll position')
  assert.equal(app.document.querySelectorAll('.effort-chip').length, 0)
  assert.equal(app.document.querySelector('.sheet').getAttribute('aria-label'), 'Select model')
  // 再进一次，这次点返回按钮，同样回到列表。
  app.document.querySelector('.sheet-item.active').click()
  await waitFor(() => app.document.querySelectorAll('.effort-chip').length === 2)
  app.document.querySelector('.sheet-back').click()
  await waitFor(() => app.document.querySelectorAll('.sheet .sheet-item').length === 2)
  // 列表页再按 Esc 才关面板。
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  assert.deepEqual(app.errors, [])
})

test('dragging the sheet grabber follows the finger, snaps back below the threshold and closes past it', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)

  const row = [...app.document.querySelectorAll('.srow')]
    .find((node) => node.querySelector('.t').textContent === 'Alpha')
  row.querySelector('.go').click()
  await waitFor(() => app.document.querySelector('.sheet'))

  const grabber = app.document.querySelector('.sheet-grabber')
  const box = app.document.querySelector('.sheet')
  assert.ok(grabber && box, 'bottom sheets carry a grabber strip')

  // 开场保护：面板挂壳后的前 500ms 不接受拖拽起点。自动弹出的面板（审批、
  // 待处理列表、提问卡）把手正好落在手指下，开壳手势的尾巴不得把尚未应答
  // 的面板拖走——同一宽限窗先例是行面板对遮罩点击的 500ms 保护。
  grabber.dispatchEvent(new app.window.PointerEvent('pointerdown', { pointerId: 9, clientY: 500, bubbles: true }))
  grabber.dispatchEvent(new app.window.PointerEvent('pointermove', { pointerId: 9, clientY: 630, bubbles: true }))
  assert.equal(box.style.transform, '', 'a drag starting inside the 500ms grace window is ignored')
  assert.ok(app.document.querySelector('.sheet'), 'and the sheet stays open')
  grabber.dispatchEvent(new app.window.PointerEvent('pointerup', { pointerId: 9, clientY: 630, bubbles: true }))
  await sleep(520)

  // 短拖：跟手位移（无过渡），松手弹回、面板仍在。
  grabber.dispatchEvent(new app.window.PointerEvent('pointerdown', { pointerId: 1, clientY: 500, bubbles: true }))
  grabber.dispatchEvent(new app.window.PointerEvent('pointermove', { pointerId: 1, clientY: 540, bubbles: true }))
  assert.equal(box.style.transform, 'translateY(40px)', 'the sheet follows the finger')
  assert.equal(box.style.transition, 'none', 'following moves without a transition')
  grabber.dispatchEvent(new app.window.PointerEvent('pointerup', { pointerId: 1, clientY: 540, bubbles: true }))
  assert.equal(box.style.transform, '', 'a short drag snaps back')
  assert.equal(box.style.transition, '', 'the snap-back rides the stylesheet transition')
  assert.ok(app.document.querySelector('.sheet'), 'and the sheet stays open')

  // 拖过 96px 阈值：先下滑出（0.2s 过渡），动画播完才真正卸载。
  grabber.dispatchEvent(new app.window.PointerEvent('pointerdown', { pointerId: 2, clientY: 500, bubbles: true }))
  grabber.dispatchEvent(new app.window.PointerEvent('pointermove', { pointerId: 2, clientY: 630, bubbles: true }))
  grabber.dispatchEvent(new app.window.PointerEvent('pointerup', { pointerId: 2, clientY: 630, bubbles: true }))
  assert.equal(box.style.transform, 'translateY(100%)', 'past the threshold the sheet slides out')
  await waitFor(() => !app.document.querySelector('.sheet'), 1000)
  assert.deepEqual(app.errors, [])
})

test('a provider group without a models list does not break the model seat', async (t) => {
  const app = createApp({ rpc: { '/api/session/modelCatalog': () => ({ groups: [{ id: 'p' }] }) } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'p', model: 'm1' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.c-input'))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/session/modelCatalog')))
  await sleep(60)
  assert.equal(app.document.querySelector('.hd .hd-model').textContent, 'm1', 'the seat falls back to the raw model name')
  // 目录到达后的重绘若在 modelSeatLabel 里抛错，会被 buildComposer 的 catch 记下：
  // 这条断言钉的是 `|| []` 分支走通，而不只是文案恰好已经是 m1。
  assert.deepEqual(app.errors, [])
})

test('cancelling a pending-path create cleans up the orphan without an archive toast', async (t) => {
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/workspace/create': () => ({ workspace: { workspaceId: 'w9', path: '/home/ubuntu' } }),
    '/api/session/create': () => ({ sessionId: 's9' }),
    '/api/workspace/archiveSession': () => ({ archivedSessionIds: ['s9'] }),
  } })
  t.after(() => app.dom.window.close())
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/commands/execute')) await gate
    return real(url, init)
  }
  await openFolderPicker(app)
  ;[...app.document.querySelectorAll('.sheet .cs-create')].find((b) => b.textContent.includes('Create workspace and session')).click()
  await waitFor(() => app.document.querySelector('.cs-create').disabled)
  await sleep(60)
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => app.calls.some((c) => c.path.endsWith('/api/workspace/archiveSession')))
  const toasts = watchToasts(app)
  release()
  await sleep(80)
  assert.deepEqual(toasts, [], 'orphan cleanup is not a decision the user made: no "Archived" toast')
  assert.equal(app.document.querySelector('.sheet'), null)
})

test('a failed new folder is announced and the create button re-enabled', async (t) => {
  const app = createApp({ rpc: {
    '/api/directoryPicker/list': () => DIR_LIST,
    '/api/directoryPicker/createDirectory': () => ({ __error: 'EEXIST' }),
  } })
  t.after(() => app.dom.window.close())
  await openNewSheet(app)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New workspace')).click()
  await waitFor(() => app.document.querySelector('.sheet .dir-row'))
  const toasts = watchToasts(app)
  ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('New folder')).click()
  await waitFor(() => app.document.querySelector('.dir-newform input'))
  const input = app.document.querySelector('.dir-newform input')
  input.value = 'sub'
  const mk = app.document.querySelector('.dir-mk')
  mk.click()
  await waitFor(() => toasts.length === 1)
  assert.deepEqual(toasts, ['Failed to load folder'])
  assert.equal(mk.disabled, false)
  assert.ok(app.document.querySelector('.dir-newform'), 'the inline form stays for another try')
})

test('a rename reply does not close a sheet the user opened meanwhile', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/workspace/rename')) await gate
    return real(url, init)
  }
  const openRename = async () => {
    app.document.querySelectorAll('.ws-menu')[0].click()
    await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
    ;[...app.document.querySelectorAll('.sheet .sheet-item')].find((b) => b.textContent.includes('Rename workspace')).click()
    await waitFor(() => app.document.querySelector('.sheet input'))
    return app.document.querySelector('.sheet input')
  }
  // 第一段：回包前用户已 Esc 关掉面板、打开了设置面板
  const input = await openRename()
  input.value = 'Renamed W One'
  input.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  ;[...app.document.querySelectorAll('.sheet-actions button')].find((b) => !b.textContent.includes('Cancel')).click()
  await sleep(40)
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  release()
  await sleep(60)
  assert.ok(app.document.querySelector('.sheet .sheet-item.danger'), 'the settings sheet the user opened stays open')
  // 第二段：回包前打开了另一个面板（会话操作）
  release = null
  const gate2 = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/workspace/rename')) await gate2
    return real(url, init)
  }
  const input2 = await openRename()
  input2.value = 'Renamed again'
  input2.dispatchEvent(new app.window.Event('input', { bubbles: true }))
  ;[...app.document.querySelectorAll('.sheet-actions button')].find((b) => !b.textContent.includes('Cancel')).click()
  await sleep(40)
  // 另一个面板用新建会话面板（长按路径在 jsdom 下不稳，设置面板第一段已用）
  app.document.querySelector('.hd button[aria-label="New session"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  release()
  await sleep(60)
  assert.ok([...app.document.querySelectorAll('.sheet .sheet-item')].some((b) => b.textContent.includes('New workspace')), 'the new-session sheet opened meanwhile stays open')
})

test('a late effort reply does not close a sheet the user opened meanwhile', async (t) => {
  const app = createApp({ rpc: {
    'session/modelCatalog': () => ({ groups: [{ id: 'prov1', models: [{
      id: 'm1', name: 'Model One', model: 'm1',
      reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    }] }] }),
  } })
  t.after(() => app.dom.window.close())
  await openChat(app)
  app.ws.emit('sf-s1', {
    type: 'snapshot', header: { running: false }, cursor: 10, hasMore: false,
    projections: { values: { modelSelection: { next: { provider: 'prov1', model: 'm1', reasoningEffort: 'low' } } } },
    records: [],
  })
  await waitFor(() => app.document.querySelector('.hd .hd-model') && app.document.querySelector('.hd .hd-model').textContent === 'm1')
  const real = app.window.fetch.bind(app.window)
  let release
  const gate = new Promise((r) => { release = r })
  app.window.fetch = async (url, init) => {
    if (String(url).endsWith('/api/session/selectModel')) await gate
    return real(url, init)
  }
  app.document.querySelector('.hd .hd-model').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  app.document.querySelector('.sheet .sheet-item').click() // 当前模型 → 等级页
  await waitFor(() => app.document.querySelectorAll('.effort-chip').length === 2)
  ;[...app.document.querySelectorAll('.effort-chip')].find((c) => c.textContent === 'High').click()
  await sleep(40)
  // 回包前 Esc 关掉模型面板（等级页先回列表、再按一次关面板）、打开设置面板：
  // rename 与 effort 同一身份守卫（#39-1）
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await waitFor(() => !app.document.querySelector('.sheet'))
  app.document.querySelector('.hd button[aria-label="More"]').click()
  await waitFor(() => app.document.querySelector('.sheet .sheet-item'))
  release()
  await sleep(60)
  assert.ok([...app.document.querySelectorAll('.sheet .sheet-item')].some((b) => b.textContent.includes('Archive this session')), 'the session sheet opened meanwhile stays open')
  assert.equal(app.document.querySelectorAll('.effort-chip').length, 0, 'no effort chips flashed back in')
  assert.deepEqual(app.errors.filter((e) => !String(e).includes('[selectModel effort]')), [])
})

test('landmarks: banner, search, one main per view, chat log, composer region (#41-3/4)', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  const mains = () => [...app.document.querySelectorAll('[role]')]
    .filter((n) => n.getAttribute('role').split(' ').includes('main'))
  // 列表页：banner + search + .list 当 main
  assert.equal(app.document.querySelector('.hd').getAttribute('role'), 'banner')
  assert.equal(app.document.querySelector('.search-row').getAttribute('role'), 'search')
  assert.equal(app.document.querySelector('.list').getAttribute('role'), 'main')
  assert.equal(mains().length, 1, 'list view has exactly one main')
  // 会话页：.chat 兼 main 与 log，composer 是 region
  await openChat(app)
  emitSnapshot(app, [])
  await waitFor(() => app.document.querySelector('.chat'))
  const box = app.document.querySelector('.chat')
  assert.match(box.getAttribute('role'), /\bmain\b/, 'chat view keeps a main')
  const log = app.document.querySelector('.chat-log')
  assert.equal(log && log.getAttribute('role'), 'log', 'chat carries the log semantics (#41-4)')
  assert.equal(log && log.getAttribute('aria-live'), 'off', 'slices do not announce (#41-4)')
  assert.ok(box.contains(log), 'the log lives inside the main landmark')
  assert.equal(mains().length, 1, 'chat view has exactly one main')
  const composer = app.document.querySelector('.composer')
  assert.equal(composer.getAttribute('role'), 'region')
  assert.equal(composer.getAttribute('aria-label') !== '', true, 'composer is labelled')
  // 回列表：main 仍在且不残留会话页的 log
  app.window.history.replaceState(null, '', '#/')
  app.window.dispatchEvent(new app.window.Event('hashchange'))
  await waitFor(() => app.document.querySelector('.list'))
  assert.equal(app.document.querySelector('.list').getAttribute('role'), 'main')
})

test('picking Full access runs the acknowledge gate and only applies the preset after Enable', async (t) => {
  const app = createApp({ rpc: { '/api/directoryPicker/list': () => DIR_LIST } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)
  const fullAccess = () => [...app.document.querySelectorAll('.sheet .cs-perm')].find((b) => b.textContent.includes('Full access'))
  fullAccess().click()
  // #48-1：整函数此前无用例——确认框结构、Enable 的勾选门、取消不落定、启用才落定
  await waitFor(() => app.document.querySelector('.cs-confirm-title'))
  assert.match(app.document.querySelector('.cs-confirm-title').textContent, /完全权限|Full access/)
  const cancel = [...app.document.querySelectorAll('.cs-confirm .btn-ghost')][0]
  const enable = [...app.document.querySelectorAll('.cs-confirm .btn-primary')][0]
  assert.equal(enable.disabled, true, 'Enable waits for the acknowledge checkbox')
  app.document.querySelector('.cs-ack-box').click()
  assert.equal(enable.disabled, false, 'checking the acknowledge box unlocks Enable')
  cancel.click()
  await waitFor(() => !app.document.querySelector('.cs-confirm-title'))
  assert.ok(!app.document.querySelector('.sheet .cs-perm.active').textContent.includes('Full access'), 'Cancel leaves the preset alone')
  fullAccess().click()
  await waitFor(() => app.document.querySelector('.cs-confirm-title'))
  app.document.querySelector('.cs-ack-box').click()
  ;[...app.document.querySelectorAll('.cs-confirm .btn-primary')][0].click()
  await waitFor(() => !app.document.querySelector('.cs-confirm-title'))
  assert.ok(app.document.querySelector('.sheet .cs-perm.active').textContent.includes('Full access'), 'Enable applies the preset')
  assert.deepEqual(app.errors, [])
})

test('the modal focus trap wraps Tab at both ends and parks focus when nothing is focusable', async (t) => {
  const app = createApp({ rpc: { '/api/directoryPicker/list': () => DIR_LIST } })
  t.after(() => app.dom.window.close())
  await openFolderPicker(app)
  ;[...app.document.querySelectorAll('.sheet .cs-perm')].find((b) => b.textContent.includes('Full access')).click()
  await waitFor(() => app.document.querySelector('.cs-confirm-title'))
  // 确认壳有 checkbox + 取消 + 启用，可聚焦 ≥2 才测得了回绕——模型面板只有
  // close 一个按钮，first===last，两端回绕断言会空转（#50-1 初审发现）。
  for (const b of app.document.querySelectorAll('.cs-confirm button, .cs-confirm input')) {
    Object.defineProperty(b, 'offsetWidth', { configurable: true, get: () => 10 })
  }
  const focusables = () => [...app.document.querySelectorAll('.cs-confirm button, .cs-confirm input')].filter((b) => b.tabIndex >= 0 && !b.disabled)
  assert.ok(focusables().length >= 2, 'the shell has at least two focusables for wrap testing')
  const first = focusables()[0]
  const last = focusables()[focusables().length - 1]
  // 两端回绕：最后一个上 Tab 回第一个，第一个上 Shift+Tab 去最后一个
  last.focus()
  last.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  assert.equal(app.document.activeElement, first, 'Tab on the last focusable wraps to the first')
  first.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
  assert.equal(app.document.activeElement, last, 'Shift+Tab on the first wraps to the last')
  // 焦点在壳外：Tab 也进壳（!inside 回绕）
  app.document.body.focus()
  app.document.dispatchEvent(new app.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  assert.equal(app.document.activeElement, first, 'Tab from outside the shell lands on the first focusable')
  // 无可聚焦：全部禁掉 → preventDefault + 焦点停到壳盒（tabindex=-1）
  for (const b of focusables()) b.tabIndex = -1
  const box = app.document.querySelector('.cs-confirm')
  const ev = new app.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
  app.document.dispatchEvent(ev)
  assert.equal(ev.defaultPrevented, true, 'Tab is consumed when nothing is focusable')
  assert.equal(app.document.activeElement, box, 'focus parks on the dialog box itself')
  assert.deepEqual(app.errors, [])
})

test('an explicit saved language seeds the host first-frame cookie', async (t) => {
  const app = createApp({ storage: { 'dsh-web-mobile-pmsfh:lang': 'en' } })
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelector('.hd h1'))
  assert.match(app.document.cookie, /(?:^|;\s*)dsh-web-mobile-pmsfh-lang=en(?:;|$)/)
  assert.deepEqual(app.errors, [])
})

test('open sheets re-anchor to the visual viewport', async (t) => {
  const app = createApp()
  t.after(() => app.dom.window.close())
  await waitFor(() => app.document.querySelectorAll('.srow').length === 3)
  Object.defineProperty(app.window, 'visualViewport', {
    configurable: true,
    value: { height: 400, offsetTop: 20, addEventListener() {}, removeEventListener() {} },
  })
  app.document.querySelector('.hd button[aria-label="Settings"]').click()
  await waitFor(() => app.document.querySelector('.sheet'))
  const mask = app.document.querySelector('.mask')
  const sheet = app.document.querySelector('.sheet')
  assert.equal(mask.style.top, '20px')
  assert.equal(mask.style.height, '400px')
  assert.equal(mask.style.bottom, 'auto')
  assert.equal(sheet.style.maxHeight, '288px')
})
