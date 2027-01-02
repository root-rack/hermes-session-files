// Loads the plugin in jsdom with real React, a stand-in SDK and a fake desktop bridge.
// Usage: JSDOM_DIR=<dir holding node_modules with jsdom, react, react-dom> node --test tests/plugin.test.mjs
//   e.g. JSDOM_DIR=/absolute/dir/node_modules
// jsdom has no layout: this checks logic, requests and DOM, not the look.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

const require = createRequire((process.env.JSDOM_DIR ?? '.') + '/x.js')
const { JSDOM } = require('jsdom')
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'navigator', 'Node', 'HTMLElement', 'Range']) {
  Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const React = require('react')
const { createRoot } = require('react-dom/client')

const SOURCE = readFileSync(new URL('../desktop/plugin.js', import.meta.url), 'utf8')
const Composer = React.createContext({ sessionId: null })
const sdk = {
  PANES_AREA: 'panes', PALETTE_AREA: 'palette', COMPOSER_AREAS: { top: 'composer.top' },
  useComposerSession: () => React.useContext(Composer), host: null,
  // The app's settings rows, as far as the page uses them.
  ListRow: ({ title, description, action }) => React.createElement('div', { className: 'row' },
    React.createElement('b', null, title), React.createElement('p', null, description), action),
  ToggleRow: ({ label, description, checked, onChange }) => React.createElement('div', { className: 'row' },
    React.createElement('b', null, label), React.createElement('p', null, description),
    React.createElement('button', { role: 'switch', 'aria-label': label, 'aria-checked': checked, onClick: () => onChange(!checked) })),
  SegmentedControl: ({ options, value, onChange }) => options.map(o =>
    React.createElement('button', { key: o.id, className: 'seg', 'aria-pressed': o.id === value, onClick: () => onChange(o.id) }, o.label))
}
sdk.MessageTextContent = ({ text, previewOnly, media }) => React.createElement('pre', { className: 'md', 'data-safe': String(previewOnly && !media) }, text)
globalThis.__sdk = sdk
globalThis.__react = React
const loaded = await import('data:text/javascript,' + encodeURIComponent(SOURCE
  .replace("import * as SDK from '@hermes/plugin-sdk'", 'const SDK = globalThis.__sdk')
  .replace("import * as React from 'react'", 'const React = globalThis.__react')))
const plugin = loaded.default
const { parseDiff, splitRows, pickLines, rangeLabel, formatMessage, unquotePath, cleanPreview, splitPatch, commandDirs, goalPhrase, profileOfDb, textColumns, heightIndex, describeFile } = loaded

const DIFF = `diff --git a/a.js b/a.js
index 111..222 100644
--- a/a.js
+++ b/a.js
@@ -10,4 +10,5 @@ function f() {
 keep
--- old dashes
-second
+++ new pluses
+<img src=x onerror=alert(1)>
+third
 tail
\\ No newline at end of file
`

const atom = initial => {
  let value = initial
  const listeners = new Set()
  return {
    get: () => value,
    set(next) { value = next; for (const fn of [...listeners]) fn(next) },
    listen(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    size: () => listeners.size
  }
}

const settle = () => React.act(async () => { for (let i = 0; i < 30; i++) await new Promise(r => setImmediate(r)) })

async function boot({ visible = true, files, diffs = {}, respond, host: hostPatch, state: statePatch, tab = 'uncommitted', settings } = {}) {
  document.body.innerHTML = ''
  const env = { requests: [], inserted: [], events: {}, contributions: [], composerOk: true, store: {}, closers: new Map(), opens: 0, disposers: [], pane: null }
  env.store.prefs = { tab }
  if (settings) env.store.settings = settings
  const $visible = atom(visible)
  const state = {
    cwd: atom('/repo/sub'), activeSessionId: atom('s1'), focusedSessionId: atom('s1'),
    focusedStoredSessionId: atom('stored1'), focusedSessionOwner: atom(null),
    connectionId: atom('vm'), profile: atom('default'), ...statePatch
  }
  files ??= [{ path: 'a.js', status: 'M', added: 3, removed: 2 }, { path: 'b.js', status: 'M', added: 1, removed: 0 }]
  env.files = files
  env.diffs = { 'a.js': DIFF, 'b.js': '@@ -0,0 +1 @@\n+only\n', ...diffs }
  window.hermesDesktop = {
    api: async request => {
      env.requests.push(request)
      const url = new URL(request.path, 'http://x')
      const override = respond?.(url, env)
      if (override !== undefined) return override
      if (url.pathname === '/api/profiles') return { profiles: [{ name: 'default', display_name: 'Helper' }, { name: 'coder', display_name: '' }, { name: 'reviewer' }] }
      if (url.pathname === '/api/fs/git-root') return { root: '/repo' }
      if (url.pathname === '/api/fs/stat') return { size: env.size ?? 10 }
      if (url.pathname === '/api/git/status') {
        const untracked = env.files.filter(f => f.status === '?').length
        return { changed: env.files.length, untracked, files: env.files.map(f => ({ path: f.path, untracked: f.status === '?' })) }
      }
      if (url.pathname === '/api/git/review/list') return { files: env.files, base: 'abc' }
      if (url.pathname === '/api/git/review/rev-parse') return { sha: 'deadbeefcafe' }
      if (url.pathname.endsWith('diff')) return { diff: env.diffs[url.searchParams.get('file')] ?? '' }
      throw new Error('unexpected ' + request.path)
    }
  }
  sdk.host = {
    state,
    paneVisibility: () => $visible,
    revealPane: id => { env.revealed = id },
    // As the app's sdk/open-workspace.ts: its own pane id, and a closer for the tab's X.
    openWorkspace: (key, options) => {
      const id = `plugin-workspace:${key}`
      const close = () => {
        if (!env.closers.delete(id)) return
        env.pane = null
        options.onClose?.()
      }
      env.closers.set(id, close)
      env.pane = { id, ...options }
      env.opens++
      return close
    },
    composer: { insertText: async (sid, text) => { env.inserted.push([sid, text]); return env.composerOk } },
    ...hostPatch
  }
  const ctx = {
    register: c => env.contributions.push(c),
    onEvent: (type, fn) => { env.events[type] = fn },
    onDispose: fn => env.disposers.push(fn),
    registerSettingsPage: page => { env.settingsPage = page },
    storage: { get: (k, fallback) => env.store[k] ?? fallback, set: (k, v) => { env.store[k] = v } }
  }
  plugin.register(ctx)
  Object.assign(env, { $visible, state, ctx })
  env.show = () => env.contributions.find(c => c.area === 'palette').data.run()
  env.mount = async () => {
    if (!env.pane) env.show()
    const container = document.body.appendChild(document.createElement('div'))
    env.root = createRoot(container)
    await React.act(async () => env.root.render(env.pane.render()))
    await settle()
  }
  env.unmount = () => React.act(async () => env.root.unmount())
  // The tab's X, as closeTreePane in the app: a registered closer wins. Without one, a plugin
  // that owns a single pane gets disabled.
  env.pressX = async () => {
    const close = env.closers.get(env.pane.id)
    if (!close) { env.disabled = true; return }
    close()
    await env.unmount() // the app drops the pane's React tree with its contribution
  }
  env.banner = env.contributions.find(c => c.area === 'composer.top')
  // One composer.top slot per session id, as the app mounts one per composer.
  env.composers = async (...ids) => {
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container)
    await React.act(async () => root.render(React.createElement(React.Fragment, null, ...ids.map(id =>
      React.createElement(Composer.Provider, { key: String(id), value: { sessionId: id } },
        React.createElement('section', { 'data-composer': String(id) }, env.banner.render()))))))
    await settle()
    return () => React.act(async () => root.unmount())
  }
  env.paths = () => env.requests.map(r => new URL(r.path, 'http://x').pathname)
  env.params = i => Object.fromEntries(new URL(env.requests.at(i).path, 'http://x').searchParams)
  env.emit = async (type, event) => { env.events[type]?.({ type, ...event }); await settle() }
  return env
}

const $ = s => document.querySelector(s)
const $$ = s => [...document.querySelectorAll(s)]
const click = async (node, init) => {
  assert.ok(node, 'element to click exists')
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, ...init }))
  await settle()
}
const byText = text => $$('button').find(b => b.textContent === text)
const labelled = label => $(`button[aria-label="${label}"]`)
const fileRow = path => $$('.hd-file').find(r => r.dataset.path === path)
const gutter = (index, side = '') => $(`[data-i="${index}"][data-side="${side}"]`)
// Rows are redrawn on each selection, so targets are looked up at click time.
const comment = async (note, from, to) => {
  await click(from())
  if (to) await click(to(), { shiftKey: true })
  $('textarea').value = note
  await click(byText('Comment'))
}

test('parseDiff numbers both sides and keeps ---/+++ content inside a hunk', () => {
  const { lines, binary } = parseDiff(DIFF)
  assert.deepEqual(lines.map(l => [l.t, l.o, l.n, l.s]).slice(1), [
    [' ', 10, 10, 'keep'], ['-', 11, 0, '-- old dashes'], ['-', 12, 0, 'second'],
    ['+', 0, 11, '++ new pluses'], ['+', 0, 12, '<img src=x onerror=alert(1)>'], ['+', 0, 13, 'third'], [' ', 13, 14, 'tail']
  ])
  assert.equal(binary, false)
  assert.equal(parseDiff('diff --git a/x b/x\nBinary files a/x and b/x differ\n').binary, true)
})

test('splitRows pairs removed with added and pads the longer side', () => {
  const rows = splitRows(parseDiff(DIFF).lines)
  assert.deepEqual(rows, [[0, 0], [1, 1], [2, 4], [3, 5], [-1, 6], [7, 7]])
})

test('labels, side filtering and the composer message', () => {
  const { lines } = parseDiff(DIFF)
  assert.equal(rangeLabel(pickLines(lines, { a: 5, b: 1, side: null }), null), 'lines 10-12')
  assert.equal(rangeLabel(pickLines(lines, { a: 2, b: 3, side: null }), null), 'old lines 11-12')
  assert.equal(rangeLabel(pickLines(lines, { a: 1, b: 7, side: 'old' }), 'old'), 'old lines 10-13')
  assert.deepEqual(pickLines(lines, { a: 1, b: 7, side: 'new' }).map(p => p.l.t), [' ', '+', '+', '+', ' '])
  const text = formatMessage([{ file: 'x.md', label: 'line 1', scope: 'Branch', quote: ['+```js'], note: 'why' }])
  assert.equal(text, 'Review comments (1):\n\n1. x.md, line 1 (Branch)\n````diff\n+```js\n````\nwhy')
})

test('C-quoted paths from the host are decoded before use', async () => {
  assert.equal(unquotePath(String.raw`"d\303\274 \"q\".txt"`), 'dü "q".txt')
  assert.equal(unquotePath('plain ü.txt'), 'plain ü.txt')
  const env = await boot({ files: [{ path: String.raw`"\303\274.js"`, status: 'M', added: 1, removed: 0 }] })
  await env.mount()
  await click(fileRow('ü.js'))
  assert.equal(env.params(-1).file, 'ü.js')
  await env.unmount()
})

test('fails closed when a host API is missing', async () => {
  const warn = console.warn
  let warned = 0
  console.warn = () => { warned++ }
  try {
    for (const patch of [{ paneVisibility: undefined }, { state: {} }, { openWorkspace: undefined }]) {
      const env = await boot({ host: patch })
      assert.equal(env.contributions.length, 0)
    }
    const env = await boot()
    env.contributions.length = 0
    delete window.hermesDesktop
    plugin.register(env.ctx)
    assert.equal(env.contributions.length, 0)
    assert.equal(warned, 4)
  } finally { console.warn = warn }
})

test('opens no pane until asked and requests nothing until it is visible', async () => {
  const env = await boot({ visible: false })
  assert.equal(env.opens, 0)
  assert.equal(env.contributions.some(c => c.area === 'panes'), false, 'a registered pane would disable the plugin on X')
  env.show()
  assert.deepEqual([env.pane.id, env.pane.title, env.pane.dock], ['plugin-workspace:hermes-session-files', 'Viewer', { pane: 'workspace', pos: 'right' }])
  env.show()
  assert.equal(env.opens, 1, 'an open pane is revealed, not opened again')
  assert.equal(env.revealed, 'plugin-workspace:hermes-session-files')
  await env.emit('message.start', { session_id: 's1' })
  await env.emit('message.complete', { session_id: 's1' })
  await env.mount()
  env.state.cwd.set('/other')
  await settle()
  assert.equal(env.requests.length, 0)
  env.$visible.set(true)
  await settle()
  assert.deepEqual(env.paths(), ['/api/fs/git-root', '/api/git/review/list'])
  await env.unmount()
})

test('fetches a diff only when a file is opened, one request, GET only', async () => {
  const env = await boot()
  await env.mount()
  assert.deepEqual(env.paths(), ['/api/fs/git-root', '/api/git/review/list'])
  await click(fileRow('a.js'))
  assert.equal(env.paths().length, 3)
  assert.equal(env.paths()[2], '/api/git/file-diff')
  assert.deepEqual(env.params(2), { path: '/repo', file: 'a.js' })
  for (const r of env.requests) {
    assert.deepEqual(Object.keys(r).sort(), ['connectionId', 'path', 'profile'])
    assert.equal(r.connectionId, 'vm')
  }
  assert.deepEqual($$('.hd-diff .hd-row')[1].textContent, '1010 keep')
  assert.equal($('.hd-diff img'), null, 'diff text is never parsed as HTML')
  assert.match($('.hd-diff').textContent, /<img src=x onerror=alert\(1\)>/)
  await env.unmount()
})

test('a hidden pane or window ignores changes, then refreshes once when shown', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  env.requests.length = 0
  env.$visible.set(false)
  await env.emit('message.complete', { session_id: 's1' })
  env.state.focusedSessionId.set('s1')
  await settle()
  assert.equal(env.requests.length, 0)
  env.$visible.set(true)
  await settle()
  assert.deepEqual(env.paths(), ['/api/fs/git-root', '/api/git/review/list', '/api/git/file-diff'])
  await env.unmount()
})

test('comments across files go to the composer once, and are kept if it refuses', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await comment('range note', () => gutter(2), () => gutter(5))
  assert.equal($$('.hd-marked').length, 4)
  await click(fileRow('b.js'))
  await comment('second file', () => gutter(1))
  assert.equal(env.inserted.length, 0)
  env.composerOk = false
  await click(byText('Add 2 comments'))
  assert.match($('.hd').textContent, /Comments kept/)
  env.composerOk = true
  await click(byText('Add 2 comments'))
  assert.equal(env.inserted.length, 2)
  const [target, text] = env.inserted[1]
  assert.equal(target, 'stored1')
  assert.equal(text, 'Review comments (2):\n\n'
    + '1. a.js, lines 11-12 (Uncommitted)\n```diff\n--- old dashes\n-second\n+++ new pluses\n+<img src=x onerror=alert(1)>\n```\nrange note\n\n'
    + '2. b.js, line 1 (Uncommitted)\n```diff\n+only\n```\nsecond file')
  assert.equal($$('.hd-item').length, 0)
  assert.equal($$('.hd-marked').length, 0)
  await env.unmount()
})

test('unified view keeps the diff marker apart from the line text', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  const row = $$('.hd-diff .hd-row').find(r => r.querySelector('.hd-sign')?.textContent === '-')
  assert.equal(row.querySelector('.hd-code').textContent, '-- old dashes')
  await env.unmount()
})

test('split view shows both sides and a selection stays on its side', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(labelled('Split view'))
  assert.equal(env.store.prefs.split, true)
  const row = $$('.hd-diff .hd-rows > .hd-row')[2]
  assert.deepEqual([...row.children].map(c => c.textContent), ['11--- old dashes', '11+++ new pluses'])
  await comment('old side', () => gutter(1, 'old'), () => gutter(3, 'old'))
  await click(byText('Add 1 comment'))
  assert.match(env.inserted[0][1], /a\.js, old lines 10-12 .*\n```diff\n keep\n--- old dashes\n-second\n```/)
  await env.unmount()
})

const mouse = async (type, node, init) => {
  assert.ok(node, 'element for the mouse exists')
  const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, buttons: type === 'mouseup' ? 0 : 1, ...init })
  node.dispatchEvent(event)
  await settle()
  return event
}

test('dragging over line numbers selects a range; the box opens focused on release', async () => {
  const env = await boot()
  await env.mount()
  assert.equal($('.hd-hint').hidden, true, 'no diff, no hint')
  await click(fileRow('a.js'))
  assert.equal($('.hd-hint').textContent, 'Click a line, or drag over line numbers, to comment')
  assert.equal($('.hd-hint').hidden, false)

  const pressed = gutter(2)
  assert.equal((await mouse('mousedown', pressed)).defaultPrevented, true, 'no text selection')
  // Over the code, not the number: the row counts.
  await mouse('mousemove', gutter(5).parentElement.querySelector('.hd-code'))
  assert.equal($$('.hd-diff .hd-sel').length, 4)
  assert.equal($('.hd-editor').hidden, true, 'the editor waits for the release')
  assert.equal(pressed.isConnected, false, 'rows were redrawn mid-drag')
  await mouse('mouseup', gutter(4))
  assert.equal($$('.hd-diff .hd-sel').length, 3)
  assert.equal($('.hd-editor').hidden, false)
  assert.equal($('.hd-hint').hidden, true)
  assert.equal(document.activeElement, $('textarea'))
  await click(gutter(4)) // the click a browser may send after the release
  assert.equal($$('.hd-diff .hd-sel').length, 3)

  // Shift-drag keeps the start, and a release outside the pane ends it.
  await mouse('mousedown', gutter(5), { shiftKey: true })
  await mouse('mousemove', gutter(6))
  await mouse('mouseup', document.body)
  assert.equal($$('.hd-diff .hd-sel').length, 5)
  // Upwards. A release no mouseup reported is noticed on the next move.
  await mouse('mousedown', gutter(5))
  await mouse('mousemove', gutter(3))
  await mouse('mousemove', gutter(1), { buttons: 0 })
  await mouse('mousemove', gutter(1))
  assert.equal($$('.hd-diff .hd-sel').length, 3, 'the drag is over')

  // A plain press and release is still a click; another button starts nothing.
  await mouse('mousedown', gutter(2))
  await mouse('mouseup', gutter(2))
  await click(gutter(2))
  assert.equal($$('.hd-diff .hd-sel').length, 1)
  await mouse('mousedown', gutter(2), { button: 2, buttons: 2 })
  await mouse('mousemove', gutter(5))
  assert.equal($$('.hd-diff .hd-sel').length, 1)
  await env.unmount()
})

const code = (index, side = '') => gutter(index, side)?.parentElement.querySelector('.hd-code')
const sign = (index, side = '') => gutter(index, side)?.parentElement.querySelector('.hd-sign')
/** Press, release and click in place, as a browser sends them. */
const tap = async (find, init) => {
  const down = await mouse('mousedown', find(), init)
  await mouse('mouseup', find(), init)
  await mouse('click', find(), init)
  return down
}

test('a click anywhere on a line selects it; Shift-click extends', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  assert.equal((await tap(() => code(2))).defaultPrevented, false, 'text stays selectable')
  assert.equal($$('.hd-diff .hd-sel').length, 1)
  assert.equal(document.activeElement, $('textarea'))
  assert.equal((await tap(() => sign(4), { shiftKey: true })).defaultPrevented, true)
  assert.equal($$('.hd-diff .hd-sel').length, 3)
  await tap(() => code(5).firstChild, { shiftKey: true })
  assert.equal($$('.hd-diff .hd-sel').length, 4)
  await tap(() => $('.hd-diff .hd-hunk .hd-code'))
  assert.equal($$('.hd-diff .hd-sel').length, 4, 'a hunk header is not a line')

  // Split: the clicked side.
  await click(labelled('Split view'))
  await tap(() => code(1, 'old'))
  await tap(() => code(3, 'old'), { shiftKey: true })
  assert.deepEqual($$('.hd-diff .hd-sel').map(c => c.dataset.half), ['old', 'old', 'old'])
  await tap(() => sign(5, 'new'))
  assert.deepEqual($$('.hd-diff .hd-sel').map(c => c.dataset.half), ['new'])
  assert.match($('.hd style').textContent, /\.hd-row:has\(>\[data-i\]\):hover\{/)
  await env.unmount()
})

const textOf = (index, side = '') => code(index, side).firstChild.firstChild
/** A drag across line text, as jsdom can have it: the selection is set by hand before the release. */
const textDrag = async (from, to, { side = '', fromAt = 0, toAt = 3, release } = {}) => {
  await mouse('mousedown', code(from, side))
  document.getSelection().setBaseAndExtent(textOf(from, side), fromAt, textOf(to, side), toAt)
  const held = String(document.getSelection())
  await mouse('mouseup', release?.() ?? code(to, side))
  return held
}

test('a drag across line text keeps the highlight and opens the box without focus', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  t.after(() => document.getSelection().removeAllRanges())
  const nodes = [textOf(2), textOf(4)]
  const held = await textDrag(2, 4)
  assert.equal($('.hd-editor').hidden, false)
  assert.equal($$('.hd-diff .hd-sel').length, 3)
  assert.notEqual(document.activeElement, $('textarea'))
  assert.deepEqual([textOf(2), textOf(4)], nodes, 'the highlighted rows were not replaced')
  assert.equal(String(document.getSelection()), held)
  await mouse('click', code(4))
  assert.equal($$('.hd-diff .hd-sel').length, 3, 'the click after the release changes nothing')

  // Upwards, and a release outside the pane. The line reached at offset 0 has nothing highlighted.
  document.getSelection().removeAllRanges()
  await textDrag(6, 3, { fromAt: 0, toAt: 2, release: () => document.body })
  assert.equal($$('.hd-diff .hd-sel').length, 3, 'lines 3 to 5')
  assert.match($('.hd-editor').textContent, /a\.js, /)

  // Text selected earlier does not block a later click, which focuses as before.
  await tap(() => sign(4))
  assert.equal($$('.hd-diff .hd-sel').length, 1)
  assert.equal(document.activeElement, $('textarea'))
  await env.unmount()
})

test('a split text drag selects on the side it started on', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(labelled('Split view'))
  t.after(() => document.getSelection().removeAllRanges())
  const off = () => [...$('.hd-diff').classList].filter(c => c.startsWith('hd-only'))
  await textDrag(1, 3, { side: 'old' })
  assert.deepEqual(off(), ['hd-only-old'])
  assert.deepEqual($$('.hd-diff .hd-sel').map(c => c.dataset.half), ['old', 'old', 'old'])
  assert.match($('.hd-editor').textContent, /old lines 10-12/)
  document.getSelection().removeAllRanges()
  await textDrag(4, 6, { side: 'new' })
  assert.deepEqual(off(), ['hd-only-new'])
  assert.deepEqual($$('.hd-diff .hd-sel').map(c => c.dataset.half), ['new', 'new', 'new'])
  assert.match($('.hd style').textContent, /\.hd-only-old \.hd-row>\.hd-row:last-child,\.hd-only-new \.hd-row>\.hd-row:first-child\{user-select:none\}/)
  await env.unmount()
})

test('diff line text stays selectable under the app\'s body{user-select:none}', async t => {
  // apps/desktop/src/styles.css turns selection off on body, so the plugin has to opt its rows in.
  const app = document.head.appendChild(document.createElement('style'))
  app.textContent = 'body{-webkit-user-select:none;user-select:none}'
  t.after(() => app.remove())
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  // jsdom cascades user-select but does not inherit it: the nearest ancestor with a value decides.
  const selectable = node => {
    for (let at = node; at; at = at.parentElement) {
      const value = window.getComputedStyle(at).userSelect
      if (value && value !== 'auto') return value !== 'none'
    }
    return true
  }
  assert.equal(selectable(document.body), false, 'the app rule applies')
  assert.deepEqual([code(2).firstChild, code(4).firstChild, $('.hd-diff .hd-hunk .hd-code')].map(selectable), [true, true, true])
  assert.deepEqual([gutter(2), sign(2)].map(selectable), [false, false], 'numbers and signs stay out')

  await click(labelled('Split view'))
  const texts = () => [code(1, 'old').firstChild, code(5, 'new').firstChild].map(selectable)
  assert.deepEqual(texts(), [true, true])
  assert.deepEqual([gutter(1, 'old'), sign(1, 'old'), gutter(5, 'new'), sign(5, 'new')].map(selectable), [false, false, false, false])
  await mouse('mousedown', code(1, 'old'))
  assert.deepEqual(texts(), [true, false], 'the other side is out')
  await mouse('mouseup', code(1, 'old'))
  await mouse('mousedown', code(5, 'new'))
  assert.deepEqual(texts(), [false, true])
  await mouse('mouseup', code(5, 'new'))
  await env.unmount()
})

test('highlighted rows stay drawn while the list scrolls away, wrapped or not', async t => {
  const n = 500
  const env = await boot({ diffs: { 'a.js': `@@ -1,${n} +0,0 @@\n` + '-x\n'.repeat(n) } })
  await env.mount()
  await click(fileRow('a.js'))
  t.after(() => document.getSelection().removeAllRanges())
  const scroll = async top => {
    $('.hd-diff').scrollTop = top
    $('.hd-diff').dispatchEvent(new window.Event('scroll'))
    await settle()
  }
  for (const wrapped of [false, true]) {
    if (wrapped) await click(labelled('Wrap long lines'))
    await scroll(0)
    document.getSelection().removeAllRanges()
    const node = textOf(1)
    await textDrag(1, 3, { toAt: 1 })
    const held = String(document.getSelection())
    await scroll(300 * 18)
    assert.equal(textOf(1), node, `wrapped ${wrapped}`)
    assert.ok(gutter(310))
    assert.equal(String(document.getSelection()), held)
    // Without a highlight the list is a window again.
    document.getSelection().removeAllRanges()
    await scroll(301 * 18 + 400)
    assert.equal(gutter(1), null)
  }
  await env.unmount()
})

test('a text drag released outside the diff stops at the rows in view', async t => {
  const n = 500
  const env = await boot({ diffs: { 'a.js': `@@ -1,${n} +0,0 @@\n` + '-x\n'.repeat(n) } })
  await env.mount()
  await click(fileRow('a.js'))
  t.after(() => document.getSelection().removeAllRanges())
  const box = $('.hd-diff')
  const scroll = async top => {
    box.scrollTop = top
    box.dispatchEvent(new window.Event('scroll'))
    await settle()
  }
  // No layout: the view is taken as 600px, rows 0-33; rows up to 45 are drawn but unseen.
  const outside = () => document.body
  await textDrag(2, 45, { toAt: 1, release: outside })
  assert.match($('.hd-editor').textContent, /old lines 2-33/)
  // Released inside, everything highlighted counts.
  document.getSelection().removeAllRanges()
  await textDrag(2, 45, { toAt: 1 })
  assert.match($('.hd-editor').textContent, /old lines 2-45/)
  // Upwards, from a view starting at row 100: rows 88-99 are drawn above it.
  document.getSelection().removeAllRanges()
  await scroll(100 * 18)
  await textDrag(120, 89, { fromAt: 1, toAt: 0, release: outside })
  assert.match($('.hd-editor').textContent, /old lines 100-120/)
  // By position, when the browser still names a row as the target of a release above the diff.
  document.getSelection().removeAllRanges()
  box.getBoundingClientRect = () => ({ top: 50, bottom: 650 })
  await textDrag(120, 89, { fromAt: 1, toAt: 0 })
  assert.match($('.hd-editor').textContent, /old lines 100-120/)
  await env.unmount()
})

test('a half-typed comment keeps its lines when other text is highlighted', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  t.after(() => document.getSelection().removeAllRanges())
  const label = () => $('.hd-editor>.hd-note').textContent
  await tap(() => code(2))
  const first = label()
  $('textarea').value = 'half typed'
  const held = await textDrag(4, 6)
  assert.equal(label(), first)
  assert.equal($$('.hd-diff .hd-sel').length, 1)
  assert.equal(String(document.getSelection()), held, 'still there to copy')
  // A click still moves it, and an empty box follows a highlight.
  document.getSelection().removeAllRanges()
  await tap(() => sign(4))
  assert.notEqual(label(), first)
  $('textarea').value = ''
  await textDrag(5, 6)
  assert.equal($$('.hd-diff .hd-sel').length, 2)
  await env.unmount()
})

test('Esc during a number drag cancels the comment and ends the drag', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  const errors = [], report = e => { errors.push(e.message); e.preventDefault() }
  window.addEventListener('error', report)
  const live = new Set()
  const { addEventListener: add, removeEventListener: remove } = document
  document.addEventListener = (type, fn, o) => { live.add(fn); add.call(document, type, fn, o) }
  document.removeEventListener = (type, fn, o) => { live.delete(fn); remove.call(document, type, fn, o) }
  t.after(() => { delete document.addEventListener; delete document.removeEventListener; window.removeEventListener('error', report) })
  const escape = async node => {
    const event = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await React.act(async () => node.dispatchEvent(event))
    return event.defaultPrevented
  }

  // In the comment box, and with the focus outside it, where the app would cancel the running turn.
  for (const [moved, inBox] of [[true, true], [false, true], [true, false], [false, false]]) {
    await click(gutter(1))
    await mouse('mousedown', gutter(2))
    if (moved) await mouse('mousemove', gutter(4))
    assert.equal(await escape(inBox ? $('textarea') : document.body), true, `moved ${moved}, in box ${inBox}`)
    assert.equal(live.size, 0, `moved ${moved}`)
    await mouse('mousemove', gutter(5))
    await mouse('mouseup', gutter(5))
    await mouse('click', gutter(5))
    assert.deepEqual([errors, $$('.hd-diff .hd-sel').length, $('.hd-editor').hidden], [[], 0, true])
  }
  await tap(() => gutter(2)) // the next press works as before
  assert.equal($$('.hd-diff .hd-sel').length, 1)
  assert.equal(await escape(document.body), false, 'with no button held, Esc is left to the app')
  await env.unmount()
})

test('Esc during a text drag keeps the release from opening the box', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  t.after(() => document.getSelection().removeAllRanges())
  const escape = async node => {
    const event = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await React.act(async () => node.dispatchEvent(event))
    return event.defaultPrevented
  }
  // With no box open, then with one open and the key reaching it.
  for (const open of [false, true]) {
    document.getSelection().removeAllRanges()
    if (open) await tap(() => sign(1))
    await mouse('mousedown', code(2))
    document.getSelection().setBaseAndExtent(textOf(2), 0, textOf(4), 3)
    assert.equal(await escape(open ? $('textarea') : document.body), true, `open ${open}`)
    await mouse('mouseup', code(4))
    await mouse('click', code(4))
    assert.deepEqual([$$('.hd-diff .hd-sel').length, $('.hd-editor').hidden], [0, true], `open ${open}`)
  }
  document.getSelection().removeAllRanges()
  await textDrag(2, 4) // the next drag works as before
  assert.equal($$('.hd-diff .hd-sel').length, 3)
  assert.equal(await escape(document.body), false, 'after the release, Esc is left to the app')
  await env.unmount()
})

test('scrolling keeps the drawn rows as they are', async () => {
  const n = 500
  const env = await boot({ diffs: { 'a.js': `@@ -1,${n} +0,0 @@\n` + '-x\n'.repeat(n) } })
  await env.mount()
  await click(fileRow('a.js'))
  const row = gutter(30).parentElement
  $('.hd-diff').scrollTop = 20 * 18
  $('.hd-diff').dispatchEvent(new window.Event('scroll'))
  await settle()
  assert.equal(gutter(30).parentElement, row)
  await env.unmount()
})

test('unmounting during a text drag leaves no listener behind', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  const live = new Set()
  const { addEventListener: add, removeEventListener: remove } = document
  document.addEventListener = (type, fn, o) => { live.add(fn); add.call(document, type, fn, o) }
  document.removeEventListener = (type, fn, o) => { live.delete(fn); remove.call(document, type, fn, o) }
  t.after(() => { delete document.addEventListener; delete document.removeEventListener })
  await mouse('mousedown', code(2))
  assert.equal(live.size, 2)
  await env.unmount()
  assert.equal(live.size, 0)
})

test('a drag starts anywhere in the gutter: the sign and an empty number cell too', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  const drag = async (from, to) => {
    const down = await mouse('mousedown', from)
    await mouse('mousemove', to())
    await mouse('mouseup', to())
    assert.equal(down.defaultPrevented, true, 'no text selection')
    assert.equal(document.activeElement, $('textarea'), 'the box opens focused')
    const picked = $$('.hd-diff .hd-sel').length
    await click(byText('Cancel'))
    return picked
  }
  assert.equal(await drag(sign(2), () => sign(4)), 3, 'unified, by the signs')
  const empty = gutter(4) // the first of the row's two number cells: an added line has no old number
  assert.equal(empty.textContent, '')
  assert.equal(await drag(empty, () => gutter(6)), 3, 'unified, by an empty number cell')

  await click(labelled('Split view'))
  assert.equal(await drag(sign(1, 'old'), () => sign(3, 'old')), 3, 'split, old side')
  assert.equal(await drag(sign(4, 'new'), () => sign(6, 'new')), 3, 'split, new side')
  await env.unmount()
})

test('the selection is bordered at the top and bottom of each unbroken run, unified and split', async () => {
  // Two hunks, and an added line that leaves the old side of its split row empty.
  const env = await boot({ diffs: { 'a.js': '@@ -1,3 +1,4 @@\n a\n+b\n c\n d\n@@ -10,2 +11,2 @@\n e\n f\n' } })
  await env.mount()
  await click(fileRow('a.js'))
  const drag = async side => {
    await mouse('mousedown', gutter(1, side))
    await mouse('mousemove', gutter(7, side))
    await mouse('mouseup', gutter(7, side))
  }
  const borders = () => {
    const at = cls => $$(`.hd-diff .hd-sel${cls}`).map(n => Number(n.querySelector('[data-i]').dataset.i))
    return { selected: at(''), top: at('.hd-first'), bottom: at('.hd-last') }
  }
  await drag('')
  assert.deepEqual(borders(), { selected: [1, 2, 3, 4, 6, 7], top: [1, 6], bottom: [4, 7] })

  await click(labelled('Split view'))
  await drag('old')
  assert.deepEqual(borders(), { selected: [1, 3, 4, 6, 7], top: [1, 3, 6], bottom: [1, 4, 7] })
  await click(byText('Cancel'))
  await drag('new')
  assert.deepEqual(borders(), { selected: [1, 2, 3, 4, 6, 7], top: [1, 6], bottom: [4, 7] })
  await click(byText('Cancel'))
  assert.equal($$('.hd-diff .hd-first, .hd-diff .hd-last').length, 0)

  const css = $('.hd style').textContent
  assert.match(css, /\.hd-sel::after\{[^}]*border-width:0 2px\}\n\.hd-first::after\{border-top-width:2px\}\n\.hd-last::after\{border-bottom-width:2px\}/)
  await env.unmount()
})

test('a split drag stays on its side, and unmounting mid-drag leaves no listener behind', async t => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(labelled('Split view'))
  await mouse('mousedown', gutter(1, 'old'))
  await mouse('mousemove', gutter(5, 'new')) // other half of the row that holds old line 2
  await mouse('mouseup', gutter(5, 'new'))
  assert.deepEqual($$('.hd-diff .hd-sel').map(c => c.dataset.half), ['old', 'old', 'old'])
  assert.match($('.hd-editor').textContent, /old lines 10-12/)

  const live = new Set()
  const { addEventListener: add, removeEventListener: remove } = document
  document.addEventListener = (type, fn, o) => { live.add(fn); add.call(document, type, fn, o) }
  document.removeEventListener = (type, fn, o) => { live.delete(fn); remove.call(document, type, fn, o) }
  t.after(() => { delete document.addEventListener; delete document.removeEventListener })
  await mouse('mousedown', gutter(1, 'old'))
  assert.equal(live.size, 3)
  await env.unmount()
  assert.equal(live.size, 0)
})

test('a drag keeps its start after that row has scrolled out of the window', async () => {
  const n = 500
  const env = await boot({ diffs: { 'a.js': `@@ -1,${n} +0,0 @@\n` + '-x\n'.repeat(n) } })
  await env.mount()
  await click(fileRow('a.js'))
  await mouse('mousedown', gutter(1))
  const box = $('.hd-diff')
  box.scrollTop = 300 * 18
  box.dispatchEvent(new window.Event('scroll'))
  assert.equal(gutter(1), null)
  await mouse('mousemove', gutter(310))
  await mouse('mouseup', gutter(310))
  assert.match($('.hd-editor').textContent, /old lines 1-310/)
  await env.unmount()
})

test('the bar ends with the view pair and refresh as labelled SVG icons', async () => {
  const env = await boot()
  await env.mount()
  assert.deepEqual([...$('.hd-bar').children].map(n => n.textContent), ['Session', 'Uncommitted', 'Branch', 'Last commit', ''])
  const end = $('.hd-bar').lastElementChild
  assert.match($('.hd style').textContent, /\.hd-end\{[^}]*margin-left:auto/)
  assert.equal(end.className, 'hd-end')
  const icons = [...end.querySelectorAll('button')]
  assert.deepEqual(icons.map(b => [b.title, b.getAttribute('aria-label'), b.getAttribute('aria-pressed')]), [
    ['Wrap long lines', 'Wrap long lines', 'false'], ['Unified view', 'Unified view', 'true'], ['Split view', 'Split view', 'false'], ['Refresh', 'Refresh', null]
  ])
  assert.deepEqual([...end.children[1].children], icons.slice(1, 3), 'only the pair shares the border')
  for (const b of icons) {
    const svg = b.firstElementChild
    assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg')
    assert.deepEqual(['width', 'height', 'stroke'].map(a => svg.getAttribute(a)), ['14', '14', 'currentColor'])
    assert.ok(svg.children.length)
  }
  await click(fileRow('a.js'))
  const pressed = () => icons.slice(1, 3).map(b => b.getAttribute('aria-pressed'))
  const halves = () => $$('.hd-diff [data-half]').length
  await click(labelled('Unified view'))
  assert.deepEqual([pressed(), halves(), env.store.prefs], [['true', 'false'], 0, { tab: 'uncommitted' }], 'the active side changes nothing')
  env.requests.length = 0
  await click(labelled('Split view').querySelector('path'))
  await click(labelled('Split view'))
  assert.deepEqual([pressed(), env.store.prefs.split], [['false', 'true'], true])
  assert.ok(halves())
  assert.equal(env.requests.length, 0)
  await env.unmount()
  await env.mount()
  assert.equal(labelled('Split view').getAttribute('aria-pressed'), 'true')
  await click(labelled('Unified view'))
  assert.equal(env.store.prefs.split, false)
  await env.unmount()
})

// jsdom has no layout: give the diff a width, a 7px character and row heights worked out from the text.
function layout(t, { width = 700, rowHeight } = {}) {
  const size = { width, rows: 0 }
  const proto = window.HTMLElement.prototype
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return this.classList.contains('hd-diff') ? size.width : 0 } })
  proto.getBoundingClientRect = function () {
    if (this.classList.contains('hd-probe')) return { width: this.textContent.length * 7, height: 18 }
    if (!this.classList.contains('hd-row') || !this.closest('.hd-wrap')) return { width: 0, height: 0 }
    size.rows++
    return { width: size.width, height: rowHeight?.(this) ?? 0 }
  }
  const observers = []
  globalThis.ResizeObserver = class {
    constructor(fn) { observers.push(fn) }
    observe() {}
    disconnect() {}
  }
  t.after(() => { delete proto.clientWidth; delete proto.getBoundingClientRect; delete globalThis.ResizeObserver })
  size.resize = async to => { size.width = to; await React.act(async () => observers.at(-1)()) }
  return size
}
const spacer = () => parseFloat($('.hd-diff').firstElementChild.style.height)
const shownRows = () => $$('.hd-diff .hd-rows > .hd-row')

test('textColumns expands tabs; heightIndex finds rows by position and takes corrections', () => {
  assert.deepEqual(['', 'abc', '\tx', 'ab\tc', '\t\t'].map(textColumns), [0, 3, 5, 5, 8])
  const tall = heightIndex(5, i => (i + 1) * 10) // 10 20 30 40 50
  assert.deepEqual([0, 1, 3, 5].map(tall.before), [0, 10, 60, 150])
  assert.deepEqual([-5, 0, 9, 10, 59, 60, 149, 999].map(y => tall.at(y)), [0, 0, 0, 1, 2, 3, 4, 4])
  tall.set(1, 100)
  assert.deepEqual([tall.size(1), tall.before(5), tall.at(109), tall.at(110)], [100, 230, 1, 2])
  assert.deepEqual([heightIndex(0, () => 1).at(10), heightIndex(1, () => 1).at(10)], [0, 0])
})

test('wrap is off by default, toggles, is saved and hides the horizontal scrollbar', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  const button = () => labelled('Wrap long lines'), box = () => $('.hd-diff'), bar = () => $('.hd-x')
  const before = box().innerHTML
  assert.deepEqual([button().getAttribute('aria-pressed'), box().classList.contains('hd-wrap'), bar().hidden], ['false', false, false])
  assert.equal(button().firstElementChild.namespaceURI, 'http://www.w3.org/2000/svg')
  bar().scrollLeft = 40
  box().style.setProperty('--hd-x', '-40px')
  await click(button())
  assert.deepEqual([button().getAttribute('aria-pressed'), box().classList.contains('hd-wrap'), bar().hidden, env.store.prefs.wrap], ['true', true, true, true])
  assert.equal(box().style.getPropertyValue('--hd-x'), '0px')
  await env.unmount()
  await env.mount()
  assert.deepEqual([button().getAttribute('aria-pressed'), box().classList.contains('hd-wrap'), bar().hidden], ['true', true, true], 'kept by a remount')
  await click(button())
  assert.deepEqual([bar().hidden, env.store.prefs.wrap, box().innerHTML], [false, false, before], 'off draws what it drew before')
  env.store.prefs = { tab: 'uncommitted', wrap: true }
  env.contributions.length = 0
  await env.unmount()
  env.pane = null
  env.closers.clear()
  plugin.register(env.ctx)
  await env.mount()
  assert.equal(button().getAttribute('aria-pressed'), 'true', 'a saved preference is applied on load')
  await env.unmount()
})

test('wrapped rows of a huge diff are estimated, measured when drawn and estimated again on resize', async t => {
  const size = layout(t, { rowHeight: row => (row.textContent.includes('odd') ? 90 : 0) })
  const n = 20000
  // 140 characters: two rows in unified at 700px (86 columns), four in a split half (41 columns).
  const long = 'x'.repeat(140)
  const big = `@@ -1,${n} +1,${n} @@\n` + Array.from({ length: n }, () => `-${long}`).join('\n') + '\n'
    + Array.from({ length: n }, (_, i) => (i === 3 ? '+odd' : '+y')).join('\n') + '\n'
  const env = await boot({ diffs: { 'a.js': big } })
  await env.mount()
  await click(fileRow('a.js'))
  await click(labelled('Wrap long lines'))
  const estimated = (n * 36) + (n * 18) + 18
  assert.equal(spacer(), estimated)
  assert.ok(shownRows().length < 60)
  assert.ok(size.rows < 200, 'only drawn rows are measured')

  // The last row is reachable, and a row found taller than estimated is taken into account.
  const box = $('.hd-diff')
  const scroll = async y => { box.scrollTop = y; box.dispatchEvent(new window.Event('scroll')); await settle() }
  await scroll(18 + n * 36)
  assert.equal(spacer(), estimated + 72, 'the odd row measured 90, not 18')
  await scroll(spacer())
  assert.ok(box.textContent.includes('+y'))
  assert.equal(shownRows().at(-1).querySelector('[data-i]').dataset.i, String(2 * n))
  assert.ok(shownRows().length < 60)

  // A selection and a comment redraw the same rows: measured heights are kept.
  await click(shownRows().at(-1).querySelector('[data-i]'))
  assert.equal(spacer(), estimated + 72)
  assert.equal($$('.hd-diff .hd-sel').length, 1)

  // Narrower: every row is estimated again and the top row stays at the top.
  await scroll(18 + 1000 * 36)
  const top = () => shownRows().map(r => r.querySelector('[data-i]')?.dataset.i)
  await size.resize(400) // 43 columns: four rows
  assert.equal(spacer(), 18 + n * 72 + n * 18)
  assert.equal(box.scrollTop, 18 + 1000 * 72)
  assert.ok(top().includes('1001'))

  // Split halves share a row, as tall as the taller one. Turning wrap off returns to fixed rows.
  await size.resize(700)
  await click(labelled('Split view'))
  assert.equal(spacer(), 18 + n * 72 + 18, 'the odd pair measured 90, not 72')
  await scroll(36 + 500 * 72) // where row 501 starts
  await click(labelled('Wrap long lines'))
  assert.equal(spacer(), 18 * (n + 1))
  assert.equal(box.scrollTop, 501 * 18, 'the same line stays at the top')
  assert.equal($('.hd-probe'), null)
  await env.unmount()
})

test('a saved split preference is applied on load', async () => {
  const env = await boot()
  env.store.prefs = { tab: 'uncommitted', split: true }
  env.contributions.length = 0
  plugin.register(env.ctx) // again, now that the saved view is there
  await env.mount()
  assert.equal(labelled('Split view').getAttribute('aria-pressed'), 'true')
  assert.equal(labelled('Unified view').getAttribute('aria-pressed'), 'false')
  await env.unmount()
})

test('a comment can be deleted, and a draft survives a reload of a changed diff', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await comment('gone', () => gutter(1))
  await click($('[aria-label="Delete comment"]'))
  assert.equal($$('.hd-item').length, 0)
  await click(gutter(1))
  $('textarea').value = 'half typed'
  env.diffs['a.js'] = '@@ -1 +1 @@\n-x\n+y\n'
  await env.emit('message.complete', { session_id: 's1' })
  assert.match($('.hd-diff').textContent, /\+y/)
  assert.equal($('textarea').value, 'half typed')
  await click(byText('Comment'))
  assert.match($('.hd-item').textContent, /a\.js, line 10: half typed/)
  await env.unmount()
})

test('20,000 changed lines keep a small DOM and scroll to the end', async () => {
  const n = 20000
  const big = `@@ -1,${n} +1,${n} @@\n` + Array.from({ length: n }, (_, i) => `-old ${i}`).join('\n') + '\n'
    + Array.from({ length: n }, (_, i) => `+new ${i}`).join('\n') + '\n'
  const env = await boot({ diffs: { 'a.js': big } })
  await env.mount()
  const started = performance.now()
  await click(fileRow('a.js'))
  const opened = performance.now() - started
  assert.ok($$('.hd-diff .hd-row').length < 80)
  const box = $('.hd-diff')
  box.scrollTop = (2 * n + 1) * 18 - 600
  box.dispatchEvent(new window.Event('scroll'))
  assert.match(box.textContent, /\+new 19999/)
  assert.ok($$('.hd-diff .hd-row').length < 80)
  await click(labelled('Split view'))
  assert.ok($$('.hd-diff .hd-row').length < 200)
  console.log(`# opened ${2 * n} changed lines in ${opened.toFixed(0)} ms (jsdom)`)
  assert.ok(opened < 2000)
  await env.unmount()
})

test('branch scope diffs against the branch; untracked files use the whole-file diff', async () => {
  const env = await boot()
  await env.mount()
  await click(byText('Branch'))
  await click(fileRow('a.js'))
  assert.equal(env.paths().at(-1), '/api/git/review/diff')
  assert.deepEqual(env.params(-1), { path: '/repo', file: 'a.js', scope: 'branch' })
  env.files = [{ path: 'n.js', status: '?', added: 1, removed: 0 }]
  await click(labelled('Refresh'))
  await click(fileRow('n.js'))
  assert.equal(env.paths().at(-1), '/api/git/file-diff')
  await env.unmount()
})

test('a focused tile uses its own folder and owner; comments do not cross repos', async () => {
  const env = await boot({
    respond: url => url.pathname === '/api/fs/git-root'
      ? { root: url.searchParams.get('path').startsWith('/tile') ? '/tile' : '/repo' } : undefined
  })
  await env.mount()
  await click(fileRow('a.js'))
  await comment('main repo', () => gutter(1))
  await env.emit('session.info', { session_id: 's2', payload: { cwd: '/tile/x' } })
  env.requests.length = 0
  env.state.focusedStoredSessionId.set('stored2')
  env.state.focusedSessionOwner.set({ connectionId: 'local', profile: 'work' })
  env.state.focusedSessionId.set('s2')
  await settle()
  assert.deepEqual(env.params(0), { path: '/tile/x' })
  assert.equal(env.paths().filter(p => p === '/api/git/review/list').length, 1, 'one switch, one refresh')
  assert.deepEqual([env.requests[0].connectionId, env.requests[0].profile], ['local', 'work'])
  assert.equal($$('.hd-item').length, 0)
  env.state.focusedSessionId.set('s1')
  env.state.focusedStoredSessionId.set('stored1')
  env.state.focusedSessionOwner.set(null)
  await settle()
  assert.equal($$('.hd-item').length, 1)
  await env.unmount()
})

test('a tile with no known folder or owner shows why and requests nothing', async () => {
  const env = await boot({ state: { focusedSessionId: atom('s9') } })
  await env.mount()
  assert.equal(env.requests.length, 0)
  assert.match($('.hd').textContent, /Cannot tell which machine/)
  await env.unmount()
})

test('a new folder is listed when clicked and its open file survives a refresh', async () => {
  const env = await boot({
    files: [{ path: 'new/', status: '?', added: 0, removed: 0 }],
    diffs: { 'new/deep/f.js': '@@ -0,0 +1 @@\n+hi\n' },
    respond: url => {
      if (url.pathname !== '/api/fs/list') return undefined
      return url.searchParams.get('path') === '/repo/new'
        ? { entries: [{ name: 'deep', isDirectory: true }, { name: 'node_modules', isDirectory: true }] }
        : { entries: [{ name: 'f.js', isDirectory: false }] }
    }
  })
  await env.mount()
  await click(fileRow('new/'))
  assert.deepEqual($$('.hd-file').map(r => r.dataset.path), ['new/deep/'])
  await click(fileRow('new/deep/'))
  await click(fileRow('new/deep/f.js'))
  assert.match($('.hd-diff').textContent, /\+hi/)
  await click(labelled('Refresh'))
  assert.ok(fileRow('new/deep/f.js'))
  assert.match($('.hd-diff').textContent, /\+hi/)
  await env.unmount()
})

test('a slow diff for an earlier file never replaces the later one', async () => {
  let release
  const env = await boot({
    respond: url => url.searchParams.get('file') === 'a.js'
      ? new Promise(resolve => { release = () => resolve({ diff: DIFF }) }) : undefined
  })
  await env.mount()
  await click(fileRow('a.js'))
  await click(fileRow('b.js'))
  release()
  await settle()
  assert.match($('.hd-diff').textContent, /\+only/)
  assert.doesNotMatch($('.hd-diff').textContent, /keep/)
  await env.unmount()
})

test('errors are shown, and unmount removes every listener', async () => {
  const env = await boot({ respond: url => { if (url.pathname.includes('git-root')) throw new Error('boom') } })
  await env.mount()
  assert.match($('.hd').textContent, /Could not read the repository: boom/)
  await env.unmount()
  assert.equal($('.hd'), null)
  for (const a of [...Object.values(env.state), env.$visible]) assert.equal(a.size(), 0)
})

test('a tile folder found in the session list is fetched once and then reused', async () => {
  let listed = 0
  const env = await boot({
    state: { focusedSessionId: atom('s2'), focusedStoredSessionId: atom('stored2'), focusedSessionOwner: atom({ connectionId: 'vm' }) },
    host: { listPersistedSessions: async () => { listed++; return { sessions: [{ id: 'stored2', cwd: '/tile' }] } } }
  })
  await env.mount()
  await env.emit('message.complete', { session_id: 's2' })
  await env.emit('message.complete', { session_id: 's2' })
  assert.equal(listed, 1)
  assert.deepEqual(env.params(-2), { path: '/tile' })
  await env.emit('session.info', { session_id: 's2', payload: { cwd: '/moved' } })
  env.requests.length = 0
  await env.emit('message.complete', { session_id: 's2' })
  assert.deepEqual(env.params(0), { path: '/moved' }, 'session.info still wins')
  assert.equal(listed, 1)
  await env.unmount()
})

test('a refresh with no file open draws the file list once', async () => {
  const env = await boot()
  await env.mount()
  const create = document.createElement.bind(document)
  let spans = 0
  document.createElement = tag => { if (tag === 'span') spans++; return create(tag) }
  try { await click(labelled('Refresh')) } finally { delete document.createElement }
  assert.equal(spans, 5 * env.files.length + 1) // mark, name, counts, + and −; and the folder row's name
  await env.unmount()
})

test('split view survives a failed refetch of the open diff', async () => {
  let broken = false
  const env = await boot({
    respond: url => { if (broken && url.pathname.endsWith('diff')) throw new Error('net down') }
  })
  await env.mount()
  await click(fileRow('a.js'))
  await click(labelled('Split view'))
  broken = true
  await click(labelled('Refresh'))
  assert.match($('.hd').textContent, /Could not read a\.js: net down/)
  assert.doesNotMatch($('.hd').textContent, /Could not read the repository/)
  assert.equal($$('.hd-file').length, 2)
  assert.equal($$('.hd-diff .hd-row').length, 0)
  broken = false
  await click(labelled('Refresh'))
  assert.match($('.hd-diff').textContent, /new pluses/)
  await env.unmount()
})

test('a half-typed comment survives the pane unmounting', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(gutter(1))
  $('textarea').value = 'half typed'
  await env.unmount()
  await env.mount()
  assert.equal($('textarea').value, 'half typed')
  await click(byText('Comment'))
  assert.match($('.hd-item').textContent, /a\.js, line 10: half typed/)
  await env.unmount()
  await env.mount()
  assert.equal($('textarea').value, '')
  await env.unmount()
})

const untracked = path => ({ path, status: '?', added: 1, removed: 0 })
const badge = () => $('.hd-changes')?.firstChild.textContent ?? null // without the line totals

test('huge, binary, empty and skipped new files get a short note', async () => {
  const env = await boot({
    files: [untracked('big'), untracked('bin'), untracked('empty'), untracked('skip'),
      { path: 'gen', status: 'M', added: 60000, removed: 0 }],
    diffs: { bin: 'diff --git a/bin b/bin\nBinary files /dev/null and b/bin differ\n', empty: 'diff --git a/empty b/empty\nnew file mode 100644\n', skip: '' }
  })
  await env.mount()
  env.size = 5 * 1024 * 1024
  env.requests.length = 0
  await click(fileRow('big'))
  assert.match($('.hd').textContent, /Too large to show \(5\.0 MB\)/)
  assert.deepEqual(env.paths(), ['/api/fs/stat'], 'the diff is never asked for')
  assert.deepEqual(env.params(0), { path: '/repo/big' })
  env.requests.length = 0
  await click(fileRow('gen'))
  assert.match($('.hd').textContent, /Too large to show \(60000 changed lines\)/)
  assert.equal(env.requests.length, 0)
  env.size = 10
  for (const [file, note] of [['bin', /Binary file\./], ['empty', /Empty file\./], ['skip', /may be ignoring/]]) {
    await click(fileRow(file))
    assert.match($('.hd').textContent, note)
  }
  await env.unmount()
})

test('a long line in a new file is not cut at the tracked-file limit', async () => {
  const env = await boot({ files: [untracked('long.md')], diffs: { 'long.md': `@@ -0,0 +1 @@\n+${'x'.repeat(5000)}END\n` } })
  await env.mount()
  await click(fileRow('long.md'))
  assert.match($('.hd-diff').textContent, /xEND/)
  await env.unmount()
})

test('without composer.top support the pane still registers', async () => {
  const saved = sdk.useComposerSession
  const warn = console.warn
  console.warn = () => {}
  delete sdk.useComposerSession
  try {
    const env = await boot()
    assert.equal(env.banner, undefined)
    env.show()
    assert.ok(env.pane)
  } finally { sdk.useComposerSession = saved; console.warn = warn }
})

test('X closes only the pane; the palette command and the Files list reopen it', async () => {
  const env = await boot({
    respond: url => !url.pathname.endsWith('/messages') ? undefined : { messages: (() => { const h = history(); h.write('/repo/a.js', 'x'); return h.rows })(), pagination: {} }
  })
  await env.mount()
  const close = await env.composers('s1')
  await click(fileRow('a.js'))
  await comment('kept', () => gutter(1))
  for (const reopen of [async () => env.show(), async () => { await click($('.hd-changes')); await click($('.hd-entry')) }]) {
    await env.pressX()
    assert.equal(env.disabled, undefined, 'the plugin stays enabled')
    assert.equal(env.pane, null)
    assert.equal($('.hd'), null)
    assert.ok($('.hd-changes'), 'the composer button is still there')
    await reopen()
    assert.ok(env.pane)
    await env.mount()
    await click(byText('Uncommitted')) // a list entry opens Session
    assert.equal($$('.hd-item').length, 1, 'comments survive a close')
  }
  assert.equal(env.opens, 3)
  await close()
  await env.unmount()
})

test('disabling or reloading the plugin closes its pane', async () => {
  const env = await boot()
  env.show()
  for (const dispose of env.disposers) dispose()
  assert.equal(env.pane, null)
  assert.equal(env.closers.size, 0)
})

const SHA = 'c0ffee1234567890c0ffee1234567890c0ffee12'
/** A repo whose HEAD is SHA; `parent` is the set of paths in HEAD~1, or null when there is none. */
const commitRepo = parent => (url, env) => {
  if (url.pathname !== '/api/git/review/rev-parse') return undefined
  const ref = url.searchParams.get('ref')
  if (ref === 'HEAD') return { sha: env.head ?? SHA }
  if (!parent) return { sha: null }
  const path = ref.split(':')[1]
  return { sha: path === undefined || parent.includes(path) ? 'aaaa' : null }
}
const row = (path, added, removed, status = 'M') => ({ path, added, removed, status })
const rows = () => $$('.hd-file').map(r => [r.dataset.path, r.firstChild.textContent])
const refs = env => env.requests.map(r => new URL(r.path, 'http://x').searchParams.get('ref')).filter(Boolean)

test('last commit lists only the commit, marks added files and reads them whole', async () => {
  const env = await boot({
    files: [row('edit.js', 1, 1), row('grown.js', 2, 0), row('new.md', 2, 0), row('gone.js', 0, 3), row('loose.txt', 1, 0, '?')],
    diffs: { 'new.md': `diff --git a/new.md b/new.md\nnew file mode 100644\n@@ -0,0 +1,2 @@\n+${'x'.repeat(5000)}END\n+last\n` },
    respond: commitRepo(['edit.js', 'grown.js', 'gone.js'])
  })
  await env.mount()
  env.requests.length = 0
  await click(byText('Last commit'))
  assert.equal(env.store.prefs.tab, 'lastCommit')
  assert.deepEqual(rows(), [['edit.js', 'M'], ['gone.js', 'M'], ['grown.js', 'M'], ['new.md', 'A']])
  const list = env.requests.find(r => r.path.startsWith('/api/git/review/list'))
  assert.deepEqual(Object.fromEntries(new URL(list.path, 'http://x').searchParams), { path: '/repo', scope: 'lastTurn', base: `${SHA}~1..${SHA}` })
  assert.deepEqual(refs(env).sort(), ['HEAD', `${SHA}~1`, `${SHA}~1:grown.js`, `${SHA}~1:new.md`].sort(), 'files with removed lines are not asked about')
  assert.match($('.hd').textContent, /Commit c0ffee1 against the one before it/)
  env.requests.length = 0
  await click(fileRow('new.md'))
  assert.deepEqual(env.paths(), ['/api/git/review/diff'], 'no stat or whole-file read of the working tree')
  assert.deepEqual(env.params(0), { path: '/repo', file: 'new.md', scope: 'lastTurn', base: `${SHA}~1..${SHA}` })
  assert.match($('.hd-diff').textContent, /xEND.*\+last/)
  await comment('on the commit', () => gutter(1))
  await click(byText('Add 1 comment'))
  assert.match(env.inserted[0][1], /new\.md, line 1 \(Last commit c0ffee1\)/)
  env.requests.length = 0
  await click(labelled('Refresh'))
  assert.deepEqual(refs(env), ['HEAD'], 'what a sha holds is not asked twice')
  env.head = 'f'.repeat(40)
  env.requests.length = 0
  await env.emit('message.complete', { session_id: 's1' })
  assert.match($('.hd').textContent, /Commit fffffff/)
  assert.ok(refs(env).includes(`${'f'.repeat(40)}~1:new.md`))
  await env.unmount()
})

test('last commit without a parent compares with the empty tree and marks every file new', async () => {
  for (const [head, tree] of [[SHA, '4b825dc642cb6eb9a060e54bf8d69288fbee4904'], ['b'.repeat(64), '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321']]) {
    const env = await boot({ files: [row('a.js', 3, 0), row('b.js', 1, 0), row('loose', 1, 0, '?')], respond: commitRepo(null) })
    env.head = head
    await env.mount()
    env.requests.length = 0
    await click(byText('Last commit'))
    assert.deepEqual(rows(), [['a.js', 'A'], ['b.js', 'A']])
    assert.equal(refs(env).length, 2, 'no per-file checks')
    assert.equal(env.params(-1).base, `${tree}..${head}`)
    assert.match($('.hd').textContent, /has no parent here/)
    await env.unmount()
  }
})

test('last commit says when there is no commit or it changes nothing', async () => {
  const none = await boot({ respond: url => url.pathname === '/api/git/review/rev-parse' ? { sha: null } : undefined })
  await none.mount()
  await click(byText('Last commit'))
  assert.match($('.hd').textContent, /No commits yet/)
  assert.equal($$('.hd-file').length, 0)
  await none.unmount()

  const empty = await boot({ files: [row('loose', 1, 0, '?')], respond: commitRepo([]) })
  await empty.mount()
  await click(byText('Last commit'))
  assert.match($('.hd').textContent, /Commit c0ffee1 changes no files/)
  assert.equal($$('.hd-file').length, 0)
  await empty.unmount()
})

test('last commit: a huge new file gets a note, an empty one says so', async () => {
  const env = await boot({
    files: [row('big', 1, 0), row('empty', 0, 0)],
    diffs: { big: `@@ -0,0 +1 @@\n+${'x'.repeat(1024 * 1024)}\n`, empty: 'diff --git a/empty b/empty\nnew file mode 100644\n' },
    respond: commitRepo([])
  })
  await env.mount()
  await click(byText('Last commit'))
  await click(fileRow('big'))
  assert.match($('.hd').textContent, /Too large to show \(1\.0 MB\)/)
  assert.equal($$('.hd-diff .hd-row').length, 0)
  await click(fileRow('empty'))
  assert.match($('.hd').textContent, /Empty file\./)
  await env.unmount()
})

// ── Session scope ──

// Output of Hermes' own render_edit_diff_with_delta and patch diff builder, as stored.
const REAL = {"created": "  \u250a review diff\n\u001b[38;2;218;165;32ma/tmp61d832bt/new.py \u2192 b/tmp61d832bt/new.py\u001b[0m\n\u001b[38;2;139;134;130m@@ -0,0 +1,2 @@\u001b[0m\n\u001b[38;2;255;255;255;48;2;19;87;20m+one\u001b[0m\n\u001b[38;2;255;255;255;48;2;19;87;20m+two\u001b[0m", "changed": "  \u250a review diff\n\u001b[38;2;218;165;32ma/tmp61d832bt/old.py \u2192 b/tmp61d832bt/old.py\u001b[0m\n\u001b[38;2;139;134;130m@@ -1,3 +1,3 @@\u001b[0m\n\u001b[38;2;184;134;11m a\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-b\u001b[0m\n\u001b[38;2;255;255;255;48;2;19;87;20m+B\u001b[0m\n\u001b[38;2;184;134;11m c\u001b[0m", "cut": "  \u250a review diff\n\u001b[38;2;218;165;32ma/tmp61d832bt/long.py \u2192 b/tmp61d832bt/long.py\u001b[0m\n\u001b[38;2;139;134;130m@@ -1,100 +1,100 @@\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x0\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x1\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x2\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x3\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x4\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x5\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x6\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x7\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x8\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x9\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x10\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x11\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x12\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x13\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x14\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x15\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x16\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x17\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x18\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x19\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x20\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x21\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x22\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x23\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x24\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x25\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x26\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x27\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x28\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x29\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x30\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x31\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x32\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x33\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x34\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x35\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x36\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x37\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x38\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x39\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x40\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x41\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x42\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x43\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x44\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x45\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x46\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x47\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x48\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x49\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x50\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x51\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x52\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x53\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x54\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x55\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x56\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x57\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x58\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x59\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x60\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x61\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x62\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x63\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x64\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x65\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x66\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x67\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x68\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x69\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x70\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x71\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x72\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x73\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x74\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x75\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x76\u001b[0m\n\u001b[38;2;255;255;255;48;2;119;20;20m-x77\u001b[0m\n\u001b[38;2;139;134;130m\u2026 omitted 122 diff line(s) across 1 additional file(s)/section(s)\u001b[0m", "patch": "--- a//w/a.py\n+++ b//w/a.py\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n"}

/** Rows as GET /api/sessions/{id}/messages returns them: one call row and one result row per edit. */
const history = (session = 'stored1', wrap = '') => {
  const rows = []
  let id = 0
  const push = row => rows.push({ id: ++id, session_id: session, timestamp: 1700000000 + id, ...row })
  const tool = (name, args, result, preview) => {
    const callId = `call${id + 1}`
    // Deferred tools are stored as a call to the `tool_call` wrapper; the result row names the inner tool.
    const call = wrap ? { name: wrap, arguments: JSON.stringify({ calls: [{ name, arguments: args }] }) } : { name, arguments: JSON.stringify(args) }
    push({ role: 'assistant', content: '', tool_calls: [{ id: callId, type: 'function', function: call }] })
    push({
      role: 'tool', tool_name: name, tool_call_id: callId, message_uid: `u${session}${id + 1}`,
      content: typeof result === 'string' ? result : JSON.stringify(result), display_metadata: preview ? { tool_result_metadata: { inline_diff: preview } } : null
    })
  }
  return {
    rows,
    say: text => push({ role: 'user', content: text }),
    write: (path, content, preview, extra = {}) =>
      tool('write_file', { path, content, ...extra }, { bytes_written: content.length, resolved_path: path, files_modified: [path] }, preview),
    patch: (path, diff) => tool('patch', { path, old_string: 'b', new_string: 'c' }, { success: true, diff, files_modified: [path] }),
    tool
  }
}

/** The route's latest-first paging, with a cursor back to older rows. */
const serve = sessions => url => {
  const id = /^\/api\/sessions\/([^/]+)\/messages$/.exec(url.pathname)?.[1]
  if (!id) return undefined
  const rows = sessions[id]
  if (!rows) throw new Error('404: Session not found')
  const end = url.searchParams.has('before_cursor') ? Number(url.searchParams.get('before_cursor')) : rows.length
  const start = Math.max(0, end - Number(url.searchParams.get('limit')))
  return { messages: rows.slice(start, end), pagination: { has_more: start > 0, next_cursor: start > 0 ? String(start) : null } }
}

test('a forced read dropped by a session switch still happens on return', async () => {
  const a = history(), b = history('stored2')
  a.write('/w/made.py', 'x\n', REAL.created)
  a.write('/w/kept.py', 'x\n', REAL.created)
  let gate, open
  const disk = new Set(['/w/made.py', '/w/kept.py'])
  const env = await onDisk(a, disk, { sessions: { stored1: a.rows, stored2: b.rows } })
  const inner = window.hermesDesktop.api
  window.hermesDesktop.api = async request => { if (request.path.includes('/stored1/messages')) await gate; return inner(request) }
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 2')
  disk.delete('/w/made.py')
  gate = new Promise(resolve => { open = resolve })
  await env.emit('message.complete', { session_id: 's1' }) // the read of A in flight
  await click($('.hd-changes')) // queues the forced one behind it
  const go = async id => { await React.act(async () => env.state.focusedStoredSessionId.set(id)); await settle() }
  await go('stored2')
  open()
  await settle()
  await go('stored1')
  assert.equal(badge(), 'Files 1')
  await close()
})

/** A session-scope boot. `disk` is what read-text returns by path; `repos` maps a root to its git changes. */
async function bootSession({ h, sessions, disk = {}, repos = {}, respond, ...rest }) {
  sessions ??= { stored1: h.rows }
  const messages = serve(sessions)
  return boot({
    tab: 'session',
    ...rest,
    respond: (url, env) => {
      // As the host: a folder is not a file to stat.
      if (url.pathname === '/api/fs/stat' && url.searchParams.get('path') in repos) throw new Error('400: Path points to a directory')
      const own = respond?.(url, env) ?? messages(url)
      if (own !== undefined) return own
      if (url.pathname === '/api/plugins/kanban/boards') return { boards: [] }
      if (/^\/api\/sessions\/[^/]+$/.test(url.pathname)) return { cwd: '' }
      const path = url.searchParams.get('path') ?? ''
      const root = Object.keys(repos).find(r => path === r || path.startsWith(`${r}/`))
      if (url.pathname === '/api/fs/git-root') return { root: root ?? null }
      if (url.pathname === '/api/git/review/list') return { files: repos[path], base: url.searchParams.get('base') }
      if (url.pathname === '/api/fs/read-text') {
        if (!(path in disk)) throw new Error('404: File not found')
        return typeof disk[path] === 'string' ? { text: disk[path], byteSize: disk[path].length, binary: false, truncated: false } : disk[path]
      }
      return undefined
    }
  })
}

/** A session at "/" has no file outside its folder, for tests that write all over the disk. */
const anywhere = () => ({ cwd: atom('/') })

/** A row as drawn, two spaces per level: a folder or heading as is, a file as "mark name". */
const arrow = node => (node.getAttribute('aria-expanded') === 'true' ? '▾' : '▸')
/** A folder or group row as arrow, name and, when it shows one, its count. */
const rowText = node => (node.hasAttribute('aria-expanded') ? [arrow(node), ...[...node.children].map(c => c.textContent)].join(' ') : node.textContent)
const shownRow = (node, base, file) => '  '.repeat((parseInt(node.style.paddingLeft || base) - base) / 16) + (file ? `${node.children[0].textContent} ${node.children[1].textContent}` : rowText(node))
const listed = () => $$('.hd-list.hd-files .hd-row').map(r => shownRow(r, 6, r.classList.contains('hd-file')))
const diffText = () => $('.hd-diff').textContent
const messageCalls = env => env.requests.filter(r => r.path.includes('/messages'))

test('the preview is stored capped and coloured; cleanPreview and splitPatch read the real formats', () => {
  assert.deepEqual(cleanPreview(REAL.changed), { text: '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c', cut: false })
  assert.equal(cleanPreview(REAL.cut).cut, true)
  // eslint-disable-next-line no-control-regex -- asserts no ESC (ANSI colour) is left
  assert.doesNotMatch(cleanPreview(REAL.cut).text, /\x1b|omitted|review|→/)
  assert.deepEqual(splitPatch(`${REAL.patch}\n--- a/w/n\n+++ b/w/n\n@@ -0,0 +1 @@\n+-- x\n# Deleted: gone\n# Moved: a -> b`)
    .map(s => [s.name, s.created, s.deleted, s.movedTo]), [
    ['/w/a.py', false, false, undefined], ['w/n', false, false, undefined], ['gone', undefined, true, undefined], ['a', undefined, undefined, 'b']
  ])
})

test('Session is the default and lists what the session wrote, anywhere, by folder, without git', async () => {
  const h = history()
  h.write('/repo/sub/new.py', 'one\ntwo\n', REAL.created)
  h.write('/etc/thing/old.py', 'a\nB\nc\n', REAL.changed)
  h.patch('/etc/thing/a.py', REAL.patch.replaceAll('/w/a.py', '/etc/thing/a.py'))
  h.tool('write_file', { path: '/no.txt', content: 'x' }, { error: 'denied' })
  const env = await bootSession({ state: anywhere(), h, disk: { '/repo/sub/new.py': 'one\ntwo\nthree\n' } })
  env.store.prefs = undefined
  await env.mount()
  assert.equal(byText('Session').getAttribute('aria-pressed'), 'true')
  assert.equal(byText('Last turn'), undefined)
  assert.deepEqual(listed(), ['▾ /etc/thing', '  M a.py', '  M old.py', '▾ /repo/sub', '  A new.py'])
  assert.match($('.hd').textContent, /3 files\./)
  await click(fileRow('/repo/sub/new.py'))
  assert.match(diffText(), /\+one.*\+two.*\+three/, 'a new file shows what is on disk now')
  assert.deepEqual(env.params(-1), { path: '/repo/sub/new.py', session_id: 'stored1', profile: 'default' })
  await click(fileRow('/etc/thing/old.py'))
  assert.match(diffText(), /-b.*\+B/)
  await click(fileRow('/etc/thing/a.py'))
  assert.match(diffText(), /-b.*\+c/)
  await comment('why', () => gutter(2))
  await click(byText('Add 1 comment'))
  assert.match(env.inserted[0][1], /\/etc\/thing\/a\.py, old line 2 \(Session\)\n```diff\n-b\n```\nwhy/)
  for (const r of env.requests) assert.deepEqual(Object.keys(r).sort(), ['connectionId', 'path', 'profile'], 'GET only')
  await env.unmount()
})

test('several edits to one file show in order and comments say which edit', async () => {
  const h = history()
  h.patch('/w/a.py', REAL.patch)
  h.patch('/w/a.py', '--- a//w/a.py\n+++ b//w/a.py\n@@ -5 +5 @@\n-<img src=x onerror=alert(1)>\n+later\n')
  const env = await bootSession({ state: anywhere(), h })
  await env.mount()
  await click(fileRow('/w/a.py'))
  assert.match(diffText(), /edit 1 of 2.*\+c.*edit 2 of 2.*\+later/)
  assert.equal($('.hd-diff img'), null)
  assert.match(fileRow('/w/a.py').textContent, /\+2 −2$/)
  const at = $$('.hd-diff .hd-row').findIndex(r => r.textContent.includes('+later'))
  await comment('second', () => $(`.hd-diff .hd-rows > .hd-row:nth-child(${at + 1}) [data-i]`))
  assert.match($('.hd-item').textContent, /edit 2, line 5: second/)
  assert.equal($$('.hd-marked').length, 1)
  await env.unmount()
})

test('a capped preview and a missing one still show the written content, with a note', async () => {
  const h = history()
  h.write('/w/long.py', 'y0\nlast line of the file\n', REAL.cut)
  h.write('/w/blind.py', 'written blind\n')
  const env = await bootSession({ state: anywhere(), h })
  await env.mount()
  assert.deepEqual(listed(), ['▾ w', '  M blind.py', '  M long.py'], 'no record says whether blind.py existed')
  await click(fileRow('/w/long.py'))
  const box = $('.hd-diff')
  box.scrollTop = 1200
  box.dispatchEvent(new window.Event('scroll'))
  assert.match(diffText(), /kept only the start.*content written.*last line of the file/)
  await click(fileRow('/w/blind.py'))
  assert.match(diffText(), /no diff stored.*written blind/)
  await env.unmount()
})

test('a recorded file of very many short lines still opens', async () => {
  const h = history()
  h.write('/w/long.py', 'y\n'.repeat(200000) + 'the very end\n', REAL.cut)
  const env = await bootSession({ state: anywhere(), h })
  await env.mount()
  await click(fileRow('/w/long.py'))
  const box = $('.hd-diff')
  box.scrollTop = parseInt(box.firstChild.style.height) - 100
  box.dispatchEvent(new window.Event('scroll'))
  assert.match(diffText(), /the very end/)
  await env.unmount()
})

test('new files that are unreadable, remote, binary or huge get a short note', async () => {
  const h = history()
  for (const name of ['gone', 'bin', 'huge', 'empty']) h.write(`/w/${name}`, 'kept\n', REAL.created)
  h.write('/laptop/f', 'from the laptop\n', REAL.created, { device: 'mac' })
  const env = await bootSession({ state: anywhere(),
    h,
    disk: { '/w/bin': { binary: true, byteSize: 9, text: '' }, '/w/huge': { byteSize: 3 * 1024 * 1024, text: 'x' }, '/w/empty': '' }
  })
  await env.mount()
  assert.deepEqual(listed().slice(0, 2), ['▾ w', '  A bin'])
  assert.deepEqual(listed().slice(listed().indexOf('On mac (another machine)')).slice(0, 2), ['On mac (another machine)', '▾ /laptop'])
  for (const [file, expected] of [['/w/gone', /Cannot read the file now \(404.*\+one/], ['/w/bin', /Binary file\./], ['/w/huge', /Too large to show \(3\.0 MB\)/], ['/w/empty', /Empty file\./]]) {
    await click(fileRow(file))
    assert.match($('.hd').textContent, expected)
  }
  env.requests.length = 0
  await click(fileRow('mac:/laptop/f'))
  assert.match(diffText(), /On mac, another machine.*\+one/)
  assert.equal(env.requests.length, 0, 'another machine is never read')
  await env.unmount()
})

test('hints after a result, relative V4A paths, deletes, moves and spilled results', async () => {
  const h = history()
  const hinted = (name, args, result) => h.tool(name, args, `${JSON.stringify(result)}\n\n[Subdirectory context discovered: {x}]`)
  hinted('patch', { mode: 'patch', patch: 'x' }, {
    success: true,
    diff: '--- a/sub/n.js\n+++ b/sub/n.js\n@@ -0,0 +1 @@\n+n\n\n--- a/d.js\n+++ /dev/null\n@@ -1 +0,0 @@\n-d\n\n# Moved: m.js -> moved/m.js',
    files_created: ['sub/n.js'], files_modified: ['/w/sub/n.js', '/w/d.js', '/w/m.js', '/w/moved/m.js']
  })
  h.tool('patch', { path: '/w/big.js', old_string: 'before', new_string: 'after' }, '<persisted-output>\ntoo big\n</persisted-output>')
  const env = await bootSession({ state: anywhere(), h, disk: { '/w/sub/n.js': 'n\n' } })
  await env.mount()
  assert.deepEqual(listed(), ['▾ w', '  ▾ moved', '    M m.js', '  ▾ sub', '    A n.js', '  M big.js', '  D d.js', '  D m.js'])
  await click(fileRow('/w/big.js'))
  assert.match(diffText(), /line numbers unknown.*-before.*\+after/)
  await click(fileRow('/w/moved/m.js'))
  assert.match(diffText(), /moved from \/w\/m\.js/)
  await env.unmount()
})

test('compaction copies are not counted twice and older pages are all read once', async () => {
  const h = history('root')
  h.patch('/w/first.py', REAL.patch.replaceAll('/w/a.py', '/w/first.py'))
  for (let i = 0; i < 700; i++) h.say(`filler ${i}`)
  h.rows.push({ ...h.rows[1], id: 9000, session_id: 'stored1' })
  h.patch('/w/second.py', REAL.patch)
  h.rows.slice(-2).forEach((r, i) => Object.assign(r, { id: 9001 + i, session_id: 'stored1' }))
  const env = await bootSession({ state: anywhere(), h })
  await env.mount()
  assert.equal(messageCalls(env).length, 2)
  assert.deepEqual(listed(), ['▾ w', '  M first.py', '  M second.py'])
  assert.match(fileRow('/w/first.py').textContent, /\+1 −1$/)
  const first = Object.fromEntries(new URL(messageCalls(env)[0].path, 'http://x').searchParams)
  assert.deepEqual(first, { limit: '500', order: 'latest', include_compacted: 'true', inline_images: 'false', tool_preview_chars: '1', profile: 'default' })
  await env.unmount()
})

// A turn: its user row, then rows up to `length`.
const turn = (h, length) => {
  for (let i = 0; i < length; i++) h.rows.push({ id: (h.rows.at(-1)?.id || 0) + 1, session_id: 'stored1', role: i ? 'assistant' : 'user', content: 'go', timestamp: 1700000000 })
}
const cuts = env => messageCalls(env).map(r => new URL(r.path, 'http://x').searchParams.get('tool_preview_chars'))

test('deep in a very long turn older pages are asked for whole, until a user row is near again', async () => {
  const h = history()
  turn(h, 701)
  turn(h, 1300)
  const env = await bootSession({ state: anywhere(), h })
  await env.mount()
  // Newest first: 500, then 1,000 rows of one turn; then 200 rows of the older one, then 700.
  assert.deepEqual(cuts(env), ['1', null, null, '1', null])
  await env.unmount()
})

test('turns under 500 rows are asked for cut, on the first read and on later ones', async () => {
  const h = history()
  for (let i = 0; i < 4; i++) turn(h, 499)
  const env = await bootSession({ state: anywhere(), h, visible: false })
  const close = await env.composers('s1')
  assert.deepEqual(cuts(env), ['1', '1', '1', '1'])
  env.requests.length = 0
  h.write('/w/two', 'x', REAL.changed)
  h.rows.slice(-2).forEach((r, i) => { r.id = 1997 + i })
  turn(h, 150)
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
  assert.deepEqual(messageCalls(env).map(r => new URL(r.path, 'http://x').searchParams.get('limit')), ['20', '100', '100'])
  assert.deepEqual(cuts(env), ['1', '1', '1'])
  await close()
})

test('later events read only the newest page, also after compaction renames the session', async () => {
  const h = history()
  h.write('/w/one', 'x', REAL.created)
  for (let i = 0; i < 700; i++) h.say(`filler ${i}`)
  const sessions = { stored1: h.rows }
  const env = await bootSession({ state: anywhere(), sessions, visible: false })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  env.requests.length = 0
  h.write('/w/two', 'x', REAL.changed)
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
  assert.equal(badge(), 'Files 2')
  assert.deepEqual(messageCalls(env).map(r => new URL(r.path, 'http://x').searchParams.get('limit')), ['20'])
  env.requests.length = 0
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'read_file' } })
  await env.emit('tool.complete', { session_id: 'elsewhere', payload: { name: 'write_file' } })
  assert.equal(env.requests.length, 0)

  // The continuation: the same rows, plus new ones under the new id.
  h.write('/w/three', 'x', REAL.created)
  h.rows.slice(-2).forEach(r => { r.session_id = 'tip' })
  sessions.tip = h.rows
  env.requests.length = 0
  await React.act(async () => env.state.focusedStoredSessionId.set('tip'))
  await settle()
  assert.equal(badge(), 'Files 3')
  assert.equal(messageCalls(env).length, 1, 'the long history is not read again')
  await close()
})

test('the button counts recorded files: kept after a commit, gone for another session', async () => {
  const h = history()
  h.write('/anywhere/n', 'x', REAL.created)
  const other = history('stored2')
  other.say('nothing written')
  const env = await bootSession({ state: anywhere(), sessions: { stored1: h.rows, stored2: other.rows }, visible: false, files: [] })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  assert.ok(env.paths().every(p => p.endsWith('/messages') || p === '/api/plugins/kanban/boards' || p === '/api/fs/git-root' || p === '/api/profiles'), 'no diff or file reads for the button')
  await env.emit('message.complete', { session_id: 's1' })
  assert.equal(badge(), 'Files 1')
  await React.act(async () => env.state.focusedStoredSessionId.set('stored2'))
  await settle()
  assert.equal(badge(), 'Files 0')
  await React.act(async () => env.state.focusedStoredSessionId.set('unsaved'))
  await settle()
  assert.equal(badge(), 'Files 0')
  await close()
  for (const a of Object.values(env.state)) assert.equal(a.size(), 0)
})

test('events during a history read coalesce into one follow-up; a late reply cannot cross sessions', async () => {
  const release = []
  const env = await boot({ visible: false, respond: url => url.pathname.endsWith('/messages') ? new Promise(r => release.push([url.pathname, r])) : undefined })
  const close = await env.composers('s1')
  for (let i = 0; i < 5; i++) await env.emit('tool.complete', { session_id: 's1', payload: { name: 'patch' } })
  assert.equal(release.length, 1)
  const h = history()
  h.write('/w/n', 'x', REAL.created)
  const reply = async (i, rows) => {
    await React.act(async () => release[i][1]({ messages: rows, pagination: {} }))
    await settle()
  }
  await reply(0, h.rows)
  assert.equal(release.length, 2)
  await React.act(async () => env.state.focusedStoredSessionId.set('stored2'))
  await settle()
  await reply(1, h.rows)
  assert.equal(badge(), 'Files 0')
  await close()
})

test('a hidden window reads no history until it is shown again', async () => {
  const h = history()
  const env = await bootSession({ h, visible: false })
  const close = await env.composers('s1')
  env.requests.length = 0
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  try {
    await env.emit('tool.complete', { session_id: 's1' })
    assert.equal(env.requests.length, 0)
  } finally { delete document.visibilityState }
  document.dispatchEvent(new window.Event('visibilitychange'))
  await settle()
  assert.equal(messageCalls(env).length, 1)
  await close()
})

test('git adds what the records miss since the session started, labelled as not attributed', async () => {
  const h = history()
  h.write('/repo/sub/mine.py', 'a\nB\nc\n', REAL.changed)
  h.write('/repo/sub/fresh/n.py', 'x\n', REAL.created)
  h.tool('terminal', { command: 'make', workdir: '/other' }, 'ok')
  const env = await bootSession({
    h,
    repos: {
      '/repo': [row('sub/mine.py', 2, 1), row('built.js', 1, 0), row('sub/fresh/', 0, 0, '?')],
      '/other': [row('log.txt', 1, 0, '?')]
    },
    disk: { '/repo/sub/fresh/n.py': 'x\n' },
    respond: url => url.pathname === '/api/fs/list' ? { entries: [{ name: 'n.py', isDirectory: false }, { name: 'shell.py', isDirectory: false }] } : undefined,
    diffs: { 'sub/mine.py': '@@ -1 +1,2 @@\n a\n+from the shell\n', 'built.js': '@@ -0,0 +1 @@\n+built\n' }
  })
  await env.mount()
  const rows = listed()
  assert.deepEqual(rows, ['▾ repo', '  ▾ sub', '    ▾ fresh', '      A n.py', '      A shell.py', '    M mine.py', '  M built.js'],
    'one grouping for recorded and git-only files, repo names included, and no heading per source')
  assert.equal(fileRow('/repo/built.js').title, '/repo/built.js\nmodified\ngit, since deadbee')
  assert.equal(fileRow('/repo/sub/mine.py').title, '/repo/sub/mine.py\nmodified')
  const since = refs(env).filter(ref => ref.startsWith('HEAD@'))
  assert.deepEqual(since, Array(1).fill(`HEAD@{${new Date(1700000001 * 1000).toISOString()}}`))
  await click(fileRow('/repo/sub/mine.py'))
  assert.match(diffText(), /-b.*\+B.*git: all changes since deadbee.*not all of them necessarily.*\+from the shell/)
  await click(fileRow('/repo/built.js'))
  assert.match(diffText(), /\+built/)
  assert.deepEqual(env.params(-1), { path: '/repo', file: 'built.js', scope: 'lastTurn', base: 'deadbeefcafe' })
  env.requests.length = 0
  const opened = []
  const watch = new window.MutationObserver(() => opened.push(Boolean(fileRow('/repo/built.js'))))
  watch.observe($('.hd-files'), { childList: true, subtree: true })
  h.tool('terminal', { command: 'make' }, 'ok')
  await env.emit('message.complete', { session_id: 's1' })
  watch.disconnect()
  assert.ok(opened.length && opened.every(Boolean), 'git rows stay while git is re-read')
  assert.match(diffText(), /\+built/, 'the open git-only file stays open')
  assert.ok(env.paths().includes('/api/git/review/list'))
  assert.ok(!env.paths().includes('/api/git/review/rev-parse'), 'the start commit is kept')
  assert.equal(messageCalls(env).length, 1)
  await env.unmount()
})

test('every scope draws the folder tree and shows file names only', async () => {
  const files = [row('src/b/two.js', 1, 0), row('top.md', 1, 0), row('src/one.js', 1, 0), row('src/b/new/', 0, 0, '?')]
  const env = await boot({ files })
  await env.mount()
  const expected = ['▾ repo', '  ▾ src', '    ▾ b', '      A new/', '      M two.js', '    M one.js', '  M top.md']
  for (const scope of ['Uncommitted', 'Branch', 'Last commit']) {
    if (scope !== 'Uncommitted') await click(byText(scope))
    // A commit lists no untracked folder; its files with no removed lines are marked new.
    const want = scope === 'Last commit' ? expected.filter(r => !r.endsWith('A new/')) : expected
    assert.deepEqual(listed().map(r => r.replace(/new (?=\S+\.)/, 'M ')), want, scope)
  }
  assert.ok(fileRow('src/b/two.js'), 'a row still opens by its full path')
  assert.match($('.hd style').textContent, /\.hd-file\{[^}]*padding:0 6px;/)
  await env.unmount()
})

test('folders with only the filesystem root or a home in common are separate trees with their paths', async () => {
  const h = history()
  h.write('/a/app/x.py', 'x\n', REAL.created)
  h.write('/b/app/lib/y.py', 'y\n', REAL.created)
  h.write('/etc/z.conf', 'z\n', REAL.created)
  const env = await bootSession({
    h, state: anywhere(), visible: false, repos: { '/a/app': [], '/b/app': [] },
    respond: url => {
      if (url.pathname !== '/api/fs/git-root') return undefined
      return { root: /^\/[ab]\/app/.exec(url.searchParams.get('path'))?.[0] ?? null }
    }
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  const expected = ['▾ /a/app', '  A x.py', '▾ /b/app/lib', '  A y.py', '▾ /etc', '  A z.conf']
  assert.deepEqual(drawn(), expected)
  await click($$('.hd-entry')[0])
  await env.mount()
  env.$visible.set(true)
  await settle()
  assert.deepEqual(listed(), expected)
  await close()
  await env.unmount()
})

const key = (node, name) => React.act(async () => node.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })))
const folderRow = label => $$('.hd-files [data-folder]').find(n => n.querySelector('.hd-label').textContent === label)
const listFolder = label => $$('button.hd-folder').find(n => n.querySelector('.hd-label').textContent === label)

/** A session in ~/projects/dev with a repo nested in it, as in the report. */
async function nested(extra = []) {
  const dev = '/home/u/projects/dev'
  const h = history()
  for (const path of [`${dev}/backlog/todo.md`, `${dev}/hermes-session-files/desktop/plugin.js`, ...extra]) h.write(path, 'x\n', REAL.created)
  const env = await bootSession({ h, state: { cwd: atom(dev) }, repos: { [dev]: [], [`${dev}/hermes-session-files`]: [] } })
  return { env, dev, close: await env.composers('s1') }
}

test('a nested repo sits under its parent folder, in the list and the pane, with chains in one row', async () => {
  const { env, dev, close } = await nested()
  await click($('.hd-changes'))
  const expected = ['▾ dev', '  ▾ backlog', '    A todo.md', '  ▾ hermes-session-files/desktop', '    A plugin.js']
  assert.deepEqual(drawn(), expected)
  assert.equal(listFolder('dev').title, dev)
  await env.mount()
  env.$visible.set(true)
  await settle()
  assert.deepEqual(listed(), expected)
  await close()
  await env.unmount()
})

test('folders fold by click and keyboard, say how many files they hold, and a picked file unfolds', async () => {
  const { env, dev, close } = await nested()
  await env.mount()
  env.$visible.set(true)
  await settle()
  env.requests.length = 0
  await click(folderRow('dev'))
  assert.deepEqual(listed(), ['▸ dev 2'])
  assert.equal(folderRow('dev').getAttribute('aria-expanded'), 'false')
  assert.equal(folderRow('dev').tabIndex, 0)
  folderRow('dev').focus()
  await key(folderRow('dev'), 'Enter')
  assert.equal(listed().length, 5)
  assert.equal(document.activeElement, folderRow('dev'), 'the keyboard stays on the row')
  await key(folderRow('hermes-session-files/desktop'), ' ')
  assert.deepEqual(listed().slice(3), ['  ▸ hermes-session-files/desktop 1'])
  assert.equal(env.requests.length, 0, 'folding asks nothing')

  await click($('.hd-changes'))
  env.requests.length = 0
  assert.equal(drawn().length, 5, 'the list folds on its own')
  await click(listFolder('backlog'))
  assert.equal(drawn()[1], '  ▸ backlog 1')
  assert.equal(listFolder('backlog').getAttribute('aria-expanded'), 'false')
  await click($$('.hd-entry')[0])
  assert.equal(fileRow(`${dev}/hermes-session-files/desktop/plugin.js`)?.getAttribute('aria-current'), 'true', 'the pane unfolds to the picked file')
  await close()
  await env.unmount()
})

test('files directly in a home, elsewhere or on another machine stay in their own trees', async () => {
  const { close } = await nested(['/home/u/notes.md', '/home/u/.config/app.toml'])
  await click($('.hd-changes'))
  await click($('.hd-toggle'))
  assert.deepEqual(drawn(), ['▾ dev', '  ▾ backlog', '    A todo.md', '  ▾ hermes-session-files/desktop', '    A plugin.js',
    '  ▾ ~', '    A notes.md', '  ▾ ~/.config', '    A app.toml'], 'outside files sit in their group, in their own trees')
  assert.equal($$('button.hd-folder').find(n => n.querySelector('.hd-label').textContent === '~/.config').classList.contains('hd-apart'), true, 'each further tree is ruled off')
  await close()
})

test('"~" stands only for the session folder\'s home; other homes and /root show in full', async () => {
  const { env, close } = await nested(['/home/u/x/a.md', '/home/b/x/b.md', '/root/x/c.md'])
  await click($('.hd-changes'))
  await click($('.hd-toggle'))
  const tops = rows => rows.filter(r => r.trimStart().startsWith('▾')).map(r => r.trim())
  const expected = ['▾ dev', '▾ backlog', '▾ hermes-session-files/desktop', '▾ /home/b/x', '▾ ~/x', '▾ /root/x']
  assert.deepEqual(tops(drawn()), expected)
  await env.mount()
  env.$visible.set(true)
  await settle()
  await click($('.hd-group'))
  assert.deepEqual(tops(listed()), expected.toSpliced(3, 0, '▾ Other changes'), 'the pane also draws the group row')
  await close()
  await env.unmount()
})

test('a picked file with a relative or Windows path unfolds its folder in the pane', async () => {
  for (const [path, dir] of [['src/a.js', './src'], ['C:\\work\\src\\a.js', 'C:/work/src']]) {
    const h = history()
    h.write(path, 'x\n', REAL.created, { device: 'box' })
    const env = await bootSession({ h, visible: false })
    const close = await env.composers('s1')
    await env.mount()
    env.$visible.set(true)
    await settle()
    const node = () => $$('.hd-files [data-folder]').find(n => n.title === dir)
    await click(node())
    assert.equal(node().getAttribute('aria-expanded'), 'false', path)
    await click($('.hd-changes'))
    await click($('.hd-entry'))
    assert.equal(node().getAttribute('aria-expanded'), 'true', path)
    await close()
    await env.unmount()
  }
})

test('a closed Files list builds no tree', async t => {
  const sort = Array.prototype.sort
  t.after(() => { Array.prototype.sort = sort })
  let builds = 0 // each build sorts its trees once
  Array.prototype.sort = function (compare) {
    if (this[0]?.dirs) builds++
    return sort.call(this, compare)
  }
  const { close } = await nested()
  assert.match($('.hd-changes').textContent, /Files 2/, 'the files were read')
  assert.equal(builds, 0)
  await click($('.hd-changes'))
  assert.ok(builds > 0, 'the probe sees a build')
  await close()
})

test('a refresh of the pane keeps the keyboard on its folder row', async () => {
  const files = [row('src/one.js', 1, 0)]
  const env = await boot({ files })
  await env.mount()
  const before = folderRow('src')
  before.focus()
  files.push(row('src/two.js', 1, 0))
  await click($('.hd-refresh'))
  await settle()
  assert.equal(listed().length, 3, 'the list was redrawn')
  assert.notEqual(folderRow('src'), before)
  assert.equal(document.activeElement, folderRow('src'))
  await env.unmount()
})

test('a git scope roots its tree at what its files share, and still opens by the repo path', async () => {
  const env = await boot({ files: [row('desktop/a.js', 1, 0), row('desktop/b.js', 1, 0)], diffs: { 'desktop/a.js': '@@ -0,0 +1 @@\n+hi\n' } })
  await env.mount()
  assert.deepEqual(listed(), ['▾ desktop', '  M a.js', '  M b.js'])
  assert.equal(folderRow('desktop').title, '/repo/desktop')
  await click(fileRow('desktop/a.js'))
  assert.match(diffText(), /\+hi/)
  await env.unmount()
})

test('5,000 files make a tree quickly, the list keeps its row cap and the pane stays small', async () => {
  const files = Array.from({ length: 5000 }, (_, i) => row(`src/d${i % 50}/e${i % 7}/f${i}.js`, 1, 0))
  const env = await boot({ files })
  const start = performance.now()
  await env.mount()
  await click(folderRow('src'))
  await click(folderRow('src'))
  assert.ok(performance.now() - start < 5000)
  assert.ok($$('.hd-files .hd-row').length < 100)
  await env.unmount()

  const h = history()
  for (let i = 0; i < 1100; i++) h.write(`/w/d${i % 10}/f${i}.py`, 'x\n')
  const session = await bootSession({ h, visible: false, state: { cwd: atom('/w') } })
  const close = await session.composers('s1')
  await click($('.hd-changes'))
  assert.equal($$('.hd-entry').length + $$('button.hd-folder').length, 1000)
  assert.match(gaps(), new RegExp(`${1100 - $$('.hd-entry').length} more in the Viewer pane`))
  await close()
})

test('added and removed lines carry a strong tint, a coloured sign and an edge bar in both views', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  const css = $('.hd style').textContent
  assert.match(css, /\.hd-add,\.hd-del\{--hd-tone:var\(--ui-green[^}]*var\(--hd-tone\) 30%/)
  assert.match(css, /\.hd-del\{--hd-tone:var\(--ui-red/)
  assert.match(css, /::before\{[^}]*width:3px;background:var\(--hd-tone\)/)
  assert.match(css, /\.hd-del \.hd-sign\{color:var\(--hd-tone\)/)
  await click(labelled('Split view'))
  assert.deepEqual($$('.hd-diff .hd-del .hd-sign').map(n => n.textContent), ['-', '-'])
  assert.ok($$('.hd-diff .hd-add .hd-sign').every(n => n.textContent === '+'))
  await env.unmount()
})

test('a new folder git cannot list keeps its row and the session list', async () => {
  const h = history()
  h.write('/repo/fresh/n.py', 'x\n', REAL.created)
  const env = await bootSession({
    h, repos: { '/repo': [row('fresh/', 0, 0, '?')] },
    respond: url => { if (url.pathname === '/api/fs/list') throw new Error('denied') }
  })
  await env.mount()
  assert.ok(fileRow('/repo/fresh/n.py'))
  assert.ok(fileRow('/repo/fresh/'))
  await env.unmount()
})

// Each entry's mark, name and agents; its counts cell has tests of its own.
const entries = () => $$('.hd-entry').map(e => ['.hd-mark', '.hd-label'].map(cell => e.querySelector(cell).textContent))
/** The composer list as drawn. */
const drawn = () => $$('.hd-folder, .hd-machine, .hd-entry').map(e => shownRow(e, 8, e.classList.contains('hd-entry')))
const gaps = () => $$('.hd-gap').map(e => e.textContent).join('\n')
const escape = () => React.act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))

/**
 * A session that delegated one task and created one card. The subagent delegated again; the card
 * has a child card. Every worker ran in another profile.
 */
function spawned(wrap) {
  const root = history('stored1', wrap)
  root.write('/repo/sub/mine.py', 'x\n', REAL.created)
  root.tool('delegate_task', { tasks: [{ goal: 'Tidy the docs, then report back.' }] }, { status: 'dispatched', delegation_id: 'd1' })
  root.tool('kanban_create', { title: 'build', assignee: 'coder' }, { ok: true, task_id: 't_1' })
  const sub = history('sub1')
  sub.patch('/repo/sub/docs.md', REAL.patch.replaceAll('/w/a.py', '/repo/sub/docs.md'))
  sub.tool('delegate_task', { goal: 'Check links' }, { results: [] })
  sub.tool('execute_code', { code: '1' }, { output: '' })
  const nested = history('nested1')
  nested.write('/w/links.txt', 'x\n', REAL.created)
  const worker = history('w1')
  worker.write('/srv/app/built.py', 'x\n', REAL.created)
  worker.patch('/repo/sub/mine.py', REAL.patch.replaceAll('/w/a.py', '/repo/sub/mine.py'))
  const second = history('w2')
  second.write('/srv/app/review.md', 'x\n', REAL.created)
  const sessions = { stored1: root.rows, sub1: sub.rows, nested1: nested.rows, w1: worker.rows, w2: second.rows }

  const task = (id, session_id, status = 'running') => ({ id, session_id, status, assignee: id === 't_1' ? 'coder' : 'reviewer', current_run_id: 1, completed_at: null })
  const run = (id, profile, ended_at = null, metadata = null) => ({ id, profile, ended_at, metadata })
  const world = {
    sessions, root, sub, worker,
    tasks: { t_1: task('t_1', 'stored1'), t_2: task('t_2', null, 'done'), t_9: task('t_9', 'someone-else') },
    details: {
      t_1: {
        links: { children: ['t_2'], parents: [] }, runs: [run(1, 'coder')],
        events: [{ kind: 'owner_admitted', run_id: 1, payload: { session_id: 'w1', db: '/home/u/.hermes/profiles/coder/state.db' } }]
      },
      t_2: { links: { children: [], parents: ['t_1'] }, events: [], runs: [run(2, 'reviewer', 5, { worker_session_id: 'w2' })] }
    },
    hits: {
      '"Tidy the docs then report back"': [
        { session_id: 'sub1', lineage_root: 'sub1', parent_session_id: 'stored1' },
        { session_id: 'foreign', lineage_root: 'foreign', parent_session_id: 'another-chat' }
      ],
      '"Check links"': [{ session_id: 'nested1', lineage_root: 'nested1', parent_session_id: 'sub1' }]
    }
  }
  world.respond = url => {
    if (url.pathname === '/api/sessions/search') return { results: world.hits[url.searchParams.get('q')] ?? [] }
    if (url.pathname === '/api/plugins/kanban/boards') return { boards: [{ slug: 'dev', counts: { running: 1 } }, { slug: 'empty', counts: {} }] }
    if (url.pathname === '/api/plugins/kanban/board') return { columns: [{ name: 'running', tasks: Object.values(world.tasks) }] }
    const id = /^\/api\/plugins\/kanban\/tasks\/(.+)$/.exec(url.pathname)?.[1]
    if (id) return { task: world.tasks[id], ...world.details[id] }
    return undefined
  }
  return world
}
const read = env => messageCalls(env).map(r => [new URL(r.path, 'http://x').pathname.split('/')[3], r.profile, new URL(r.path, 'http://x').searchParams.get('limit')])

test('the Files list covers subagents, nested ones, worker cards and their children, naming each', async () => {
  const world = spawned()
  const env = await bootSession({
    sessions: world.sessions, respond: world.respond, visible: false,
    repos: { '/repo': [row('sub/mine.py', 1, 1), row('made-by-shell.txt', 1, 0, '?')] },
    state: { cwd: atom('/repo') }
  })
  const close = await env.composers('s1')
  assert.equal($('.hd-files-list'), null)
  assert.equal(badge(), 'Files 3', 'the session folder\'s files, git-only ones too')
  await click($('.hd-changes'))
  assert.equal($('.hd-changes').getAttribute('aria-expanded'), 'true')
  assert.deepEqual(drawn(), [
    '▾ repo', '  ▾ sub', '    M docs.md', '    A mine.py', '  A made-by-shell.txt'
  ])
  assert.match($$('.hd-entry')[2].title, /made-by-shell\.txt\nadded\ngit, since deadbee$/)
  assert.doesNotMatch(gaps(), /terminal run|Never listed/, 'the Files list carries no standing disclaimer')
  const all = env.requests.map(r => r.path).join(' ')
  assert.doesNotMatch(all, /foreign|t_9|board=empty/, 'other chats, their cards and empty boards are left alone')
  for (const r of env.requests) assert.deepEqual(Object.keys(r).sort(), ['connectionId', 'path', 'profile'], 'GET only')

  await click($('.hd-toggle'))
  assert.deepEqual(drawn().slice(5), ['  ▾ /srv/app', '    A built.py', '    A review.md', '  ▾ /w', '    A links.txt'], 'the rest is under Other changes')

  await escape()
  assert.equal($('.hd-files-list'), null)
  await click($('.hd-changes'))
  await click($('.hd-changes'))
  assert.equal($('.hd-files-list'), null, 'a second click collapses')
  await close()
})

test('calls through the tool_call wrapper are read as the tools they call', () => {
  const fill = (h, rowName) => {
    h.write('/w/a', 'x\n', REAL.created)
    h.patch('/w/b', REAL.patch.replaceAll('/w/a.py', '/w/b'))
    h.tool('terminal', { command: 'cd /srv/x && make' }, { output: '' })
    h.tool('delegate_task', { goal: 'refused' }, { error: 'no' })
    h.tool('delegate_task', { goal: 'Look around' }, { status: 'dispatched', delegation_id: 'd' })
    h.tool('kanban_create', { title: 't' }, { ok: true, task_id: 't_1' })
    if (rowName) for (const r of h.rows) if (r.role === 'tool') r.tool_name = rowName
    const ledger = loaded.newLedger()
    loaded.applyRows(ledger, h.rows, '/w')
    return ledger
  }
  const shape = l => [[...l.files.values()].map(f => [f.path, f.ops.map(o => o.diff)]), [...l.workdirs], [...l.delegations.values()], [...l.cards], l.ran.size, l.calls.size]
  const direct = shape(fill(history()))
  assert.deepEqual(direct.slice(2), [[['Look around']], ['call11'], 1, 0])
  for (const wrap of ['tool_call', 'mcp__hermes__tool_call']) {
    assert.deepEqual(shape(fill(history('stored1', wrap))), direct)
    assert.deepEqual(shape(fill(history('stored1', wrap), wrap)), direct, 'a result row that names only the wrapper')
  }
  // Arguments and the call list as strings, and the single-call form.
  for (const args of [{ calls: JSON.stringify([{ name: 'kanban_create', arguments: '{}' }]) }, { name: 'kanban_create', arguments: {} }]) {
    const ledger = loaded.newLedger()
    loaded.applyRows(ledger, [{ role: 'assistant', tool_calls: [{ id: 'c', function: { name: 'tool_call', arguments: JSON.stringify(args) } }] }], '/w')
    assert.deepEqual([...ledger.cards], ['c'])
  }
})

test('wrapped kanban_create and delegate_task find the same workers', async () => {
  const world = spawned('tool_call')
  const env = await bootSession({ sessions: world.sessions, respond: world.respond, visible: false, repos: { '/repo': [] }, state: { cwd: atom('/repo/sub') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.ok(entries().length > 0, 'the workers were found')
  await close()
})

test('a wrapped tool event counts as its inner tool; other wrapped calls ask nothing', async () => {
  const h = history('stored1', 'tool_call')
  h.write('/w/one', 'x', REAL.created)
  const env = await bootSession({ state: anywhere(), h })
  const close = await env.composers('s1')
  const emit = name => env.emit('tool.complete', { session_id: 's1', payload: { name: 'tool_call', args: { calls: [{ name, arguments: {} }] } } })
  env.requests.length = 0
  await emit('session_search')
  assert.equal(env.requests.length, 0)
  h.write('/w/two', 'x', REAL.created)
  await emit('write_file')
  assert.equal(messageCalls(env).length, 1)
  assert.equal(badge(), 'Files 2')
  env.requests.length = 0
  h.tool('kanban_create', { title: 't' }, { ok: true, task_id: 't_1' })
  await emit('kanban_create')
  assert.ok(env.paths().includes('/api/plugins/kanban/boards'))
  await close()
})

test('worker progress re-reads only the session that changed; expanding reads newest pages only', async () => {
  const world = spawned()
  const env = await bootSession({ state: anywhere(), sessions: world.sessions, respond: world.respond, visible: false })
  const close = await env.composers('s1')
  env.requests.length = 0
  await env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: ['unrelated'] }, { profile: 'elsewhere', full_refresh: true }] } })
  assert.equal(env.requests.length, 0)

  world.worker.write('/srv/app/later.py', 'x\n', REAL.created)
  await env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: ['w1'] }] } })
  assert.equal(badge(), 'Files 6')
  assert.deepEqual(read(env), [['w1', 'coder', '20']])
  assert.ok(!env.paths().some(p => p.startsWith('/api/plugins/') || p === '/api/sessions/search'), 'nothing new to look for')

  env.requests.length = 0
  await click($('.hd-changes'))
  assert.ok(env.paths().includes('/api/plugins/kanban/board'))
  assert.ok(read(env).every(([, , limit]) => limit === '20'))
  assert.ok(!read(env).some(([id]) => id === 'w2'), 'a finished run is not read again')
  await close()
})

test('a failed read of the focused session is still owed at the next worker broadcast', async () => {
  const world = spawned()
  let down = false
  const respond = url => {
    if (down && url.pathname === '/api/sessions/stored1/messages') throw new Error('500: busy')
    return world.respond(url)
  }
  const env = await bootSession({ state: anywhere(), sessions: world.sessions, respond, visible: false })
  const close = await env.composers('s1')
  down = true
  await env.emit('message.complete', { session_id: 's1', payload: {} })
  down = false
  env.requests.length = 0
  const changed = () => env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: ['w1'] }] } })
  await changed()
  assert.deepEqual(read(env).map(r => r[0]), ['stored1', 'w1'])
  env.requests.length = 0
  await changed()
  assert.deepEqual(read(env).map(r => r[0]), ['w1'])
  await close()
})

test('a subagent that search cannot find does not make the found ones searched again', async () => {
  const world = spawned()
  world.root.tool('delegate_task', { goal: 'Never indexed' }, { status: 'dispatched', delegation_id: 'd2' })
  const env = await bootSession({ state: anywhere(), sessions: world.sessions, respond: world.respond, visible: false })
  const close = await env.composers('s1')
  env.requests.length = 0
  await env.emit('message.complete', { session_id: 's1', payload: {} })
  const searched = env.requests.filter(r => r.path.startsWith('/api/sessions/search')).map(r => new URL(r.path, 'http://x').searchParams.get('q'))
  assert.deepEqual(searched, ['"Never indexed"'])
  await close()
})

test('a subagent found under another delegated goal does not stop its own goal being searched', async () => {
  const root = history('stored1')
  root.tool('delegate_task', { tasks: [{ goal: 'Fix the tests' }, { goal: 'Fix the tests in the parser' }] }, { status: 'dispatched', delegation_id: 'd1' })
  const one = history('one'), two = history('two')
  one.write('/w/one.py', 'x\n', REAL.created)
  two.write('/w/two.py', 'x\n', REAL.created)
  const hit = id => ({ session_id: id, lineage_root: id, parent_session_id: 'stored1' })
  let late = false
  // As the host: a phrase matches every subagent whose text holds it.
  const respond = url => url.pathname === '/api/sessions/search'
    ? { results: late && url.searchParams.get('q') === '"Fix the tests"' ? [hit('one'), hit('two')] : [hit('two')] }
    : undefined
  const env = await bootSession({ state: anywhere(), sessions: { stored1: root.rows, one: one.rows, two: two.rows }, respond, visible: false })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  late = true
  for (let i = 0; i < 2; i++) await env.emit('message.complete', { session_id: 's1', payload: {} })
  assert.equal(badge(), 'Files 2')
  await close()
})

test('nested goals sharing subagents do not leave a later-indexed one unsearched', async () => {
  const goals = ['Fix the tests in the parser module', 'Fix the tests in the parser', 'Fix the tests', 'Fix the tests']
  const indexedLate = [true, false, true, false], order = [0, 3, 1, 2]
  const root = history('stored1')
  root.tool('delegate_task', { tasks: goals.map(goal => ({ goal })) }, { status: 'dispatched', delegation_id: 'd1' })
  const sessions = { stored1: root.rows }
  goals.forEach((_, i) => {
    const child = history('k' + i)
    child.write(`/w/f${i}.py`, 'x\n', REAL.created)
    sessions['k' + i] = child.rows
  })
  let late = false
  // As the host: a phrase matches every subagent whose text holds it.
  const respond = url => {
    if (url.pathname !== '/api/sessions/search') return undefined
    const q = url.searchParams.get('q').replaceAll('"', '')
    const hits = order.filter(i => (late || !indexedLate[i]) && goals[i].includes(q))
    return { results: hits.map(i => ({ session_id: 'k' + i, lineage_root: 'k' + i, parent_session_id: 'stored1' })) }
  }
  const env = await bootSession({ state: anywhere(), sessions, respond, visible: false })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 2')
  late = true
  for (let i = 0; i < 3; i++) await env.emit('message.complete', { session_id: 's1', payload: {} })
  assert.equal(badge(), 'Files 4')
  await close()
})

test('a broadcast naming the focused session and a worker reads both', async () => {
  const world = spawned()
  const env = await bootSession({ state: anywhere(), sessions: world.sessions, respond: world.respond, visible: false })
  const close = await env.composers('s1')
  world.root.write('/srv/app/elsewhere.py', 'x\n', REAL.created)
  env.requests.length = 0
  await env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: ['w1'] }, { profile: 'default', session_ids: ['stored1'] }] } })
  assert.deepEqual(read(env).map(r => r[0]), ['stored1', 'w1'])
  assert.equal(badge(), 'Files 6')
  await close()
})

test('a list entry opens the pane on that file: diff for an edited one, whole file on request', async () => {
  const world = spawned()
  const env = await bootSession({ state: anywhere(),
    sessions: world.sessions, respond: world.respond,
    disk: { '/repo/sub/docs.md': 'whole document\n', '/srv/app/built.py': 'built now\n' }
  })
  const close = await env.composers('s1')
  const pick = async name => {
    await click($('.hd-changes'))
    await click($$('.hd-entry').find(e => e.textContent.includes(name)))
    if (!env.root) await env.mount()
  }
  await pick('docs.md')
  assert.equal($('.hd-files-list'), null)
  assert.equal(fileRow('/repo/sub/docs.md').getAttribute('aria-current'), 'true')
  assert.match(diffText(), /-b.*\+c/)
  assert.equal($('.hd-mode').hidden, false)
  await click(byText('Full file'))
  assert.match(diffText(), /whole document/)
  assert.doesNotMatch(diffText(), /-b/)
  assert.deepEqual([env.params(-1).session_id, env.params(-1).profile], ['sub1', 'default'])
  await click($$('.hd-mode button')[0])
  assert.match(diffText(), /-b.*\+c/)

  await pick('built.py')
  assert.match(diffText(), /\+built now/)
  assert.equal($('.hd-mode').hidden, false, 'a new file opens as a diff and can be read whole')
  await click(byText('Full file'))
  assert.doesNotMatch(diffText(), /\+built/)
  assert.match(diffText(), /built now/)
  assert.equal($$('.hd-diff .hd-add').length, 0)
  await click($$('.hd-mode button')[0])
  assert.match(diffText(), /\+built now/)
  assert.deepEqual([env.params(-1).session_id, env.params(-1).profile], ['w1', 'coder'])
  await close()
  await env.unmount()
})

test('what cannot be followed is said, and nothing is guessed', async () => {
  const h = history()
  h.tool('delegate_task', { goal: 'vanished work' }, { status: 'dispatched', delegation_id: 'd' })
  h.tool('delegate_task', { goal: 'refused work' }, { error: 'too many' })
  h.tool('kanban_create', { title: 'x', assignee: 'analyst' }, { ok: true, task_id: 't_5' })
  const env = await bootSession({
    h, visible: false,
    respond: url => {
      if (url.pathname === '/api/sessions/search') return { results: [{ session_id: 'x', parent_session_id: 'not-ours' }] }
      if (url.pathname === '/api/plugins/kanban/boards') return { boards: [{ slug: 'dev', counts: { blocked: 1 } }] }
      if (url.pathname === '/api/plugins/kanban/board') return { columns: [{ tasks: [{ id: 't_5', session_id: 'stored1', status: 'blocked' }] }] }
      if (url.pathname === '/api/plugins/kanban/tasks/t_5') return { task: { id: 't_5', status: 'blocked' }, links: {}, events: [], runs: [{ id: 1, profile: 'analyst', ended_at: 3 }] }
      return undefined
    }
  })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 0', 'spawned work keeps the button, so it can be expanded')
  await click($('.hd-changes'))
  assert.match(gaps(), /1 delegated task not found/)
  assert.match(gaps(), /Card t_5: a run by analyst has no recorded session, so its edits cannot be shown/)
  assert.doesNotMatch(env.paths().join(' '), /\/sessions\/x/)
  await close()

  const broken = await bootSession({ h, visible: false, respond: url => { if (url.pathname.includes('kanban')) throw new Error('503') } })
  const off = await broken.composers('s1')
  await click($('.hd-changes'))
  assert.match(gaps(), /Kanban could not be read, so worker edits may be missing: 503/)
  await off()
})

test('a live subagent event names a child that search has not found yet', async () => {
  const h = history()
  h.say('go')
  const child = history('kid')
  child.write('/w/kid.txt', 'x', REAL.created)
  const env = await bootSession({ state: anywhere(), sessions: { stored1: h.rows, kid: child.rows }, visible: false })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 0')
  await env.emit('subagent.start', { session_id: 's1', payload: { child_session_id: 'kid', goal: 'live one' } })
  assert.equal(badge(), 'Files 1')
  await click($('.hd-changes'))
  assert.deepEqual(entries(), [['A', 'kid.txt']])
  await close()
})

test('a write with no stored diff takes new or edited from git, whose diff goes first', async () => {
  const h = history()
  h.write('/repo/old.py', 'content now\n')
  h.write('/repo/fresh.py', 'x\n')
  const env = await bootSession({
    h, repos: { '/repo': [row('old.py', 1, 1), row('fresh.py', 1, 0, '?'), row('.worktrees/', 0, 0, '?')] },
    diffs: { 'old.py': '@@ -1 +1 @@\n-before\n+content now\n' }, disk: { '/repo/fresh.py': 'x\n' }
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual(entries().map(e => e.slice(0, 2)), [['A', 'fresh.py'], ['M', 'old.py']])
  await click($$('.hd-entry')[1])
  await env.mount()
  assert.match(diffText(), /^.*git: all changes since.*-before.*content written/)
  assert.ok(!env.paths().includes('/api/fs/list'), '.worktrees is not listed')
  await close()
  await env.unmount()
})

test('folders, goal phrases and worker profiles are read only from what is written', () => {
  assert.deepEqual(commandDirs('cd /a/b && make; git -C "/c d" log\n(cd ~/e) | cd rel; cd $HOME; echo cd /no'), ['/a/b', '/c d', '~/e'])
  assert.equal(goalPhrase('Fix "quoted" self-hosted thing: one two three four five'), '"Fix quoted self hosted thing one two three"')
  assert.equal(goalPhrase('***'), '')
  assert.deepEqual(['/h/.hermes/profiles/coder/state.db', '/h/.hermes/state.db', undefined].map(profileOfDb), ['coder', 'default', ''])
})

// ── Review findings ──

const kanbanCalls = env => env.paths().filter(p => p.startsWith('/api/plugins/kanban/'))
/** A bridge whose transcript replies wait to be released. */
const held = () => {
  const pending = []
  return {
    pending,
    respond: url => url.pathname.endsWith('/messages') ? new Promise(resolve => pending.push(resolve)) : undefined,
    async reply(i, rows) {
      await React.act(async () => pending[i]({ messages: rows, pagination: {} }))
      await settle()
    }
  }
}

test('button and pane update while events keep arriving', async () => {
  for (const pane of [false, true]) {
    const bridge = held()
    const env = await bootSession({ state: anywhere(), sessions: {}, visible: pane, respond: bridge.respond })
    const close = await env.composers('s1')
    if (pane) await env.mount()
    const h = history()
    const write = async path => {
      h.write(path, 'x', REAL.created)
      await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
    }
    await write('/w/1')
    await write('/w/2')
    await bridge.reply(0, h.rows.slice(0, 2))
    assert.equal(badge(), 'Files 1', 'published although another read is due')
    await write('/w/3')
    await bridge.reply(1, h.rows.slice(0, 4))
    assert.equal(badge(), 'Files 2')
    if (pane) assert.deepEqual(listed(), ['▾ w', '  A 1', '  A 2'])
    await write('/w/4')
    await bridge.reply(2, h.rows)
    assert.equal(badge(), 'Files 4')
    if (pane) assert.equal(listed().length, 5)
    await close()
    if (pane) await env.unmount()
  }
})

test('committed new and deleted files are not called edited', async () => {
  const h = history()
  h.write('/repo/written.py', 'x\n') // no preview, as a kanban worker's rows
  h.write('/repo/removed.py', 'x\n')
  const stats = []
  const env = await bootSession({
    h, visible: false,
    repos: { '/repo': [row('written.py', 1, 0), row('by_shell.py', 2, 0), row('gone.py', 0, 3), row('removed.py', 0, 1), row('trimmed.py', 0, 1), row('grown.py', 1, 0), row('edited.py', 1, 1)] },
    respond: url => {
      const ref = url.searchParams.get('ref')
      if (ref?.startsWith('deadbeefcafe:')) return { sha: ['gone.py', 'removed.py', 'trimmed.py', 'grown.py', 'edited.py'].includes(ref.split(':')[1]) ? 'aaaa' : null }
      if (url.pathname !== '/api/fs/stat') return undefined
      stats.push(url.searchParams.get('path'))
      if (url.searchParams.get('path') !== '/repo/trimmed.py') throw new Error('404: File not found')
      return { size: 3 }
    },
    disk: { '/repo/by_shell.py': 'x\n' }
  })
  const close = await env.composers('s1')
  assert.equal(refs(env).filter(r => r.includes(':') && !r.startsWith('HEAD@')).length, 0, 'marks nobody can see are not asked for')
  assert.deepEqual(stats.sort(), ['/repo/edited.py', '/repo/gone.py', '/repo/trimmed.py'], 'only the age of unrecorded files that remove lines, for the count')
  await click($('.hd-changes'))
  assert.deepEqual(entries().map(e => e.slice(0, 2)), [
    ['A', 'by_shell.py'], ['M', 'edited.py'], ['D', 'gone.py'], ['M', 'grown.py'],
    ['D', 'removed.py'], ['M', 'trimmed.py'], ['A', 'written.py']
  ])
  await click($$('.hd-entry')[0])
  await env.mount()
  env.$visible.set(true)
  await settle()
  assert.deepEqual(listed().map(r => r.trim()).filter(r => /gone|by_shell|written|removed/.test(r)).sort(), ['A by_shell.py', 'A written.py', 'D gone.py', 'D removed.py'])
  await close()
  await env.unmount()
})

/** 12 repos the session wrote in, each with four new folders. */
async function twelveRepos(visible) {
  const h = history(), repos = {}
  for (let i = 0; i < 12; i++) {
    repos[`/r${i}`] = [0, 1, 2, 3].map(k => row(`new${k}/`, 0, 0, '?'))
    h.write(`/r${i}/f`, 'x', REAL.created)
  }
  const env = await bootSession({ state: anywhere(), h, repos, visible, respond: url => url.pathname === '/api/fs/list' ? { entries: [{ name: 'x', isDirectory: false }] } : undefined })
  return { h, env }
}

test('a terminal call reads no git and lists no folder; the end of its turn does', async () => {
  for (const pane of [false, true]) {
    const { h, env } = await twelveRepos(pane)
    const close = await env.composers('s1')
    if (pane) await env.mount()
    env.requests.length = 0
    h.tool('terminal', { command: 'ls' }, { output: '' })
    for (const name of ['terminal', 'execute_code']) await env.emit('tool.complete', { session_id: 's1', payload: { name } })
    assert.deepEqual(env.paths(), [])
    await env.emit('message.complete', { session_id: 's1' })
    assert.equal(env.paths().filter(p => p === '/api/git/review/list').length, 12)
    assert.equal(badge(), 'Files 60', 'new folders are still counted by their files')
    await close()
    if (pane) await env.unmount()
  }
})

test('a turn that wrote nothing is one transcript read: no kanban, no git', async () => {
  const h = history()
  h.write('/repo/f', 'x', REAL.created)
  let n = 1
  const env = await bootSession({
    h, repos: { '/repo': [] }, visible: false,
    respond: url => url.pathname === '/api/plugins/kanban/boards' ? { boards: [{ slug: 'a', counts: { running: n++ } }] } : undefined
  })
  const close = await env.composers('s1')
  assert.deepEqual(kanbanCalls(env), [], 'no card, so no board is read at all')
  env.requests.length = 0
  h.say('just talking')
  await env.emit('message.complete', { session_id: 's1' })
  assert.equal(env.requests.length, 1)
  assert.equal(messageCalls(env).length, 1)
  await close()
})

test('an unstarted card is looked at once per unknown session, and its worker is still found', async () => {
  const world = spawned()
  world.tasks.t_1.status = 'todo'
  const started = world.details.t_1
  world.details.t_1 = { ...started, runs: [], events: [] }
  const env = await bootSession({ state: anywhere(), sessions: world.sessions, respond: world.respond, visible: false, repos: {} })
  const close = await env.composers('s1')
  const changed = id => env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: [id] }] } })
  env.requests.length = 0
  await changed('chat')
  assert.equal(env.requests.length, 1, 'the transcript and the card: no board list')
  env.requests.length = 0
  for (let i = 0; i < 5; i++) await changed('chat')
  assert.equal(env.requests.length, 0)
  const files = badge()
  world.details.t_1 = started
  world.tasks.t_1.status = 'running'
  await changed('w1')
  assert.notEqual(badge(), files, 'the worker that started is read')
  await close()
})

test('only a few recent sessions are kept, and nothing once the composer is gone', async () => {
  const sessions = {}
  for (const id of ['stored1', 'a', 'b', 'c', 'd']) {
    const h = history(id)
    h.write(`/w/${id}`, 'x', REAL.created)
    for (let i = 0; i < 60; i++) h.say(`filler ${i}`) // longer than one newest page
    sessions[id] = h.rows
  }
  const env = await bootSession({ sessions, visible: false })
  let close = await env.composers('s1')
  const visit = async id => {
    env.requests.length = 0
    await React.act(async () => env.state.focusedStoredSessionId.set(id))
    await settle()
    return read(env).map(r => r[2])
  }
  for (const id of ['a', 'b', 'c', 'd']) await visit(id)
  assert.deepEqual(await visit('c'), ['20'], 'a recent session is kept')
  assert.deepEqual(await visit('stored1'), ['20', '500'], 'an old one was released, so it is read whole')
  await close()
  await settle()
  env.requests.length = 0
  close = await env.composers('s1')
  assert.deepEqual(read(env).map(r => r[2]), ['500'], 'released on unmount: nothing left to carry over')
  await close()
})

test('a write_file preview is read from the stored metadata, nested or flat', () => {
  const nested = { tool_result_metadata: { inline_diff: REAL.created } }
  const shapes = [nested, JSON.stringify(nested), { tool_result_metadata: JSON.stringify(nested.tool_result_metadata) }, { inline_diff: REAL.created }]
  for (const shape of shapes) {
    const h = history()
    h.write('/w/new.py', 'one\ntwo\n', REAL.created)
    h.rows.at(-1).display_metadata = shape
    const ledger = loaded.newLedger()
    loaded.applyRows(ledger, h.rows, '/w')
    const [op] = ledger.files.get('/w/new.py').ops
    assert.equal(op.created, true)
    assert.match(op.diff, /^@@ -0,0 \+1,2 @@\n\+one\n\+two$/)
  }
})

test('call arguments and unused written content are not kept', () => {
  const h = history()
  h.write('/w/whole', 'long content', REAL.created)
  h.write('/w/blind', 'shown because no diff was stored')
  h.tool('patch', { path: '/w/p', old_string: 'a', new_string: 'b' }, { success: true, diff: REAL.patch })
  h.tool('terminal', { command: 'ls' }, 'ok')
  const ledger = loaded.newLedger()
  loaded.applyRows(ledger, h.rows, '/w')
  assert.equal(ledger.calls.size, 0)
  loaded.applyRows(ledger, h.rows, '/w') // the newest page is read again later
  assert.equal(ledger.calls.size, 0)
  assert.deepEqual(['/w/whole', '/w/blind'].map(path => ledger.files.get(path).ops[0].content), [null, 'shown because no diff was stored'])
})

test('with the pane open a tool event reads the transcript once', async () => {
  const h = history()
  h.write('/w/one', 'x', REAL.created)
  const env = await bootSession({ state: anywhere(), h })
  const close = await env.composers('s1')
  await env.mount()
  env.requests.length = 0
  h.write('/w/two', 'x', REAL.created)
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
  assert.equal(messageCalls(env).length, 1)
  assert.equal(badge(), 'Files 2')
  assert.equal(listed().length, 3)
  env.requests.length = 0
  await env.emit('message.complete', { session_id: 's1' })
  assert.equal(messageCalls(env).length, 1)
  await close()
  await env.unmount()
})

test('git follows a working folder that changes after the session ids, or when the session moves', async () => {
  const a = history()
  a.say('hello')
  const b = history('stored2')
  b.say('hello')
  const repos = { '/A': [row('a1', 1, 0, '?'), row('a2', 1, 0, '?')], '/B': [row('b1', 1, 0, '?')], '/C': [] }
  const env = await bootSession({ sessions: { stored1: a.rows, stored2: b.rows }, repos, visible: false, state: { cwd: atom('/A') } })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 2')
  await close()
  const both = await env.composers('s1', 's2')
  await React.act(async () => {
    env.state.focusedSessionId.set('s2')
    env.state.activeSessionId.set('s2')
    env.state.focusedStoredSessionId.set('stored2')
  })
  await settle()
  await React.act(async () => env.state.cwd.set('/B'))
  await settle()
  const badges = () => $$('.hd-changes').map(n => n.textContent)
  assert.deepEqual(badges(), ['Files 2+2 −0', 'Files 1+1 −0'], 'the unfocused composer keeps its last count and totals')
  await click($$('.hd-changes')[1])
  assert.deepEqual(entries().map(e => e[1]), ['b1'])
  await React.act(async () => env.state.cwd.set('/C'))
  await settle()
  assert.deepEqual(badges(), ['Files 2+2 −0', 'Files 0'])
  await both()
})

test('a focused tile that moves folder reads git there; other session.info events ask nothing', async () => {
  const h = history()
  h.say('hello')
  const env = await bootSession({
    h, visible: false, repos: { '/A': [row('a1', 1, 0, '?')], '/B': [row('b1', 1, 0, '?'), row('b2', 1, 0, '?')] },
    state: { activeSessionId: atom('main'), focusedSessionOwner: atom({ connectionId: 'vm', profile: 'default' }) }
  })
  const info = cwd => env.emit('session.info', { session_id: 's1', payload: { cwd } })
  await info('/A')
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  env.requests.length = 0
  await info('/A')
  assert.equal(env.requests.length, 0)
  await info('/B')
  assert.equal(badge(), 'Files 2')
  await close()
})

test('a file deleted before and written again is not called deleted while the turn runs', async () => {
  // Deleted as git says it, or as the check of a committed path finds it.
  for (const committed of [false, true]) {
    const h = history()
    h.write('/repo/f', 'one\n')
    const env = await bootSession({
      h, visible: false, repos: { '/repo': [committed ? row('f', 0, 1) : { ...row('f', 0, 1), status: 'D' }] },
      respond: url => { if (url.pathname === '/api/fs/stat') throw new Error('404: File not found') }
    })
    const close = await env.composers('s1')
    await click($('.hd-changes'))
    assert.deepEqual(entries().map(e => e[0]), ['D'])
    h.write('/repo/f', 'two\n')
    env.requests.length = 0
    await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
    assert.deepEqual(entries().map(e => e[0]), ['M'])
    assert.ok(!env.paths().includes('/api/git/review/list'))
    await close()
  }
})

test('a card read that fails is tried again on the next event', async () => {
  const world = spawned()
  world.tasks.t_1.status = 'todo'
  const started = world.details.t_1
  world.details.t_1 = { ...started, runs: [], events: [] }
  let fail = false
  const env = await bootSession({
    sessions: world.sessions, visible: false, repos: { '/repo': [] },
    respond: url => {
      if (fail && url.pathname === '/api/plugins/kanban/tasks/t_1') throw new Error('500: busy')
      return world.respond(url)
    }
  })
  const close = await env.composers('s1')
  const changed = id => env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: [id] }] } })
  const worker = () => read(env).some(([id]) => id === 'w1')
  world.details.t_1 = started
  world.tasks.t_1.status = 'running'
  fail = true
  await changed('w1')
  assert.equal(worker(), false)
  fail = false
  await changed('w1')
  assert.ok(worker(), 'the worker is found')
  env.requests.length = 0
  await changed('other')
  assert.ok(!env.paths().some(p => p.startsWith('/api/plugins/')), 'once read, nothing is owed')
  await close()
})

test('a card owed to a background session does not make each event read the focused one', async () => {
  const world = spawned()
  world.tasks.t_1.status = 'todo'
  world.details.t_1 = { ...world.details.t_1, runs: [], events: [] }
  const other = history('stored2')
  other.say('hello')
  world.sessions.stored2 = other.rows
  const env = await bootSession({ sessions: world.sessions, respond: world.respond, visible: false, repos: { '/repo': [] } })
  const close = await env.composers('s1')
  await React.act(async () => env.state.focusedStoredSessionId.set('stored2'))
  await settle()
  env.requests.length = 0
  for (let i = 0; i < 20; i++) await env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: ['chat'] }] } })
  assert.ok(env.requests.length <= 1, `${env.requests.length} requests for 20 events`)
  await close()
})

test('a deleted card is asked for once per unknown session, before and after the turn ends', async () => {
  const world = spawned()
  world.tasks.t_1.status = 'todo'
  world.details.t_1 = { ...world.details.t_1, runs: [], events: [] }
  let deleted = false
  const env = await bootSession({
    sessions: world.sessions, visible: false, repos: { '/repo': [] },
    respond: url => {
      if (deleted && url.pathname === '/api/plugins/kanban/tasks/t_1') throw new Error('404: task t_1 not found')
      return world.respond(url)
    }
  })
  const close = await env.composers('s1')
  const twenty = async () => {
    env.requests.length = 0
    for (let i = 0; i < 20; i++) await env.emit('sessions.changed', { payload: { changes: [{ profile: 'coder', session_ids: ['chat'] }] } })
    return env.requests.length
  }
  deleted = true
  assert.equal(await twenty(), 1, 'the transcript and the card, once')
  delete world.tasks.t_1
  await env.emit('message.complete', { session_id: 's1', payload: {} })
  const after = await twenty()
  assert.ok(after <= 1, `${after} requests after the turn ended`)
  await close()
})

test('source: no timers, no polling, no write routes, no composer submit, no HTML injection', () => {
  assert.doesNotMatch(SOURCE, /setTimeout|setInterval|requestAnimationFrame|refetchInterval/)
  assert.doesNotMatch(SOURCE, /review\/(stage|unstage|revert|commit|push|create-pr)|git\/worktree|branch\/switch|method:/)
  assert.doesNotMatch(SOURCE, /\.submit\(|composer\.setDraft|innerHTML|insertAdjacentHTML|host\.request/)
})

const groups = () => $$('.hd-toggle').map(rowText)

test('temporary files are listed apart, collapsed and uncounted; a project scratch folder is not one', async () => {
  const h = history()
  const temporary = ['/home/u/.hermes/profiles/coder/cache/scratch/probe.py', '/home/u/.hermes/cache/x.py',
    '/home/u/.hermes/kanban/boards/dev/workspaces/t_1/notes.md', '/tmp/a.txt']
  const real = ['/repo/scratch/idea.html', '/repo/cache/keep.py', '/home/u/.hermes/hermes-agent/agent/cache/real.py', '/repo/tmp/real.py']
  for (const path of [...temporary, ...real]) h.write(path, 'x\n', REAL.created)
  const env = await bootSession({ h, disk: { '/tmp/a.txt': 'still openable\n' }, state: { cwd: atom('/repo') }, settings: { temporary: true } })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 3')
  await click($('.hd-changes'))
  assert.deepEqual(entries().map(e => e[1]).sort(), ['idea.html', 'keep.py', 'real.py'])
  assert.deepEqual(groups(), ['▸ Other changes'])
  await click($('.hd-toggle'))
  assert.equal(entries().length, 8)
  assert.deepEqual(groups(), ['▾ Other changes'])
  await click($$('.hd-entry').find(e => e.dataset.path === '/tmp/a.txt'))
  await env.mount()
  assert.match($('.hd').textContent, /3 files\./)
  assert.match(diffText(), /still openable/)
  assert.ok(fileRow('/tmp/a.txt'), 'the group of the file picked is open in the pane')
  await click($('.hd-group'))
  assert.equal(fileRow('/tmp/a.txt'), undefined)
  assert.equal($('.hd-group').getAttribute('aria-expanded'), 'false')
  await close()
  await env.unmount()
})

test('a session working in a temporary folder keeps that folder counted', async () => {
  const h = history()
  h.write('/tmp/work/a.py', 'x\n', REAL.created)
  h.write('/tmp/other.py', 'x\n', REAL.created)
  const env = await bootSession({ h, visible: false, state: { cwd: atom('/tmp/work') } })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  await close()
})

test('git-only rows older than the session or in Hermes stores are not counted; recorded edits and real changes are', async () => {
  const h = history()
  h.patch('/home/u/.hermes/skills/x/SKILL.md', REAL.patch.replaceAll('/w/a.py', '/home/u/.hermes/skills/x/SKILL.md'))
  h.tool('terminal', { command: 'make', workdir: '/home/u/.hermes/skills' }, 'ok')
  h.tool('terminal', { command: 'make', workdir: '/repo' }, 'ok')
  const start = 1700000001 * 1000
  const env = await bootSession({
    h, visible: false, state: anywhere(),
    repos: {
      '/repo': [row('old.py', 1, 1), row('fresh.py', 1, 1), row('appended.py', 1, 0), row('moved.py', 0, 0, '?')],
      '/home/u/.hermes/skills': [row('x/SKILL.md', 1, 1), row('y/SKILL.md', 3, 0), row('z/SKILL.md', 1, 1, '?')]
    },
    // Every file looks old but one: age counts only where a tracked file removes lines.
    respond: url => url.pathname === '/api/fs/stat' ? { size: 1, mtimeMs: url.searchParams.get('path').endsWith('fresh.py') ? start + 5000 : start - 5000 } : undefined
  })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 4')
  await click($('.hd-changes'))
  assert.deepEqual(entries().map(e => e[1]).sort(), ['SKILL.md', 'appended.py', 'fresh.py', 'moved.py'])
  assert.deepEqual(groups(), ['▸ Other changes'])
  await click($('.hd-toggle'))
  const why = path => $$('.hd-entry').find(e => e.dataset.path === path).title.split('\n').at(-1)
  assert.equal(why('/repo/old.py'), 'Not counted: last changed before this session')
  assert.equal(why('/home/u/.hermes/skills/y/SKILL.md'), 'Not counted: Hermes skill or memory store, no recorded edit here')
  await close()
})

test('subagent and worker files are listed with no author, and profiles are never asked for', async () => {
  const world = spawned()
  const env = await bootSession({ sessions: world.sessions, respond: world.respond, state: anywhere() })
  await env.mount()
  assert.match($('.hd').textContent, /5 files\./)
  assert.doesNotMatch($('.hd').textContent, /agent|Helper|unattributed/)
  assert.equal(env.paths().filter(p => p === '/api/profiles').length, 0)
  await env.unmount()
})

const newChat = () => ({ activeSessionId: atom(null), focusedSessionId: atom(null), focusedStoredSessionId: atom(null) })

test('a new chat shows Files 0 and Viewer; the list says no files yet and nothing is requested', async () => {
  const env = await boot({ tab: 'session', state: newChat() })
  const close = await env.composers(null)
  assert.deepEqual($$('[data-composer] button').map(b => b.textContent), ['Files 0', 'Viewer'])
  await click($('.hd-changes'))
  assert.match(gaps(), /No files edited or created\./)
  await escape()
  assert.equal($('.hd-files-list'), null)
  assert.equal(env.requests.length, 0)
  await close()
})

test('Viewer opens, closes, fronts a hidden pane and reopens after X; the command only opens', async () => {
  const env = await boot({ tab: 'session', state: newChat(), visible: false })
  const close = await env.composers(null)
  const show = on => React.act(async () => env.$visible.set(on)) // as the app's paneVisibility atom
  const pressed = () => $('.hd-show').getAttribute('aria-pressed')
  assert.deepEqual([env.opens, pressed()], [0, 'false'])
  await click($('.hd-show'))
  await show(true)
  assert.deepEqual([env.opens, env.pane.id, pressed()], [1, 'plugin-workspace:hermes-session-files', 'true'])
  await click($('.hd-show'))
  await show(false)
  assert.deepEqual([env.pane, env.closers.size, pressed(), env.disabled], [null, 0, 'false', undefined])
  await click($('.hd-show'))
  await show(true)
  assert.equal(env.opens, 2)
  await show(false) // another tab in front
  assert.equal(pressed(), 'false')
  await click($('.hd-show'))
  assert.deepEqual([env.opens, env.revealed, Boolean(env.pane)], [2, 'plugin-workspace:hermes-session-files', true])
  await show(true)
  env.show()
  env.show()
  assert.deepEqual([env.opens, Boolean(env.pane)], [2, true], 'the command never closes')
  await env.mount()
  await env.pressX()
  await show(false)
  assert.equal(env.pane, null)
  await click($('.hd-show'))
  assert.deepEqual([env.opens, Boolean(env.pane), env.disabled], [3, true, undefined])
  await close()
})

test('the tab asks for no minimize chevron and keeps its own closer', async () => {
  const env = await boot()
  env.show()
  assert.equal(env.pane.uncloseable, true)
  assert.ok(env.closers.has(env.pane.id), 'without a closer an uncloseable tab has no X')
})

test('Files and Viewer look like buttons: theme border and fill, gap, hover, pressed, active and focus, 12px', async () => {
  const env = await boot({ tab: 'session', state: newChat() })
  const close = await env.composers(null)
  const css = $('.hd-composer > style').textContent
  assert.ok($('.hd-composer-row > .hd-changes') && $('.hd-composer-row > .hd-show'))
  assert.equal($('.hd-changes').getAttribute('style'), null, 'an inline style would beat hover and focus')
  assert.equal($('.hd-show').getAttribute('style'), null)
  assert.match(css, /button\{[^}]*font-size:\.75rem;line-height:1rem;[^}]*background:var\(--ui-[^}]*border:1px solid var\(--ui-stroke[^}]*padding:/)
  assert.match(css, /\.hd-composer-row\{display:flex;gap:\.5rem;/)
  assert.match(css, /^\[data-portal-composer\] \.hd-composer\{margin:\.5rem 0\}$/m)
  assert.match(css, /^\[data-portal-composer\] \.hd-composer-row\{padding-left:\.5rem\}$/m)
  for (const state of [':hover', '\\[aria-pressed=true\\]', '\\[aria-expanded=true\\]', ':active']) {
    assert.match(css, new RegExp(`button${state}[^{]*\\{[^}]*background:`), state)
  }
  assert.match(css, /button:focus-visible\{[^}]*outline:2px solid var\(/)
  assert.doesNotMatch(css.replace(/var\([^)]*\)/g, ''), /#[0-9a-f]{3}|rgba?\(|hsla?\(/i, 'no colour outside a theme variable fallback')
  await close()
})

test('Files 0 stands while the first read runs, and the open list fills when it answers', async () => {
  const { reply, respond } = held()
  const env = await boot({ visible: false, respond, files: [], state: anywhere() })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 0')
  await click($('.hd-changes'))
  assert.match(gaps(), /No files edited or created\./)
  const h = history()
  h.write('/w/n', 'x', REAL.created)
  await reply(0, h.rows)
  assert.equal(badge(), 'Files 1')
  assert.deepEqual(entries().map(e => e[1]), ['n'])
  await close()
})

test('wrap off: sideways scrolling moves only the line text, not numbers or signs', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(labelled('Split view'))
  const selector = /\n([^\n{]+)\{[^}]*translateX\(var\(--hd-x\)\)/.exec($('.hd style').textContent)[1]
  const moved = $$(`.hd-diff ${selector}`)
  assert.ok(moved.length)
  assert.ok(moved.every(n => n.parentElement.matches('span.hd-code')), 'the split half is .hd-code too and must stay put')
  await env.unmount()
})

test('a tracked file found newer than the session is not asked its age again', async () => {
  const h = history()
  h.write('/repo/f', 'x', REAL.created)
  const start = h.rows[0].timestamp * 1000
  const env = await bootSession({ state: anywhere(),
    h, repos: { '/repo': [row('newer.py', 1, 1), row('older.py', 1, 1)] }, visible: false,
    respond: url => url.pathname === '/api/fs/stat' ? { size: 1, mtimeMs: url.searchParams.get('path').endsWith('newer.py') ? start + 5000 : start - 5000 } : undefined
  })
  const close = await env.composers('s1')
  const stats = () => env.requests.filter(r => r.path.startsWith('/api/fs/stat')).map(r => new URL(r.path, 'http://x').searchParams.get('path'))
  assert.deepEqual(stats(), ['/repo/newer.py', '/repo/older.py'])
  env.requests.length = 0
  h.tool('terminal', { command: 'ls' }, { output: '' })
  await env.emit('message.complete', { session_id: 's1' })
  assert.deepEqual(stats(), ['/repo/f'], 'neither is asked again; the recorded file git does not report is looked for')
  assert.equal(badge(), 'Files 2')
  await close()
})

test('600 old files are asked their age again only on changed line counts, opening the list or Refresh', async () => {
  const h = history()
  h.write('/repo/f', 'x', REAL.created)
  const start = h.rows[0].timestamp * 1000
  let mtime = start - 5000
  const files = Array.from({ length: 600 }, (_, i) => row(`old${i}.py`, 1, 1))
  const env = await bootSession({ state: anywhere(),
    h, repos: { '/repo': files }, visible: false,
    respond: url => url.pathname === '/api/fs/stat' ? { size: 1, mtimeMs: mtime } : undefined
  })
  const close = await env.composers('s1')
  // Ages only: the recorded file git does not report is looked for too, and not counted here.
  const asked = () => env.requests.splice(0).filter(r => r.path.startsWith('/api/fs/stat') && !r.path.includes('%2Frepo%2Ff')).length
  const turn = async () => {
    h.tool('terminal', { command: 'ls' }, { output: '' })
    await env.emit('message.complete', { session_id: 's1' })
  }
  assert.equal(asked(), 500)
  h.tool('terminal', { command: 'ls' }, { output: '' })
  await env.emit('message.complete', { session_id: 's1' })
  assert.equal(env.requests.length, 3, 'a writing turn: the transcript, git and the one recorded file, no ages')
  assert.equal(asked(), 0)

  const [first] = files.splice(0, 1) // reverted, then changed again with the same counts
  await turn()
  asked()
  files.unshift(first)
  await turn()
  assert.equal(asked(), 1, 'it left the list, so it is asked again')

  await click($('.hd-changes'))
  assert.equal(asked(), 500, 'opening the list asks again')

  await env.mount()
  env.$visible.set(true)
  await settle()
  asked()
  await click($('.hd-refresh'))
  assert.equal(asked(), 500, 'Refresh asks again')

  const before = badge()
  mtime = start + 5000
  files[0] = row('old0.py', 2, 1)
  await turn()
  assert.equal(asked(), 1, 'changed counts ask again')
  assert.notEqual(badge(), before, 'and the file is counted')
  await env.unmount()
  await close()
})

test('both lists carry each row\'s level for the guides and set the columns, with no rows of their own for them', async () => {
  const h = history()
  for (const path of ['/w/app/tests/plugin.test.mjs', '/w/app/desktop/plugin.js', '/w/app/README.md']) h.write(path, 'x\n', REAL.created)
  const env = await bootSession({ h, state: { cwd: atom('/w') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  await env.mount()
  env.$visible.set(true)
  await settle()
  const levels = nodes => nodes.map(n => [n.classList.contains('hd-tree'), Number(n.style.getPropertyValue('--hd-depth'))])
  // app, desktop, plugin.js, tests, plugin.test.mjs, README.md: the last is one level out again.
  const expected = [0, 1, 2, 1, 2, 1].map(depth => [true, depth])
  assert.deepEqual(levels($$('.hd-files .hd-row')), expected)
  assert.deepEqual(levels($$('.hd-folder, .hd-entry')), expected)
  for (const css of [$('.hd style').textContent, $('.hd-composer > style').textContent]) {
    assert.match(css, /\.hd-tree\{background-image:repeating-linear-gradient\([^}]*var\(--ui-stroke-secondary[^}]*calc\(var\(--hd-depth,0\) \* 16px\) 100%\}/)
    assert.doesNotMatch(css, /\.hd-file\[aria-current=true\]\{background:/, 'the shorthand would wipe the open file\'s guides')
  }
  assert.ok($$('.hd-entry, button.hd-folder').every(n => n.style.backgroundImage === ''), 'nothing inline hides them')
  const columns = $('.hd-files').style
  assert.equal(columns.getPropertyValue('--hd-counts'), '5ch') // "+1 −0"
  await close()
  await env.unmount()
})

test('a title is shown as the app tooltip while hovered and given back afterwards', async () => {
  const env = await boot()
  await env.mount()
  const node = $('.hd-icon'), label = node.title
  const fire = (on, type) => on[`on${type}`]({ target: node })
  fire($('.hd'), 'pointerover')
  assert.equal(node.hasAttribute('title'), false, 'no browser tooltip beside ours')
  const bubble = $('[data-slot=tooltip-content]')
  assert.equal(bubble.textContent, label)
  assert.match(bubble.className, /tooltip-bubble .*bg-foreground/)
  fire($('.hd'), 'pointerleave')
  assert.equal($('[data-slot=tooltip-content]'), null)
  assert.equal(node.title, label)
  await env.unmount()
})

test('a cut new file has its written lines counted once', () => {
  const op = { tool: 'write_file', diff: '@@ -0,0 +1 @@\n+a', cut: true, created: true, content: 'a\nb\nc\n' }
  const file = { ops: [op] }
  assert.equal(describeFile(file).added, 3)
  op.content = ''
  assert.equal(describeFile(file).added, 3, 'the text is not split again')
})

// ── Line totals ──

const totalIn = node => node?.querySelector('.hd-totals')?.textContent ?? null
const buttonTotals = () => totalIn($('.hd-changes'))
const paneTotals = () => totalIn($('.hd > .hd-note'))
const paneSum = () => $$('.hd-files .hd-counts').reduce((sum, n) => {
  const [, added, removed] = /^\+(\d+) −(\d+)$/.exec(n.textContent)
  return [sum[0] + Number(added), sum[1] + Number(removed)]
}, [0, 0])
const longNew = `  ┊ review diff\n@@ -0,0 +1,100 @@\n${Array.from({ length: 70 }, (_, i) => `+l${i}`).join('\n')}\n… omitted 30 diff line(s) across 1 additional file(s)/section(s)`
const longText = Array.from({ length: 100 }, (_, i) => `l${i}`).join('\n') + '\n'

test('terminal runs are flagged in the pane only, not in the Files list', async () => {
  const h = history()
  h.tool('terminal', { command: 'touch /tmp/x' }, { output: '', exit_code: 0 })
  const env = await bootSession({ h })
  await env.composers('s1')
  await env.mount()
  assert.match($('.hd > .hd-note').textContent, /1 terminal run: file changes outside git not listed/)
  await click($('.hd-changes'))
  assert.doesNotMatch(gaps(), /terminal run/)
})

test('both file counts carry the added and removed lines of the counted files, as the pane lists them', async () => {
  const h = history()
  h.write('/w/new.py', 'one\ntwo\n', REAL.created)
  h.patch('/w/a.py', REAL.patch)
  h.tool('terminal', { command: 'make', workdir: '/repo' }, 'ok') // git is read there, nothing was edited in it
  h.write('/w/long.py', longText, longNew) // Hermes cut the preview: counted from what was written
  h.write('/tmp/probe.py', 'one\ntwo\n', REAL.created) // Temporary: neither counted nor totalled
  const env = await bootSession({ state: anywhere(), h, repos: { '/repo': [row('shell.py', 7, 4), row('untracked.py', 3, 0, '?')] } })
  const close = await env.composers('s1')
  await env.mount()
  assert.equal(badge(), 'Files 5')
  assert.equal(buttonTotals(), '+113 −5')
  assert.equal(paneTotals(), '+113 −5')
  assert.match($('.hd > .hd-note').textContent, /^5 files\. \+113 −5\n?/)
  assert.deepEqual(paneSum(), [113, 5])
  // Each file's own numbers are coloured by the same two classes as the totals.
  for (const cell of $$('.hd-files .hd-counts')) {
    assert.deepEqual([...cell.children].map(n => [n.className, n.textContent[0]]), [['hd-plus', '+'], ['hd-minus', '−']])
  }
  assert.doesNotMatch($('.hd style').textContent, /\.hd-file span/, 'a row rule would reach into the counts')
  for (const root of ['.hd-changes', '.hd > .hd-note']) {
    assert.equal($(`${root} .hd-plus`).textContent, '+113')
    assert.equal($(`${root} .hd-minus`).textContent, '−5')
  }
  for (const css of [$('.hd style').textContent, $('.hd-composer > style').textContent]) {
    assert.match(css, /\.hd-plus\{color:var\(--ui-green[,)]/)
    assert.match(css, /\.hd-minus\{color:var\(--ui-red[,)]/)
  }
  // Another edit of a listed file moves the totals though the list of files is the same.
  h.patch('/w/a.py', REAL.patch)
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'patch' } })
  assert.deepEqual([badge(), buttonTotals(), paneTotals()], ['Files 5', '+114 −6', '+114 −6'])
  await click(labelled('Refresh'))
  await click(byText('Branch'))
  assert.equal(paneTotals(), null, 'the other scopes have no count line')
  await close()
  await env.unmount()
})

test('Files list rows carry the pane\'s status letter and coloured counts, and ask nothing more for them', async () => {
  const h = history()
  h.write('/w/new.py', 'one\ntwo\n', REAL.created)
  h.patch('/w/a.py', REAL.patch)
  h.tool('terminal', { command: 'make', workdir: '/repo' }, 'ok') // git is read there, nothing was edited in it
  h.write('/w/blind.py', 'x\n') // no stored diff: not counted, shown as the pane shows it
  const renamed = { ...row('moved.py', 2, 1), status: 'R' } // a letter only git gives
  const env = await bootSession({ state: anywhere(), h, repos: { '/repo': [renamed, row('gone.py', 0, 3, 'D'), row('big.bin', 0, 0, '?')] } })
  const close = await env.composers('s1')
  assert.equal($('.hd-files-list'), null)
  await click($('.hd-changes'))
  await env.mount()
  env.$visible.set(true)
  await settle()
  const cells = nodes => nodes.map(n => [n.dataset.path, n.querySelector('.hd-mark').textContent, n.querySelector('.hd-counts').innerHTML]).sort()
  const listRows = cells($$('.hd-entry'))
  assert.deepEqual(listRows, cells($$('.hd-files .hd-file')))
  assert.deepEqual(listRows.map(([path, mark]) => [path, mark]), [
    ['/repo/big.bin', 'A'], ['/repo/gone.py', 'D'], ['/repo/moved.py', 'R'], ['/w/a.py', 'M'], ['/w/blind.py', 'M'], ['/w/new.py', 'A']
  ])
  assert.equal(listRows[2][2], '<span class="hd-plus">+2</span> <span class="hd-minus">−1</span>')
  assert.equal(listRows[0][2], '<span class="hd-q">?</span>', 'git gave no count')
  assert.equal(listRows[4][2], '<span class="hd-q">?</span>', 'no diff stored')
  assert.match($$('.hd-entry').find(e => e.dataset.path === '/repo/moved.py').title, /\nrenamed\n/)
  // Tooltips say the status in words, the same in both lists.
  for (const [path, says] of [['/repo/big.bin', 'added'], ['/repo/gone.py', 'deleted'], ['/repo/moved.py', 'renamed'], ['/w/a.py', 'modified'], ['/w/blind.py', 'modified, may be new']]) {
    const [listed_, paned] = ['.hd-entry', '.hd-files .hd-file'].map(sel => $$(sel).find(e => e.dataset.path === path).title.split('\n'))
    assert.equal(listed_[1], says, `list ${path}`)
    assert.equal(paned[1], says, `pane ${path}`)
  }
  for (const name of ['--hd-counts', '--hd-plus', '--hd-minus', '--hd-q']) {
    assert.equal($('.hd-files-list').style.getPropertyValue(name), $('.hd-files').style.getPropertyValue(name), name)
  }
  assert.match($('.hd-composer > style').textContent, /\.hd-counts\{[^}]*white-space:nowrap;[^}]*tabular-nums\}/, 'the list rows would wrap them')
  await close()
  await env.unmount()
})

test('a file that cannot be counted leaves the known sum with "?", and its row says what is unknown', async () => {
  const known = h => h.write('/w/ok.py', 'one\ntwo\n', REAL.created)
  const cut = REAL.cut.replaceAll('long.py', 'part.py')
  const cases = [
    ['a cut edit of an existing file', h => h.write('/w/part.py', 'x\n', cut), /^\+\d+ −\d+\?$/], // the gap before a row's "?" is its column's width
    ['a write with no stored diff', h => h.write('/w/part.py', 'x\n'), /^\?$/],
    ['a patch with only the requested text', h => h.tool('patch', { path: '/w/part.py', old_string: 'a', new_string: 'b' }, { success: true }), /^\+1 −1\?$/],
    ['a new file git did not count', h => h.write('/repo/a', 'x\n', REAL.created), /^\?$/, { '/repo': [row('part.py', 0, 0, '?')] }]
  ]
  for (const [name, write, cell, repos] of cases) {
    const h = history()
    h.say('go')
    known(h)
    write(h)
    const env = await bootSession({ h, repos, state: anywhere() })
    const close = await env.composers('s1')
    await env.mount()
    await click($('.hd-changes'))
    const texts = sel => $$(sel).find(e => e.dataset.path.endsWith('part.py')).querySelector('.hd-counts').textContent
    assert.match(texts('.hd-entry'), cell, name)
    assert.equal(texts('.hd-files .hd-file'), texts('.hd-entry'), name)
    for (const total of [buttonTotals(), paneTotals()]) assert.match(total, /^\+\d+ −\d+ \?$/, name)
    assert.equal(buttonTotals(), paneTotals(), name)
    for (const root of ['.hd-changes', '.hd > .hd-note']) assert.match($(`${root} .hd-totals`).title, /^1 file not counted in full/, name)
    await close()
    await env.unmount()
  }
})

test('a git scope shows "?" for a new file git did not count', async () => {
  const env = await boot({ files: [row('big.bin', 0, 0, '?'), row('a.js', 2, 1)] })
  await env.mount()
  assert.deepEqual($$('.hd-file').map(r => [r.dataset.path, r.querySelector('.hd-counts').textContent]).sort(), [['a.js', '+2 −1'], ['big.bin', '?']])
  await env.unmount()
})

test('no totals with no counted files, or when a read failed', async () => {
  const known = h => h.write('/w/ok.py', 'one\ntwo\n', REAL.created)
  const cases = {
    'no files': { write: () => {} },
    'only temporary files': { write: h => h.write('/tmp/a', 'x\n', REAL.created) },
    'git that cannot be read': {
      write: h => { known(h); h.write('/repo/a', 'x\n', REAL.created) }, repos: { '/repo': [] },
      respond: url => { if (url.pathname === '/api/git/review/list') throw new Error('500: git') }
    },
    'a delegated task that is not found': {
      write: h => { known(h); h.tool('delegate_task', { tasks: [{ goal: 'do it' }] }, { results: [] }) },
      respond: url => url.pathname === '/api/sessions/search' ? { results: [] } : undefined
    }
  }
  for (const [name, { write, repos, respond }] of Object.entries(cases)) {
    const h = history()
    h.say('go')
    write(h)
    const env = await bootSession({ h, repos, respond })
    const close = await env.composers('s1')
    await env.mount()
    assert.ok($('.hd-changes'), name)
    assert.deepEqual([buttonTotals(), paneTotals()], [null, null], name)
    await close()
    await env.unmount()
  }
})

test('no totals until git has answered: the files only it knows would be missing from them', async () => {
  const h = history()
  h.write('/repo/a', 'one\ntwo\n', REAL.created)
  let answer
  const env = await bootSession({ state: anywhere(),
    h, repos: { '/repo': [] },
    respond: url => url.pathname === '/api/git/review/list' ? new Promise(resolve => { answer = resolve }) : undefined
  })
  const close = await env.composers('s1')
  await env.mount()
  assert.deepEqual([badge(), buttonTotals(), paneTotals()], ['Files 1', null, null])
  await React.act(async () => answer({ files: [row('shell.py', 5, 1)] }))
  await settle()
  assert.deepEqual([badge(), buttonTotals(), paneTotals()], ['Files 2', '+7 −1', '+7 −1'])
  await close()
  await env.unmount()
})

test('git reads only the session folder\'s repo and those inside it; edits outside are listed, not counted', async () => {
  const h = history()
  h.write('/dev/plugin/a.js', 'x\n', REAL.created)
  h.write('/home/u/.config/app.toml', 'x\n', REAL.created)
  h.tool('terminal', { command: 'make', workdir: '/other' }, 'ok')
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/dev') },
    repos: { '/dev/plugin': [row('by_shell.js', 1, 0, '?')], '/dev': [], '/other': [row('log.txt', 1, 0, '?')] },
    // The nested repo is the longer match.
    respond: url => url.pathname === '/api/fs/git-root' ? { root: ['/dev/plugin', '/dev', '/other'].find(r => `${url.searchParams.get('path')}/`.startsWith(`${r}/`)) ?? null } : undefined
  })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 2')
  const asked = env.requests.filter(r => r.path.includes('/api/git/') || r.path.includes('git-root')).map(r => new URL(r.path, 'http://x').searchParams.get('path'))
  assert.ok(asked.every(path => path.startsWith('/dev')), 'nothing outside the session folder is asked of git')
  await click($('.hd-changes'))
  assert.deepEqual(groups(), ['▸ Other changes'])
  await close()
})

test('a repo whose folder is gone is named until the refresh button or its return', async () => {
  for (const back of [false, true]) {
    const h = history()
    h.write('/dev/plugin/a.js', 'x\n', REAL.created)
    let gone = false
    const env = await bootSession({
      h, state: { cwd: atom('/dev') }, repos: { '/dev': [] },
      respond: url => {
        const path = url.searchParams.get('path') ?? ''
        if (url.pathname === '/api/fs/git-root') return { root: path.startsWith('/dev/plugin') && !gone ? '/dev/plugin' : '/dev' }
        if (url.pathname === '/api/git/review/list' && path === '/dev/plugin' && gone) return { files: [], base: null }
        return undefined
      }
    })
    await env.mount()
    const turn = async () => { h.tool('terminal', { command: 'ls' }, { output: '' }); await env.emit('message.complete', { session_id: 's1' }) }
    const warned = () => $('.hd').textContent.includes('Folder not found: plugin. Its changes are not shown.')
    assert.equal(warned(), false)
    gone = true
    await turn()
    assert.equal(warned(), true)
    const close = await env.composers('s1')
    assert.match(buttonTotals(), /^\+\d+ −\d+ \?$/, 'the totals stay, marked')
    assert.match($('.hd-changes .hd-totals').title, /folder not found/)
    await close()
    await turn()
    assert.equal(warned(), true, 'it stays over later reads')
    if (back) {
      gone = false
      await turn()
    } else {
      await click(labelled('Refresh'))
      await settle()
    }
    assert.equal(warned(), false)
    await env.unmount()
  }
})

/** git-root answers the first of these repos holding the path: list the deepest first. */
const rootsOf = (...roots) => url => url.pathname === '/api/fs/git-root'
  ? { root: roots.find(r => `${url.searchParams.get('path')}/`.startsWith(`${r}/`)) ?? null } : undefined

test('a repo reached with "~" inside the session folder is read', async () => {
  const h = history()
  h.tool('terminal', { command: 'cd ~/dev/app && make' }, 'ok')
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/home/u/dev') },
    repos: { '/home/u/dev': [], '/home/u/dev/app': [row('out.txt', 1, 0, '?')] },
    respond: rootsOf('/home/u/dev/app', '/home/u/dev')
  })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  await close()
})

test('a later git read asks each repo for its list and nothing about its folder', async () => {
  const h = history()
  h.write('/dev/plugin/a.js', 'x\n', REAL.created)
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/dev') }, repos: { '/dev': [], '/dev/plugin': [] },
    respond: rootsOf('/dev/plugin', '/dev')
  })
  const close = await env.composers('s1')
  env.requests.length = 0
  h.tool('terminal', { command: 'ls' }, { output: '' })
  await env.emit('message.complete', { session_id: 's1' })
  // And looks for the one recorded file git does not report.
  assert.deepEqual(env.paths().filter(p => p !== '/api/sessions/stored1/messages'), ['/api/git/review/list', '/api/git/review/list', '/api/fs/stat'])
  await close()
})

test('a repo first reached during a turn has its old files asked when it ends', async () => {
  const h = history()
  h.write('/dev/plugin/a.js', 'x\n', REAL.created)
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/dev') },
    repos: { '/dev': [], '/dev/plugin': [], '/dev/second': [row('old.py', 1, 1)] },
    respond: url => url.pathname === '/api/fs/stat' ? { size: 1, mtimeMs: 0 } : rootsOf('/dev/plugin', '/dev/second', '/dev')(url)
  })
  const close = await env.composers('s1')
  h.tool('terminal', { command: 'ls', workdir: '/dev/second' }, 'ok')
  await env.emit('message.complete', { session_id: 's1' })
  h.write('/dev/second/new.js', 'x\n', REAL.created)
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
  assert.equal(badge(), 'Files 2', 'old.py is not counted while the turn runs')
  await close()
})

test('a closed pane is not kept in memory', async () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc')
  const env = await bootSession({ h: history(), state: anywhere() })
  const close = await env.composers('s1')
  await env.mount()
  const pane = new WeakRef($('.hd-diff'))
  document.querySelectorAll('style').forEach(s => s.remove()) // jsdom 29 keeps a removed pane's sheet, and so the pane
  await env.unmount()
  document.body.lastElementChild.remove()
  await settle()
  assert.equal($('.hd-diff'), null) // also drops jsdom's cached result for this selector
  await new Promise(done => setTimeout(done)) // a WeakRef holds its target until the task ends
  // jsdom lets go of its live ranges (text drags in earlier tests) over several turns, not one.
  for (let i = 0; i < 5; i++) { await new Promise(done => setTimeout(done)); gc() }
  assert.equal(pane.deref(), undefined)
  await close()
})

test('with a file open, a turn that changed nothing redraws nothing and does not read it again', async () => {
  const h = history()
  h.write('/w/one', 'x\n', REAL.created)
  const disk = { '/w/one': 'x\n' }
  const env = await bootSession({ h, disk, state: anywhere() })
  const close = await env.composers('s1')
  await env.mount()
  await click(fileRow('/w/one'))
  const [row0, line0] = [fileRow('/w/one'), $('.hd-diff .hd-row')]
  env.requests.length = 0
  await env.emit('message.complete', { session_id: 's1' })
  assert.deepEqual(env.paths(), ['/api/sessions/stored1/messages'])
  assert.ok(fileRow('/w/one') === row0 && $('.hd-diff .hd-row') === line0)
  disk['/w/one'] = 'rewritten by a command\n'
  h.tool('terminal', { command: 'sed -i s/x/y/ one' }, { output: '' })
  await env.emit('message.complete', { session_id: 's1' })
  assert.match(diffText(), /rewritten by a command/)
  await close()
  await env.unmount()
})

test('other changes show counts once opened, and opening one does not count it', async () => {
  const h = history()
  h.write('/etc/todo.md', 'x\n', REAL.created)
  h.write('/dev/a.js', 'x\n', REAL.created)
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/dev') }, repos: { '/dev': [row('log.txt', 1, 1)] },
    respond: url => url.pathname === '/api/fs/stat' ? { size: 1, mtimeMs: 0 } : rootsOf('/dev')(url)
  })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 1')
  await click($('.hd-changes'))
  await click($('.hd-toggle'))
  const counts = () => Object.fromEntries($$('.hd-entry').map(e => [e.dataset.path, e.querySelector('.hd-counts').textContent !== '']))
  assert.deepEqual(counts(), { '/dev/a.js': true, '/etc/todo.md': false, '/dev/log.txt': false })
  await click($$('.hd-entry').find(e => e.dataset.path === '/etc/todo.md'))
  await env.mount()
  env.$visible.set(true)
  await settle()
  assert.notEqual(fileRow('/etc/todo.md').querySelector('.hd-counts').textContent, '')
  assert.equal(fileRow('/dev/log.txt').querySelector('.hd-counts').textContent, '')
  await click(fileRow('/dev/log.txt'))
  assert.notEqual(fileRow('/dev/log.txt').querySelector('.hd-counts').textContent, '')
  assert.equal(badge(), 'Files 1', 'opening one does not count it')
  await close()
  await env.unmount()
})

// ── Settings ─────────────────────────────────────────────────────────────────

/** Renders the plugin's settings page and returns its root element. */
async function settingsPage(env) {
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  await React.act(async () => root.render(env.settingsPage.render()))
  await settle()
  return box
}
const choose = (page, label) => click([...page.querySelectorAll('.seg')].find(b => b.textContent === label))
const toggle = (page, label) => click(page.querySelector(`[aria-label="${label}"]`))

/**
 * A repo at /dev holding a project (/dev/plugin, edited) and a repo only run in (/dev/tools), with
 * a recorded edit outside, a temporary one, a subagent and a kanban worker.
 */
function mixed() {
  const root = history()
  root.write('/dev/plugin/a.js', 'x\n', REAL.created)
  root.write('/dev/notes.md', 'x\n', REAL.created)
  root.write('/etc/app.conf', 'x\n', REAL.created)
  root.write('/tmp/probe.py', 'x\n', REAL.created)
  root.tool('terminal', { command: 'make', workdir: '/dev/tools' }, 'ok')
  root.tool('delegate_task', { goal: 'Tidy' }, { status: 'dispatched', delegation_id: 'd' })
  root.tool('kanban_create', { title: 'build' }, { ok: true, task_id: 't_1' })
  const sub = history('sub1')
  sub.write('/dev/plugin/sub.js', 'x\n', REAL.created)
  const worker = history('w1')
  worker.write('/dev/plugin/worker.js', 'x\n', REAL.created)
  const task = { id: 't_1', session_id: 'stored1', status: 'done', assignee: 'coder', current_run_id: 1, completed_at: 1 }
  const respond = url => {
    if (url.pathname === '/api/sessions/search') return { results: [{ session_id: 'sub1', lineage_root: 'sub1', parent_session_id: 'stored1' }] }
    if (url.pathname === '/api/plugins/kanban/boards') return { boards: [{ slug: 'dev', counts: { done: 1 } }] }
    if (url.pathname === '/api/plugins/kanban/board') return { columns: [{ name: 'done', tasks: [task] }] }
    if (url.pathname === '/api/plugins/kanban/tasks/t_1') return { task, events: [], links: { children: [] }, runs: [{ id: 1, profile: 'coder', ended_at: 2, metadata: { worker_session_id: 'w1' } }] }
    if (url.pathname === '/api/fs/git-root') return { root: ['/dev/plugin', '/dev/tools', '/dev'].find(r => `${url.searchParams.get('path')}/`.startsWith(`${r}/`)) ?? null }
    if (url.pathname === '/api/fs/stat') return { size: 1, mtimeMs: 0 } // every tracked file is old
    return undefined
  }
  return {
    root,
    opts: {
      sessions: { stored1: root.rows, sub1: sub.rows, w1: worker.rows }, respond, visible: false, state: { cwd: atom('/dev') },
      repos: {
        '/dev': [row('plain.txt', 1, 0, '?')], '/dev/plugin': [row('shell.js', 1, 0, '?'), row('old.js', 1, 1)],
        '/dev/tools': [row('log.txt', 1, 1), row('new/', 0, 0, '?')]
      }
    }
  }
}

const ALL = ['/dev/notes.md', '/dev/plain.txt', '/dev/plugin/a.js', '/dev/plugin/old.js', '/dev/plugin/shell.js',
  '/dev/plugin/sub.js', '/dev/plugin/worker.js', '/dev/tools/log.txt', '/dev/tools/new/', '/etc/app.conf']

/** The open Files list: counted paths, then those under Other changes. */
async function lists() {
  if ($('.hd-changes').getAttribute('aria-expanded') !== 'true') await click($('.hd-changes'))
  if ($('.hd-toggle[aria-expanded=false]')) await click($('.hd-toggle'))
  const counted = [], other = []
  let into = counted
  for (const node of $$('.hd-files-list .hd-toggle, .hd-files-list .hd-entry')) {
    if (node.classList.contains('hd-toggle')) into = other
    else into.push(node.dataset.path)
  }
  return [counted.sort(), other.sort()]
}

test('the settings page has three rows with a line each, saves what is chosen and is skipped when the app lacks it', async () => {
  const env = await boot({ settings: { from: 'repo', other: false } }) // saved by an older build
  assert.deepEqual([env.settingsPage.id, env.settingsPage.title], ['settings', 'hermes-session-files'])
  const page = await settingsPage(env)
  assert.deepEqual([...page.querySelectorAll('.row b')].map(n => n.textContent),
    ['Count changes from', 'Include subagents and kanban workers', 'Include temporary files'])
  assert.deepEqual([...page.querySelectorAll('.seg')].map(b => b.textContent), ['Session folder', 'Anywhere'])
  assert.ok([...page.querySelectorAll('.row p')].every(n => n.textContent && !n.textContent.includes('\n')))
  const on = () => [...page.querySelectorAll('[role=switch]')].map(b => b.getAttribute('aria-checked'))
  const from = () => page.querySelector('.seg[aria-pressed=true]').textContent
  assert.deepEqual([from(), on()], ['Session folder', ['true', 'false']])
  await choose(page, 'Anywhere')
  await toggle(page, 'Include temporary files')
  assert.deepEqual([from(), on()], ['Anywhere', ['true', 'true']])
  assert.deepEqual(env.store.settings, { from: 'anywhere', other: false, spawned: true, temporary: true })
  assert.equal(env.requests.length, 0, 'with nothing shown a change asks nothing')

  const { ListRow } = sdk
  try {
    delete sdk.ListRow
    assert.equal((await boot()).settingsPage, undefined)
  } finally { sdk.ListRow = ListRow }
  env.contributions.length = 0
  delete env.ctx.registerSettingsPage
  plugin.register(env.ctx)
  assert.ok(env.contributions.length, 'an app without settings pages still gets the plugin')
})

test('Count changes from: session folder or anywhere, applied at once, git only inside the folder', async () => {
  const { opts } = mixed()
  const env = await bootSession(opts)
  const close = await env.composers('s1')
  const page = await settingsPage(env)
  const folder = ALL.filter(path => !['/dev/plugin/old.js', '/dev/tools/log.txt', '/etc/app.conf'].includes(path))
  assert.equal(badge(), 'Files 7')
  assert.deepEqual(await lists(), [folder, ['/dev/plugin/old.js', '/dev/tools/log.txt', '/etc/app.conf']], 'old files stay apart')

  env.requests.length = 0
  await choose(page, 'Anywhere')
  assert.deepEqual(await lists(), [[...folder, '/etc/app.conf'].sort(), ['/dev/plugin/old.js', '/dev/tools/log.txt']])
  assert.equal(badge(), 'Files 8')
  const git = env.requests.filter(r => /\/api\/git\/|git-root/.test(r.path)).map(r => new URL(r.path, 'http://x').searchParams.get('path'))
  assert.ok(git.every(path => path === '/dev' || path.startsWith('/dev/')), 'no git outside the session folder')

  await choose(page, 'Session folder')
  assert.equal(badge(), 'Files 7')
  await close()
})

test('a saved "Show Other changes" off and "Project repo" are ignored: the group stays, collapsed', async () => {
  const { opts } = mixed()
  const env = await bootSession({ ...opts, settings: { from: 'repo', other: false } })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 7')
  await click($('.hd-changes'))
  assert.equal($('.hd-toggle').getAttribute('aria-expanded'), 'false')
  assert.deepEqual([...new Set(listReads(env))].sort(), ['/dev', '/dev/plugin', '/dev/tools'])
  await close()
})

test('Include subagents and kanban workers off makes no requests for them, events included', async () => {
  const { opts } = mixed()
  const env = await bootSession({ ...opts, settings: { spawned: false } })
  const close = await env.composers('s1')
  const theirs = () => env.requests.filter(r => /sub1|w1|\/search|kanban/.test(r.path))
  const quiet = async () => {
    await env.emit('subagent.start', { session_id: 's1', payload: { child_session_id: 'sub1', goal: 'Tidy' } })
    await env.emit('subagent.complete', { session_id: 's1', payload: { child_session_id: 'sub1' } })
    await env.emit('sessions.changed', { payload: { full_refresh: true } })
    await env.emit('tool.complete', { session_id: 's1', payload: { name: 'delegate_task' } })
    await env.emit('tool.complete', { session_id: 's1', payload: { name: 'kanban_create' } })
  }
  assert.equal(badge(), 'Files 5')
  env.requests.length = 0
  await quiet()
  assert.equal(env.requests.length, 0)
  await env.emit('message.complete', { session_id: 's1' })
  await click($('.hd-changes'))
  assert.deepEqual(theirs(), [])

  const page = await settingsPage(env)
  await toggle(page, 'Include subagents and kanban workers')
  assert.equal(badge(), 'Files 7')
  assert.ok(theirs().length)
  await toggle(page, 'Include subagents and kanban workers')
  assert.equal(badge(), 'Files 5')
  env.requests.length = 0
  await quiet()
  assert.equal(env.requests.length, 0)
  await close()
})

test('temporary files are left out unless asked for, and nothing is asked about them', async () => {
  const h = history()
  h.write('/dev/a.js', 'x\n', REAL.created)
  h.write('/tmp/probe.py', 'x\n', REAL.created)
  const scratch = '/dev/.hermes/cache/scratch'
  h.tool('terminal', { command: 'make', workdir: scratch }, 'ok')
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/dev') },
    repos: { '/dev': [row('.hermes/cache/x.py', 1, 1), row('.hermes/cache/gone.py', 0, 1), row('.hermes/cache/new/', 0, 0, '?')] }
  })
  const close = await env.composers('s1')
  const asked = () => env.requests.filter(r => decodeURIComponent(r.path).includes('.hermes/cache'))
  assert.deepEqual(await lists(), [['/dev/a.js'], []])
  assert.equal($('.hd-toggle'), null)
  assert.deepEqual(asked(), [])
  const page = await settingsPage(env)
  await toggle(page, 'Include temporary files')
  assert.deepEqual(await lists(), [['/dev/a.js'], ['/dev/.hermes/cache/gone.py', '/dev/.hermes/cache/new/', '/dev/.hermes/cache/x.py', '/tmp/probe.py']])
  assert.ok(asked().length)
  await close()
})

test('a setting changed with the pane open redraws it and drops an open file it no longer lists', async () => {
  const { opts } = mixed()
  const env = await bootSession({ ...opts, visible: true, disk: { '/tmp/probe.py': 'n\n' }, settings: { temporary: true } })
  await env.mount()
  await click($('.hd-group'))
  await click(fileRow('/tmp/probe.py'))
  assert.notEqual($('.hd-diff').textContent, '')
  const page = await settingsPage(env)
  await toggle(page, 'Include temporary files')
  assert.equal(fileRow('/tmp/probe.py'), undefined)
  assert.equal($('.hd-diff').textContent, '')
  assert.match($('.hd').textContent, /7 files\./)
  await env.unmount()
})

const listReads = env => env.requests.filter(r => r.path.includes('/review/list')).map(r => new URL(r.path, 'http://x').searchParams.get('path'))

test('turning subagents or temporary files off forgets the repos read only for them', async () => {
  const h = history()
  h.tool('delegate_task', { goal: 'Tidy' }, { status: 'dispatched', delegation_id: 'd' })
  const scratch = '/dev/.hermes/cache/probe'
  h.tool('terminal', { command: 'make', workdir: scratch }, 'ok')
  const sub = history('sub1')
  sub.write('/dev/sub/s.js', 'x\n', REAL.created)
  const env = await bootSession({
    sessions: { stored1: h.rows, sub1: sub.rows }, visible: false, state: { cwd: atom('/dev') }, settings: { from: 'folder', temporary: true },
    repos: { '/dev': [], '/dev/sub': [row('built.js', 1, 0, '?')], [scratch]: [] },
    respond: url => url.pathname === '/api/sessions/search' ? { results: [{ session_id: 'sub1', lineage_root: 'sub1', parent_session_id: 'stored1' }] } : rootsOf(scratch, '/dev/sub', '/dev')(url)
  })
  const close = await env.composers('s1')
  assert.equal(badge(), 'Files 2')
  assert.ok(listReads(env).includes(scratch))
  const page = await settingsPage(env)
  await toggle(page, 'Include subagents and kanban workers')
  env.requests.length = 0
  await toggle(page, 'Include temporary files')
  assert.equal(badge(), 'Files 0')
  assert.deepEqual(listReads(env), ['/dev'])
  await close()
})

// ── Deleted outside git ──

/** A session at /w, outside git, with `disk` as the set of files that exist. */
async function onDisk(h, disk, { respond, ...rest } = {}) {
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/w') }, ...rest,
    respond: url => {
      const own = respond?.(url)
      if (own !== undefined) return own
      if (url.pathname !== '/api/fs/stat') return undefined
      if (!disk.has(url.searchParams.get('path'))) throw new Error('404: File not found')
      return { size: 1, mtimeMs: Date.now() }
    }
  })
  env.stats = () => env.requests.filter(r => r.path.startsWith('/api/fs/stat')).map(r => new URL(r.path, 'http://x').searchParams.get('path')).sort()
  env.turn = async (command = 'rm x') => {
    h.tool('terminal', { command }, { output: '' })
    env.requests.length = 0
    await env.emit('message.complete', { session_id: 's1' })
  }
  return env
}
const marks = () => entries().map(([mark, name]) => `${mark} ${name}`).sort()
const remove = (h, path) => h.tool('patch', { path }, { success: true, diff: `# Deleted: ${path}`, files_modified: [path] })

test('a gone file is left out, counts and all, if this session made it, and D if it was there before', async () => {
  const h = history()
  h.write('/w/made.py', 'one\ntwo\n', REAL.created)
  h.write('/w/kept.py', 'one\ntwo\n', REAL.created)
  h.patch('/w/old.py', REAL.patch.replaceAll('/w/a.py', '/w/old.py'))
  h.write('/w/unknown.py', 'x\n') // no diff stored: nothing says this session made it
  const disk = new Set(['/w/made.py', '/w/kept.py', '/w/old.py', '/w/unknown.py'])
  const env = await onDisk(h, disk)
  const close = await env.composers('s1')
  assert.deepEqual(env.stats(), [], 'the count alone, before the list is opened or a turn ends, asks nothing')
  await click($('.hd-changes'))
  assert.deepEqual(marks(), ['A kept.py', 'A made.py', 'M old.py', 'M unknown.py'])

  for (const path of ['/w/made.py', '/w/old.py', '/w/unknown.py']) disk.delete(path)
  await env.turn()
  assert.deepEqual(env.stats(), ['/w/kept.py', '/w/made.py', '/w/old.py', '/w/unknown.py'], 'once each')
  assert.deepEqual(marks(), ['A kept.py', 'D old.py', 'D unknown.py'])
  assert.equal(badge(), 'Files 3')

  disk.add('/w/unknown.py')
  await env.turn()
  assert.deepEqual(marks(), ['A kept.py', 'D old.py', 'M unknown.py'])

  disk.add('/w/made.py')
  await env.turn('git checkout made.py')
  assert.deepEqual(marks(), ['A kept.py', 'A made.py', 'D old.py', 'M unknown.py'], 'back on disk, back in the list')
  await close()
})

test('the line totals leave a hidden file out, and opening the list or Refresh brings one back', async () => {
  const h = history()
  h.write('/w/made.py', 'one\ntwo\n', REAL.created)
  h.write('/w/kept.py', 'one\ntwo\n', REAL.created)
  const disk = new Set(['/w/kept.py'])
  const env = await onDisk(h, disk, { visible: true })
  const close = await env.composers('s1')
  await env.mount()
  assert.equal(fileRow('/w/made.py'), undefined, 'the pane looks when it first shows the session')
  assert.deepEqual([badge(), buttonTotals(), paneTotals()], ['Files 1', '+2 −0', '+2 −0'])
  disk.add('/w/made.py')
  await click(labelled('Refresh'))
  assert.deepEqual([badge(), buttonTotals(), paneTotals()], ['Files 2', '+4 −0', '+4 −0'])
  disk.delete('/w/made.py')
  await click($('.hd-changes'))
  assert.deepEqual([badge(), paneTotals()], ['Files 1', '+2 −0'])
  await close()
  await env.unmount()
})

test('nothing is looked for on a quiet turn or a tool event, and a failed look changes nothing', async () => {
  const h = history()
  h.write('/w/made.py', 'x\n', REAL.created)
  let broken = false
  const disk = new Set()
  const env = await onDisk(h, disk, { respond: url => { if (broken && url.pathname === '/api/fs/stat') throw new Error('500: disk') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.equal(badge(), 'Files 0')
  env.requests.length = 0
  h.say('just talking')
  await env.emit('message.complete', { session_id: 's1' })
  assert.equal(env.requests.length, 1)
  h.tool('terminal', { command: 'ls' }, { output: '' })
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
  assert.deepEqual(env.stats(), [])
  broken = true
  disk.add('/w/made.py')
  await env.turn()
  assert.equal(env.stats().length, 1)
  assert.equal(badge(), 'Files 0', 'still as last seen')
  await close()
})

test('a file written again after it was found gone shows before the turn ends', async () => {
  const h = history()
  h.write('/w/made.py', 'x\n', REAL.created)
  h.patch('/w/old.py', REAL.patch.replaceAll('/w/a.py', '/w/old.py'))
  const env = await onDisk(h, new Set())
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual(marks(), ['D old.py'])
  h.write('/w/made.py', 'y\n', REAL.created)
  h.write('/w/old.py', 'y\n')
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file' } })
  assert.deepEqual(marks(), ['A made.py', 'M old.py'])
  await close()
})

test('a recorded delete hides a file this session made, until it is back; others stay D unasked', async () => {
  const h = history()
  h.write('/w/made.py', 'x\n', REAL.created)
  remove(h, '/w/made.py')
  remove(h, '/w/old.py')
  const disk = new Set()
  const env = await onDisk(h, disk)
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual(env.stats(), ['/w/made.py'])
  assert.deepEqual(marks(), ['D old.py'])
  disk.add('/w/made.py')
  await env.turn('touch made.py')
  assert.deepEqual(marks(), ['A made.py', 'D old.py'])
  await close()
})

test('only recorded files git does not report are looked for: not temporary, relative or remote ones', async () => {
  const h = history()
  for (const path of ['/w/repo/reported.py', '/w/repo/ignored.log', '/tmp/probe.py']) h.write(path, 'x\n', REAL.created)
  h.write('/laptop/f', 'x\n', REAL.created, { device: 'mac' })
  const env = await onDisk(h, new Set(), { repos: { '/w/repo': [row('reported.py', 1, 0, '?'), row('by_shell.py', 1, 0, '?')] } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual(env.stats(), ['/w/repo/ignored.log'])
  assert.deepEqual(marks(), ['A by_shell.py', 'A f', 'A reported.py'])
  await close()

  const relative = history()
  relative.write('notes.md', 'x\n', REAL.created)
  const bare = await onDisk(relative, new Set(), { state: { cwd: atom('') } })
  const end = await bare.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual([bare.stats(), badge()], [[], 'Files 1'])
  await end()
})

test('nothing is concluded in a repo git could not be read in', async () => {
  const h = history()
  h.write('/w/repo/a.py', 'x\n', REAL.created)
  h.write('/w/loose.py', 'x\n', REAL.created)
  const env = await onDisk(h, new Set(), {
    repos: { '/w/repo': [] },
    respond: url => { if (url.pathname === '/api/git/review/list') throw new Error('500: git') }
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual(env.stats(), ['/w/loose.py'])
  assert.deepEqual(marks(), ['A a.py'])
  await close()
})

test('300 gone files are asked six at a time, once each', async () => {
  const h = history()
  for (let i = 0; i < 300; i++) h.write(`/w/f${i}`, 'x\n', REAL.created)
  let flying = 0, most = 0
  const env = await onDisk(h, new Set(), {
    respond: url => url.pathname !== '/api/fs/stat' ? undefined : (most = Math.max(most, ++flying), new Promise((_, reject) => setImmediate(() => { flying--; reject(new Error('404: File not found')) })))
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  for (let i = 0; i < 5; i++) await settle()
  assert.deepEqual([env.stats().length, new Set(env.stats()).size, most, badge()], [300, 300, 6, 'Files 0'])
  await close()
})

test('requests per read, by setting', async t => {
  const count = {}
  for (const [name, settings] of [['default'], ['anywhere', { from: 'anywhere' }],
    ['no subagents or workers', { spawned: false }], ['temporary files', { temporary: true }]]) {
    const { root, opts } = mixed()
    const env = await bootSession({ ...opts, settings })
    const close = await env.composers('s1')
    const since = async act => { env.requests.length = 0; await act(); return env.requests.length }
    const first = env.requests.length
    const quiet = await since(() => env.emit('message.complete', { session_id: 's1' }))
    root.write('/dev/plugin/b.js', 'x\n', REAL.created)
    const wrote = await since(() => env.emit('message.complete', { session_id: 's1' }))
    const opened = await since(() => click($('.hd-changes')))
    count[name] = [first, quiet, wrote, opened]
    await close()
  }
  t.diagnostic(`first read, quiet turn, writing turn, list opened: ${JSON.stringify(count)}`)
  for (const [name, numbers] of Object.entries(count)) {
    if (!['anywhere', 'temporary files'].includes(name)) {
      numbers.forEach((n, i) => assert.ok(n <= count.default[i], name))
    }
  }
})

test('only the host saying the file is not found makes it gone', async () => {
  const errors = {
    sandbox: '404: {"detail":"File not found on the gateway host: the path may live inside the agent sandbox"}',
    'route.py': '404: {"detail":"No such API endpoint: /api/fs/stat"}',
    '404.py': '500: Could not stat /w/404.py: File not found',
    'gone.py': '404: {"detail":"File not found"}'
  }
  const h = history()
  for (const name of Object.keys(errors)) h.write(`/w/${name}`, 'x\n', REAL.created)
  const env = await onDisk(h, new Set(), {
    respond: url => { if (url.pathname === '/api/fs/stat') throw new Error(errors[url.searchParams.get('path').slice(3)]) }
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.deepEqual(marks(), ['A 404.py', 'A route.py', 'A sandbox'])
  await close()
})

test('what git found is counted before the disk has answered', async () => {
  const h = history()
  h.write('/w/loose.py', 'x\n', REAL.created)
  const rows = []
  let hold = false
  const env = await onDisk(h, new Set(['/w/loose.py']), {
    repos: { '/w': rows }, respond: url => hold && url.pathname === '/api/fs/stat' ? new Promise(() => {}) : undefined
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.equal(badge(), 'Files 1')
  rows.push(row('by_shell.py', 1, 0, '?'))
  hold = true
  await env.turn('touch by_shell.py')
  assert.equal(badge(), 'Files 2')
  await close()
})

test('a hidden file restored through the shell is counted again, and old files stay out', async () => {
  const h = history()
  h.write('/w/a/real.py', 'x\n', REAL.created)
  h.write('/w/b/probe.py', 'x\n', REAL.created)
  remove(h, '/w/b/probe.py')
  const inB = [row('old.py', 1, 1, 'M')] // changed before the session
  const env = await onDisk(h, new Set(['/w/a/real.py']), {
    repos: { '/w/a': [row('real.py', 1, 0, '?')], '/w/b': inB },
    respond: url => url.pathname === '/api/fs/stat' && url.searchParams.get('path') === '/w/b/old.py' ? { size: 1, mtimeMs: 0 } : undefined
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.equal(badge(), 'Files 1')
  inB.push(row('probe.py', 1, 0, '?'))
  await env.turn('git stash pop')
  assert.equal(badge(), 'Files 2')
  assert.ok(!marks().some(m => m.includes('old.py')))
  await close()
})

test('subagents turned off while a git read runs: the repo read only for them is forgotten too', async () => {
  const h = history()
  h.write('/dev/main.js', 'x\n', REAL.created)
  h.tool('delegate_task', { goal: 'Tidy' }, { status: 'dispatched', delegation_id: 'd' })
  const sub = history('sub1')
  sub.write('/dev/sub/s.js', 'x\n', REAL.created)
  const env = await bootSession({
    sessions: { stored1: h.rows, sub1: sub.rows }, visible: false, state: { cwd: atom('/dev') }, settings: { spawned: false },
    repos: { '/dev': [row('main.js', 1, 0, '?')], '/dev/sub': [row('built.js', 1, 0, '?')] },
    respond: url => url.pathname === '/api/sessions/search' ? { results: [{ session_id: 'sub1', lineage_root: 'sub1', parent_session_id: 'stored1' }] } : rootsOf('/dev/sub', '/dev')(url)
  })
  const close = await env.composers('s1'), page = await settingsPage(env)
  const inner = window.hermesDesktop.api
  let open
  const gate = new Promise(resolve => { open = resolve })
  window.hermesDesktop.api = async request => { if (request.path.includes('/review/list')) await gate; return inner(request) }
  await toggle(page, 'Include subagents and kanban workers')
  await toggle(page, 'Include subagents and kanban workers')
  open()
  await settle()
  assert.equal(badge(), 'Files 1')
  await close()
})

test('subagents turned off while a subagent is being read: its repo is not kept', async () => {
  const h = history(), sub = history('sub1')
  h.write('/dev/main.js', 'x\n', REAL.created)
  h.tool('delegate_task', { goal: 'Tidy' }, { status: 'dispatched', delegation_id: 'd' })
  sub.write('/dev/sub/s.js', 'x\n', REAL.created)
  const env = await bootSession({
    sessions: { stored1: h.rows, sub1: sub.rows }, visible: false, state: { cwd: atom('/dev') }, settings: { spawned: false },
    repos: { '/dev': [row('main.js', 1, 0, '?')], '/dev/sub': [row('built.js', 1, 0, '?')] },
    respond: url => url.pathname === '/api/sessions/search' ? { results: [{ session_id: 'sub1', lineage_root: 'sub1', parent_session_id: 'stored1' }] } : rootsOf('/dev/sub', '/dev')(url)
  })
  const close = await env.composers('s1'), page = await settingsPage(env)
  const inner = window.hermesDesktop.api
  let open
  const gate = new Promise(resolve => { open = resolve })
  window.hermesDesktop.api = async request => { if (request.path.includes('/sub1/messages')) await gate; return inner(request) }
  await toggle(page, 'Include subagents and kanban workers')
  await toggle(page, 'Include subagents and kanban workers')
  open()
  await settle()
  assert.equal(badge(), 'Files 1')
  await close()
})

test('subagents turned off: a session no longer kept itself, but held by its parent, forgets its repos too', async () => {
  const parent = history(), h = history('sub1'), deep = history('g1')
  parent.write('/dev/p.js', 'x\n', REAL.created)
  parent.tool('delegate_task', { goal: 'Tidy' }, { status: 'dispatched', delegation_id: 'd' })
  h.write('/dev/main.js', 'x\n', REAL.created)
  h.tool('delegate_task', { goal: 'Deep' }, { status: 'dispatched', delegation_id: 'e' })
  deep.write('/dev/sub/s.js', 'x\n', REAL.created)
  const found = (id, from) => ({ session_id: id, lineage_root: id, parent_session_id: from })
  const others = ['o1', 'o2'].map(id => { const other = history(id); other.write('/dev/o.js', 'x\n', REAL.created); return other.rows })
  const env = await bootSession({
    sessions: { stored1: parent.rows, sub1: h.rows, g1: deep.rows, o1: others[0], o2: others[1] },
    visible: false, state: { cwd: atom('/dev'), focusedStoredSessionId: atom('sub1') },
    repos: { '/dev': [row('main.js', 1, 0, '?')], '/dev/sub': [row('built.js', 1, 0, '?')] },
    respond: url => url.pathname === '/api/sessions/search' ? { results: [found('sub1', 'stored1'), found('g1', 'sub1')] } : rootsOf('/dev/sub', '/dev')(url)
  })
  const close = await env.composers('s1'), page = await settingsPage(env)
  const go = async id => { await React.act(async () => env.state.focusedStoredSessionId.set(id)); await settle() }
  for (const id of ['stored1', 'o1', 'o2']) await go(id)
  await toggle(page, 'Include subagents and kanban workers')
  await go('sub1')
  assert.equal(badge(), 'Files 1')
  await close()
})

test('a hidden file that is back is found though its repo can no longer be read', async () => {
  const h = history(), disk = new Set()
  h.write('/w/repo/back.py', 'x\n', REAL.created)
  let broken = false
  const env = await onDisk(h, disk, {
    repos: { '/w/repo': [] },
    respond: url => { if (broken && url.pathname === '/api/git/review/list') throw new Error('500: git') }
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.equal(badge(), 'Files 0')
  broken = true
  disk.add('/w/repo/back.py')
  await env.turn('git stash pop')
  assert.equal(badge(), 'Files 1')
  await close()
})

test('a read still queued for the previous session does not publish over the new one', async () => {
  const a = history(), b = history('stored2')
  a.write('/dev/a1.js', 'x\n', REAL.created)
  a.write('/dev/a2.js', 'x\n', REAL.created)
  b.write('/dev/b.js', 'x\n', REAL.created)
  let open
  const gate = new Promise(resolve => { open = resolve })
  const env = await bootSession({ sessions: { stored1: a.rows, stored2: b.rows }, visible: false, state: { cwd: atom('/dev') } })
  const inner = window.hermesDesktop.api
  window.hermesDesktop.api = async request => { if (request.path.includes('/stored1/messages')) await gate; return inner(request) }
  const close = await env.composers('s2') // the composer of the session switched to
  await env.emit('message.complete', { session_id: 's1' }) // queues a second read behind the held one
  await React.act(async () => {
    env.state.focusedSessionId.set('s2')
    env.state.activeSessionId.set('s2')
    env.state.focusedStoredSessionId.set('stored2')
  })
  await settle()
  assert.equal(badge(), 'Files 1')
  open()
  await settle()
  assert.equal(badge(), 'Files 1')
  await close()
})

// ── Viewed marks and saved comments ──────────────────────────────────────────

/** A restart: a new plugin instance over the storage the last one left, through JSON as the app keeps it. */
async function restart(env, options) {
  const store = JSON.parse(JSON.stringify(env.store))
  const next = await boot(options)
  Object.assign(next.store, store) // saved marks and comments are read on first need, after this
  return next
}
const see = path => fileRow(path)?.querySelector('.hd-see')
const isSeen = path => see(path).getAttribute('aria-pressed') === 'true'
const saved = env => env.store.sessions ?? []

test('a file is marked viewed and unread with one control, stays listed, survives a restart, and asks nothing', async () => {
  const env = await boot()
  await env.mount()
  const asked = env.requests.length
  await click(see('a.js'))
  assert.equal(env.requests.length, asked, 'marking asks nothing and opens nothing')
  assert.equal(isSeen('a.js'), true)
  assert.equal(see('a.js').getAttribute('aria-label'), 'Mark unread')
  assert.ok(fileRow('a.js').classList.contains('hd-seen'))
  assert.equal(isSeen('b.js'), false)
  await env.unmount()
  const again = await restart(env)
  await again.mount()
  assert.equal(isSeen('a.js'), true)
  await click(see('a.js'))
  assert.equal(isSeen('a.js'), false)
  assert.equal(fileRow('a.js').classList.contains('hd-seen'), false)
  assert.deepEqual(saved(again), [], 'an unmarked session keeps nothing')
  await again.unmount()
})

test('a mark clears when git counts or the opened diff change, and only then', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(see('a.js'))
  await click(see('b.js'))
  await click(labelled('Refresh'))
  assert.deepEqual([isSeen('a.js'), isSeen('b.js')], [true, true])
  // The same counts, other text: told by the open diff.
  env.diffs['a.js'] = '@@ -1 +1 @@\n-x\n+y\n'
  env.files = [env.files[0], { path: 'b.js', status: 'M', added: 2, removed: 0 }]
  await click(labelled('Refresh'))
  assert.deepEqual([isSeen('a.js'), isSeen('b.js')], [false, false])
  await env.unmount()
})

test('Session: a recorded edit or a terminal change clears the mark, in both lists, without extra requests', async () => {
  const h = history()
  h.write('/repo/a.js', 'x\n', REAL.created)
  h.write('/repo/b.js', 'x\n', REAL.created)
  const repos = { '/repo': [row('a.js', 2, 0, '?'), row('b.js', 2, 0, '?')] }
  const env = await bootSession({ h, repos, state: { cwd: atom('/repo') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  const control = path => $$('.hd-line').find(line => line.querySelector('.hd-entry').dataset.path === path).querySelector('.hd-see')
  const pressed = () => $$('.hd-line').map(line => line.querySelector('.hd-see').getAttribute('aria-pressed'))
  const asked = env.requests.length
  await click(control('/repo/a.js'))
  await click(control('/repo/b.js'))
  assert.equal(env.requests.length, asked)
  assert.deepEqual(pressed(), ['true', 'true'])
  await env.emit('message.complete', { session_id: 's1' })
  assert.deepEqual(pressed(), ['true', 'true'], 'a quiet turn clears nothing')
  h.patch('/repo/a.js', '--- a//repo/a.js\n+++ b//repo/a.js\n@@ -1 +1 @@\n-b\n+c\n')
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'patch' } })
  assert.deepEqual(pressed(), ['false', 'true'])
  h.tool('terminal', { command: 'echo y >> /repo/b.js' }, { output: '', exit_code: 0 })
  repos['/repo'] = [row('a.js', 2, 0, '?'), row('b.js', 3, 0, '?')]
  await env.emit('message.complete', { session_id: 's1' })
  assert.deepEqual(pressed(), ['false', 'false'])
  await close()
})

test('a file deleted outside git loses its mark', async () => {
  const h = history()
  h.write('/w/kept.py', 'x\n')
  const disk = new Set(['/w/kept.py'])
  const env = await onDisk(h, disk)
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  await click($('.hd-see'))
  await click($('.hd-changes'))
  await click($('.hd-changes'))
  assert.equal($('.hd-see').getAttribute('aria-pressed'), 'true')
  disk.delete('/w/kept.py')
  await click($('.hd-changes'))
  await click($('.hd-changes'))
  assert.equal($('.hd-see').getAttribute('aria-pressed'), 'false')
  await close()
})

test('unsent comments survive a restart, leave storage when added or deleted, and are kept when the line changes', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await comment('first', () => gutter(1))
  await comment('second', () => gutter(2))
  assert.equal(saved(env)[0].notes.length, 2)
  await env.unmount()
  const again = await restart(env, { diffs: { 'a.js': '@@ -10 +10 @@\n-other\n+line\n' } })
  await again.mount()
  await click(fileRow('a.js'))
  assert.equal($$('.hd-item').length, 2)
  assert.equal($$('.hd-marked').length, 0, 'nothing moves onto another line')
  assert.match($('.hd-item').textContent, /^\[not in this diff\] a\.js, line 10: first/)
  assert.equal($('.hd-item span').title, ' keep')
  await click($('[aria-label="Delete comment"]'))
  assert.deepEqual(saved(again)[0].notes.map(n => n.note), ['second'])
  await click(byText('Add 1 comment'))
  assert.match(again.inserted[0][1], /old line 11 .*\n```diff\n--- old dashes\n```\nsecond/)
  assert.deepEqual(saved(again), [])
  await again.unmount()
})

test('a half-typed comment is saved on leaving the box, not per keystroke, and comes back after a restart', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(gutter(1))
  $('textarea').value = 'half typed'
  $('textarea').dispatchEvent(new window.Event('input', { bubbles: true }))
  assert.deepEqual(saved(env), [])
  $('textarea').dispatchEvent(new window.Event('change', { bubbles: true }))
  assert.equal(saved(env)[0].drafts[0].note, 'half typed')
  await env.unmount()
  const again = await restart(env)
  await again.mount()
  assert.equal($('textarea').value, 'half typed')
  assert.equal($('.hd-editor').hidden, false)
  await click(byText('Cancel'))
  assert.deepEqual(saved(again), [])
  await again.unmount()
})

test('what is saved is per session and bounded, marks going before unsent comments', async () => {
  const env = await boot()
  const record = (i, notes = []) => ({ h: 'vm|default', ids: [`old${i}`], marks: { x: {} }, notes })
  env.store.sessions = [record(0, [{ note: 'keep me', view: 'session', marks: [], quote: [] }]), ...Array.from({ length: 29 }, (_, i) => record(i + 1))]
  await env.mount()
  await click(see('a.js'))
  const ids = saved(env).map(r => r.ids[0])
  assert.equal(ids.length, 30)
  assert.deepEqual([ids[0], ids[1], ids.at(-1)], ['old0', 'old2', 'stored1'])
  env.state.focusedStoredSessionId.set('stored2')
  await settle()
  await click(labelled('Refresh'))
  assert.equal(isSeen('a.js'), false, 'another session has its own marks')
  await env.unmount()
})

const seeAllBox = () => $('.hd-see-all')
const pressedState = node => node.getAttribute('aria-pressed')

test('the column box marks all listed files, then all unread, shows mixed, with one write and no request', async () => {
  const env = await boot()
  await env.mount()
  let writes = 0
  const set = env.ctx.storage.set
  env.ctx.storage.set = (key, value) => { if (key === 'sessions') writes++; set(key, value) }
  const asked = env.requests.length
  const state = () => [pressedState(seeAllBox()), seeAllBox().getAttribute('aria-label')]
  assert.deepEqual(state(), ['false', 'Mark all viewed'])
  await click(see('a.js'))
  assert.deepEqual(state(), ['mixed', 'Mark all viewed'])
  writes = 0
  await click(seeAllBox())
  assert.equal(writes, 1)
  assert.deepEqual([isSeen('a.js'), isSeen('b.js')], [true, true])
  assert.deepEqual(state(), ['true', 'Mark all unread'])
  await click(seeAllBox())
  assert.equal(writes, 2)
  assert.deepEqual([isSeen('a.js'), isSeen('b.js')], [false, false])
  assert.deepEqual(state(), ['false', 'Mark all viewed'])
  assert.deepEqual(saved(env), [])
  assert.equal(env.requests.length, asked, 'nothing asked, nothing opened')
  await env.unmount()
})

test('the column box keeps to the mark limit and can still unmark a longer list', async () => {
  const files = Array.from({ length: 503 }, (_, i) => ({ path: `f${String(i).padStart(3, '0')}.js`, status: 'M', added: 1, removed: 0 }))
  const env = await boot({ files })
  await env.mount()
  await click(seeAllBox())
  assert.equal(Object.keys(saved(env)[0].marks).length, 500)
  assert.deepEqual([pressedState(seeAllBox()), seeAllBox().getAttribute('aria-label')], ['mixed', 'Mark all unread'])
  await click(seeAllBox())
  assert.deepEqual(saved(env), [])
  await env.unmount()
})

test('the Files list has the same column box, over folded files too', async () => {
  const h = history()
  h.write('/repo/a.js', 'x\n', REAL.created)
  h.write('/repo/dir/b.js', 'x\n', REAL.created)
  const env = await bootSession({ h, repos: { '/repo': [row('a.js', 2, 0, '?'), row('dir/b.js', 2, 0, '?')] }, state: { cwd: atom('/repo') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  const asked = env.requests.length
  await click($$('.hd-folder').at(-1))
  assert.equal($$('.hd-line').length, 1)
  await click(seeAllBox())
  assert.equal(pressedState(seeAllBox()), 'true')
  assert.equal(Object.keys(saved(env)[0].marks).length, 2)
  await click(seeAllBox())
  assert.equal(pressedState(seeAllBox()), 'false')
  assert.deepEqual(saved(env), [])
  assert.equal(env.requests.length, asked)
  assert.ok($('.hd-files-list'), 'the list stays open')
  await close()
})

test('the mark on a deleted file survives a restart with the list closed', async () => {
  const h = history()
  h.write('/repo/a.js', 'x\n', REAL.created)
  const repos = { '/repo': [row('a.js', 2, 0, '?'), row('old.js', 0, 3)] }
  const respond = url => {
    if (url.pathname === '/api/fs/stat' && url.searchParams.get('path') === '/repo/old.js') throw new Error('404: File not found')
  }
  const options = { h, repos, respond, state: { cwd: atom('/repo') } }
  const env = await bootSession(options)
  let close = await env.composers('s1')
  await click($('.hd-changes'))
  const control = () => $$('.hd-line').find(line => line.querySelector('.hd-entry').dataset.path === '/repo/old.js').querySelector('.hd-see')
  await click(control())
  await close()
  const store = JSON.parse(JSON.stringify(env.store))
  assert.equal(store.sessions[0].marks['/repo/old.js'].x, 1)
  const again = await bootSession({ ...options, state: { cwd: atom('/repo') } })
  Object.assign(again.store, store)
  close = await again.composers('s1') // the list stays closed: deletions are not looked for
  await again.emit('message.complete', { session_id: 's1' })
  assert.ok(again.store.sessions[0].marks['/repo/old.js'])
  await click($('.hd-changes'))
  assert.equal(control().getAttribute('aria-pressed'), 'true')
  await close()
})

test('committing a file of a new folder, uncounted until then, keeps its mark', async () => {
  const h = history()
  h.tool('terminal', { command: 'mkdir n && echo x > n/a.js' }, { output: '', exit_code: 0 })
  const repos = { '/repo': [row('n/a.js', 0, 0, '?')] }
  const env = await bootSession({ h, repos, state: { cwd: atom('/repo') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  await click($('.hd-see'))
  h.tool('terminal', { command: 'git commit -am n' }, { output: '', exit_code: 0 })
  repos['/repo'] = [row('n/a.js', 2, 0, 'M')]
  await env.emit('message.complete', { session_id: 's1' })
  assert.equal($('.hd-see').getAttribute('aria-pressed'), 'true')
  await close()
})

test('committing a new file marked while open keeps its mark: its text and git’s diff are not compared', async () => {
  const h = history()
  h.tool('terminal', { command: 'echo x > a.js' }, { output: '', exit_code: 0 })
  const repos = { '/repo': [row('a.js', 1, 0, '?')] }
  const session = await bootSession({ h, repos, disk: { '/repo/a.js': 'x\n' }, state: { cwd: atom('/repo') },
    respond: url => url.pathname === '/api/git/review/diff' ? { diff: '@@ -0,0 +1 @@\n+x\n' } : undefined })
  await session.mount()
  await click(fileRow('/repo/a.js'))
  await click(see('/repo/a.js'))
  h.tool('terminal', { command: 'git commit -am a' }, { output: '', exit_code: 0 })
  repos['/repo'] = [row('a.js', 1, 0, 'A')]
  await session.emit('message.complete', { session_id: 's1' })
  assert.equal(isSeen('/repo/a.js'), true)
  await session.unmount()
})

test('viewing Last commit adds nothing of it to a mark made in Uncommitted', async () => {
  const env = await boot()
  await env.mount()
  await click(see('a.js'))
  await click(byText('Last commit'))
  await click(fileRow('a.js'))
  assert.equal(isSeen('a.js'), true)
  assert.deepEqual(Object.keys(saved(env)[0].marks['/repo/a.js']).filter(key => key === 'c' || key === 'hc'), [])
  env.files = [{ path: 'a.js', status: 'M', added: 9, removed: 9 }]
  await click(labelled('Refresh'))
  assert.equal(isSeen('a.js'), true)
  await env.unmount()
})

test('adding or cancelling a comment leaves the half-typed one of another view', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(gutter(1))
  $('textarea').value = 'uncommitted thought'
  $('textarea').dispatchEvent(new window.Event('change', { bubbles: true }))
  await env.unmount()
  const h = history()
  h.write('/repo/s.js', 'one\n', REAL.created)
  const again = await bootSession({ h, disk: { '/repo/s.js': 'one\n' }, state: { cwd: atom('/repo') } })
  Object.assign(again.store, JSON.parse(JSON.stringify(env.store)), { prefs: { tab: 'session' } })
  await again.mount()
  await click(fileRow('/repo/s.js'))
  await comment('session note', () => gutter(0))
  await click(gutter(0))
  $('textarea').value = 'second session thought'
  $('textarea').dispatchEvent(new window.Event('change', { bubbles: true }))
  assert.deepEqual(saved(again)[0].drafts.map(d => d.note), ['uncommitted thought', 'second session thought'])
  await click(byText('Cancel'))
  assert.deepEqual(saved(again)[0].drafts.map(d => d.note), ['uncommitted thought'])
  await again.unmount()
})

const leaveBox = text => {
  $('textarea').value = text
  $('textarea').dispatchEvent(new window.Event('change', { bubbles: true }))
}

test('half-typed text stays with its view, and an older half of it does not come back', async () => {
  const h = history()
  h.write('/repo/s.js', 'one\n', REAL.created)
  const repos = { '/repo': [row('a.js', 3, 2)] }
  const env = await bootSession({ h, repos, disk: { '/repo/s.js': 'one\n' }, state: { cwd: atom('/repo') } })
  await env.mount()
  await click(fileRow('/repo/s.js'))
  await click(gutter(0))
  leaveBox('half')
  await click(byText('Uncommitted'))
  assert.equal($('textarea').value, '')
  await click(fileRow('a.js'))
  await click(gutter(1))
  assert.equal($('textarea').value, '')
  leaveBox('uncommitted thought')
  await click(byText('Session'))
  assert.equal($('textarea').value, 'half')
  await click(byText('Uncommitted'))
  assert.equal($('textarea').value, 'uncommitted thought')
  await click(byText('Session'))
  await click(fileRow('/repo/s.js'))
  await click(gutter(0))
  leaveBox('half and the rest')
  await click(byText('Comment'))
  assert.equal($('textarea').value, '')
  assert.deepEqual(saved(env)[0].drafts.map(d => d.note), ['uncommitted thought'])
  await env.unmount()
})

test('a deleted file marked before it was looked for keeps its mark when the list opens', async () => {
  const h = history()
  h.write('/repo/a.js', 'x\n', REAL.created)
  const repos = { '/repo': [row('a.js', 2, 0, '?'), row('old.js', 0, 10)] }
  const env = await bootSession({ h, repos, state: { cwd: atom('/repo') }, tab: 'uncommitted', respond: url => {
    if (url.pathname === '/api/fs/stat' && url.searchParams.get('path') === '/repo/old.js') throw new Error('404: File not found')
  } })
  const close = await env.composers('s1')
  await env.mount()
  await click(see('old.js'))
  await env.unmount()
  await click($('.hd-changes'))
  const control = () => $$('.hd-line').find(line => line.querySelector('.hd-entry').dataset.path === '/repo/old.js').querySelector('.hd-see')
  assert.equal(control().getAttribute('aria-pressed'), 'true')
  assert.equal(env.store.sessions[0].marks['/repo/old.js'].x, 1)
  await close()
})

// ── Identities, loads in flight and release ──

/** A promise and the function that resolves it. */
const gate = () => { let open; const wait = new Promise(resolve => { open = resolve }); return { wait, open } }
const setAll = async pairs => { await React.act(async () => { for (const [a, value] of pairs) a.set(value) }); await settle() }
const hideWindow = () => Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
const showWindow = async () => { delete document.visibilityState; document.dispatchEvent(new window.Event('visibilitychange')); await settle() }

test('comments of the review still on screen do not go into the next session', async () => {
  let held = null
  const env = await boot({ respond: url => (held && url.pathname === '/api/fs/git-root' ? held.wait : undefined) })
  await env.mount()
  await click(fileRow('a.js'))
  await comment('for the first', () => gutter(1))
  held = gate()
  await setAll([[env.state.focusedStoredSessionId, 'stored2']])
  await click(byText('Add 1 comment'))
  assert.deepEqual(env.inserted, [])
  assert.match($('.hd').textContent, /another session\. Comments kept/)
  assert.equal(saved(env)[0].notes.length, 1)
  held.open({ root: '/repo' })
  await settle()
  await env.unmount()
})

test('a chat with no ID yet takes no comments or marks and saves nothing, until it has one', async () => {
  const env = await boot({ state: { focusedStoredSessionId: atom(null) } })
  await env.mount()
  await click(fileRow('a.js'))
  assert.equal($$('.hd-see').length, 0)
  assert.equal(seeAllBox().closest('.hd-all').hidden, true)
  assert.equal($('.hd-hint').hidden, false)
  assert.match($('.hd-hint').textContent, /off until this chat has an ID/)
  await click(gutter(1))
  assert.equal($('.hd-editor').hidden, true)
  assert.equal($$('.hd-sel').length, 0)
  assert.equal(env.store.sessions, undefined)
  await setAll([[env.state.focusedStoredSessionId, 'stored1']])
  assert.equal($('.hd-hint').textContent, 'Click a line, or drag over line numbers, to comment')
  await comment('now', () => gutter(1))
  await click(see('a.js'))
  assert.deepEqual(saved(env).map(r => r.ids), [['stored1']])
  await env.unmount()
})

test('with no session folder no git is looked for; recorded edits still show', async () => {
  const h = history()
  h.write('/w/made.py', 'x\n', REAL.created)
  h.tool('terminal', { command: 'cd /other/project && make' }, 'ok')
  const env = await bootSession({ h, state: { cwd: atom('') }, repos: { '/other/project': [row('theirs.js', 1, 0)] } })
  const close = await env.composers('s1')
  await env.mount()
  assert.deepEqual(env.paths().filter(p => p === '/api/fs/git-root' || p.startsWith('/api/git/')), [])
  assert.match($('.hd > .hd-note').textContent, /Git information is unavailable/)
  assert.equal(badge(), 'Files 1')
  await close()
  await env.unmount()
})

test('a half-typed comment does not follow to another profile', async () => {
  const env = await boot()
  await env.mount()
  await click(fileRow('a.js'))
  await click(gutter(1))
  $('textarea').value = 'default only'
  await setAll([[env.state.profile, 'work']])
  await click(labelled('Refresh'))
  assert.equal($('.hd-editor').hidden, true)
  assert.equal($('textarea').value, '')
  await setAll([[env.state.profile, 'default']])
  await click(labelled('Refresh'))
  assert.equal($('textarea').value, 'default only')
  await env.unmount()
})

test('a comment quotes only what the line shows', async () => {
  const long = `${'x'.repeat(2000)}UNSEEN`
  const env = await boot({ diffs: { 'a.js': `@@ -0,0 +1 @@\n+${long}\n` } })
  await env.mount()
  await click(fileRow('a.js'))
  await comment('long', () => gutter(1))
  assert.equal($$('.hd-marked').length, 1)
  assert.doesNotMatch($('.hd-item').textContent, /not in this diff/)
  assert.doesNotMatch(JSON.stringify(env.store), /UNSEEN/)
  await click(byText('Add 1 comment'))
  assert.match(env.inserted[0][1], /\n\+x{2000}…\n/)
  assert.doesNotMatch(env.inserted[0][1], /UNSEEN/)
  await env.unmount()
})

test('a patch of two files that end alike is split between them', () => {
  const h = history()
  const section = name => `--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-b\n+c\n`
  h.tool('patch', { mode: 'patch', patch: '' }, { success: true, diff: section('src/a.js') + section('a.js'), files_modified: ['/repo/src/a.js', '/repo/a.js'] })
  const ledger = loaded.newLedger()
  loaded.applyRows(ledger, h.rows, '/repo')
  assert.deepEqual([...ledger.files.values()].map(f => [f.path, f.ops.length]), [['/repo/src/a.js', 1], ['/repo/a.js', 1]])
})

test('a confirmed deletion clears the viewed mark, an unclear answer does not', async () => {
  const h = history()
  h.write('/w/made.py', 'x\n', REAL.created)
  const disk = new Set(['/w/made.py'])
  let unclear = false
  const env = await onDisk(h, disk, { respond: url => { if (unclear && url.pathname === '/api/fs/stat') throw new Error('500: disk busy') } })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  await click($('.hd-line .hd-see'))
  disk.clear()
  unclear = true
  await env.turn()
  assert.ok(env.store.sessions[0].marks['/w/made.py'])
  unclear = false
  await env.turn()
  assert.equal(badge(), 'Files 0')
  assert.deepEqual(env.store.sessions, [])
  disk.add('/w/made.py')
  await click($('.hd-changes'))
  await click($('.hd-changes'))
  assert.equal($('.hd-line .hd-see').getAttribute('aria-pressed'), 'false')
  await close()
})

/** 42 written files, all gone, with the stats held back until `open`. */
async function heldStats() {
  const h = history()
  for (let i = 0; i < 42; i++) h.write(`/w/f${i}`, 'x\n', REAL.created)
  const other = history('stored2')
  const held = gate()
  const env = await onDisk(h, new Set(), {
    sessions: { stored1: h.rows, stored2: other.rows },
    respond: url => (url.pathname === '/api/fs/stat' ? held.wait.then(() => { throw new Error('404: File not found') }) : undefined)
  })
  const close = await env.composers('s1')
  await click($('.hd-changes'))
  assert.equal(env.stats().length, 6)
  const release = async () => { held.open(); for (let i = 0; i < 3; i++) await settle() }
  return { env, close, release }
}

test('no further batch is asked once nothing shows the session', async () => {
  const { env, close, release } = await heldStats()
  await close()
  await release()
  assert.equal(env.stats().length, 6)
})

test('a hidden window starts no further batch, and asks the rest when shown', async () => {
  const { env, close, release } = await heldStats()
  try {
    hideWindow()
    await release()
    assert.equal(env.stats().length, 6)
  } finally { await showWindow() }
  for (let i = 0; i < 3; i++) await settle()
  assert.equal(new Set(env.stats()).size, 42)
  assert.equal(badge(), 'Files 0')
  await close()
})

test('a session switch starts no further batch, and the return asks the rest', async () => {
  const { env, close, release } = await heldStats()
  await setAll([[env.state.focusedStoredSessionId, 'stored2']])
  await release()
  assert.equal(env.stats().length, 6)
  await setAll([[env.state.focusedStoredSessionId, 'stored1']])
  for (let i = 0; i < 3; i++) await settle()
  assert.equal(new Set(env.stats()).size, 42)
  assert.equal(badge(), 'Files 0')
  await close()
})

test('Last commit: a hidden window starts no further batch and reads the commit when shown', async () => {
  const held = gate()
  const files = Array.from({ length: 20 }, (_, i) => row(`n${i}.js`, 1, 0))
  const env = await boot({ tab: 'lastCommit', files, respond: url => (url.searchParams.get('ref')?.includes(':') ? held.wait : undefined) })
  await env.mount()
  const asked = () => refs(env).filter(ref => ref.includes(':')).length
  assert.equal(asked(), 6)
  try {
    hideWindow()
    held.open({ sha: 'aaaa' })
    await settle()
    assert.equal(asked(), 6)
  } finally { await showWindow() }
  assert.equal(asked(), 20)
  assert.equal($$('.hd-file').length, 20)
  await env.unmount()
})

test('a recorded file is not asked its age, and one deletion is asked once', async () => {
  const h = history()
  h.patch('/repo/edited.js', REAL.patch.replaceAll('/w/a.py', '/repo/edited.js'))
  const env = await bootSession({
    h, visible: false, state: { cwd: atom('/repo') }, repos: { '/repo': [row('edited.js', 1, 1), row('gone.js', 0, 3)] },
    respond: url => { if (url.pathname === '/api/fs/stat') throw new Error('404: File not found') }
  })
  const close = await env.composers('s1')
  env.requests.length = 0
  await click($('.hd-changes')) // one refresh
  assert.deepEqual(env.requests.filter(r => r.path.startsWith('/api/fs/stat')).map(r => new URL(r.path, 'http://x').searchParams.get('path')), ['/repo/gone.js'])
  assert.equal($$('.hd-entry').find(e => e.dataset.path === '/repo/gone.js').querySelector('.hd-mark').textContent, 'D')
  await close()
})

test('the session ledger is not kept once the composer and pane are gone', async () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc')
  const h = history()
  h.write('/w/held.py', 'x\n', REAL.created)
  let file = null
  const set = Map.prototype.set
  Map.prototype.set = function (key, value) {
    if (key === '/w/held.py' && value?.ops) file = new WeakRef(value)
    return set.call(this, key, value)
  }
  try {
    const env = await bootSession({ h, state: anywhere() })
    const close = await env.composers('s1')
    await env.mount()
    // jsdom 29 keeps a removed sheet, and so whatever drew it.
    document.querySelectorAll('style').forEach(s => s.remove())
    await env.unmount()
    await close()
    document.body.replaceChildren()
    await settle()
    assert.equal($('.hd-diff'), null)
    assert.ok(file, 'the ledger was seen')
    for (let i = 0; i < 5; i++) { await new Promise(done => setTimeout(done)); gc() }
    assert.equal(file.deref(), undefined)
    assert.ok(env, 'the plugin itself is still there')
  } finally { Map.prototype.set = set }
})

test('"local" and no connection are one machine, for what is saved under either', async () => {
  const note = (id, view, text) => ({ id, view, file: 'a.js', label: 'line 1', scope: 'Uncommitted', quote: ['+x'], marks: [], note: text })
  const env = await boot({ state: { connectionId: atom('local') } })
  env.store.sessions = [
    { h: 'local|default', ids: ['stored1'], marks: { '/repo/a.js': { u: '3:2' } }, notes: [note('1', 'local|/repo', 'said as local')] },
    { h: '|default', ids: ['stored1'], marks: {}, notes: [note('2', '|/repo', 'said as none')] }
  ]
  await env.mount()
  assert.deepEqual($$('.hd-item span').map(s => s.textContent), ['a.js, line 1: said as local', 'a.js, line 1: said as none'])
  assert.equal(isSeen('a.js'), true)
  await env.unmount()
})

test('a comment made in a "local" tile on a remote window is there when the window is local', async () => {
  const env = await boot({ state: { focusedSessionOwner: atom({ connectionId: 'local', profile: 'default' }) } })
  await env.mount()
  await click(fileRow('a.js'))
  await comment('from the tile', () => gutter(1))
  await setAll([[env.state.focusedSessionOwner, null], [env.state.connectionId, 'local']])
  assert.equal($$('.hd-item').length, 1)
  await env.unmount()
})

test('two drafts for one view under "local" and no connection: the older is kept as a comment', async () => {
  const draft = (view, note) => ({ view, file: 'a.js', label: 'line 1', scope: 'Uncommitted', quote: ['+x'], marks: [], note })
  const env = await boot({ state: { connectionId: atom('local') } })
  env.store.sessions = [
    { h: 'local|default', ids: ['stored1'], marks: {}, notes: [], drafts: [draft('local|/repo', 'older')] },
    { h: '|default', ids: ['stored1'], marks: {}, notes: [], drafts: [draft('|/repo', 'newer')] }
  ]
  await env.mount()
  assert.deepEqual($$('.hd-item span').map(s => s.textContent), ['a.js, line 1: older'])
  await click(fileRow('a.js'))
  assert.equal($('textarea').value, 'newer')
  await click(see('a.js')) // something is written: the comment is now in storage, with its id
  assert.deepEqual(env.store.sessions[0].notes.map(n => [n.note, Boolean(n.id)]), [['older', true]])
  await click(labelled('Delete comment'))
  assert.equal($$('.hd-item').length, 0)
  assert.deepEqual(env.store.sessions[0].notes, [])
  await env.unmount()
})

// The window moves to "vm" while the session stays a tile owned by "local".
const toRemoteWindow = env => setAll([[env.state.focusedSessionOwner, { connectionId: 'local', profile: 'default' }], [env.state.connectionId, 'vm']])
const askedOf = (env, path) => [...new Set(env.requests.filter(r => r.path.startsWith(path)).map(r => r.connectionId))]

test('a file is read from the session\'s machine after the window\'s connection changes', async () => {
  const h = history()
  h.write('/w/new.py', 'one\ntwo\n', REAL.created)
  const env = await bootSession({ h, state: { ...anywhere(), connectionId: atom('local') }, disk: { '/w/new.py': 'x\n' } })
  const close = await env.composers('s1')
  await env.mount()
  await click($$('.hd-file')[0])
  env.requests.length = 0
  await toRemoteWindow(env)
  await click(labelled('Refresh'))
  assert.deepEqual(askedOf(env, '/api/fs/read-text'), ['local'])
  await env.unmount()
  await close()
})

test('a subagent is read from the session\'s machine after the window\'s connection changes', async () => {
  const h = history()
  h.tool('delegate_task', { tasks: [{ goal: 'fix the parser now' }] }, { delegation_id: 'd' })
  const c = history('child1')
  c.write('/w/sub.py', 'one\n', REAL.created)
  const env = await bootSession({ h, sessions: { stored1: h.rows, child1: c.rows }, state: { ...anywhere(), connectionId: atom('local') }, disk: { '/w/sub.py': 'x\n' },
    respond: url => (url.pathname === '/api/sessions/search' ? { results: [{ session_id: 'child1', parent_session_id: 'stored1' }] } : undefined) })
  const close = await env.composers('s1')
  await env.mount()
  env.requests.length = 0
  await toRemoteWindow(env)
  c.write('/w/sub2.py', 'two\n', REAL.created)
  await env.emit('sessions.changed', { payload: { changes: [{ profile: 'default', session_ids: ['child1'] }] } })
  assert.deepEqual(askedOf(env, '/api/sessions/child1/'), ['local'])
  await env.unmount()
  await close()
})

test('linking a compacted chat keeps the older half-typed comment as a comment', async () => {
  const h = history()
  h.write('/w/new.py', 'one\n', REAL.created)
  for (const r of h.rows) r.session_id = 'seg1'
  h.write('/w/new2.py', 'one\n', REAL.created)
  h.rows[h.rows.length - 1].session_id = 'stored1'
  const env = await bootSession({ h, state: { ...anywhere(), connectionId: atom('local') }, disk: { '/w/new.py': 'x\n' } })
  const draft = note => ({ view: 'session', file: '/w/new.py', label: 'line 1', scope: 'Session', quote: ['+x'], marks: [], note })
  env.store.sessions = [
    { h: 'local|default', ids: ['seg1'], marks: {}, notes: [], drafts: [draft('older')] },
    { h: '|default', ids: ['stored1'], marks: {}, notes: [], drafts: [draft('newer')] }
  ]
  const close = await env.composers('s1')
  await env.mount()
  assert.deepEqual(saved(env).map(r => [r.notes.map(n => n.note), r.drafts.map(n => n.note)]), [[['older'], ['newer']]])
  assert.ok(saved(env)[0].notes[0].id, 'it can be deleted')
  await env.unmount()
  await close()
})

test('a mark made on a file restored after it was found deleted outlives the next tool event', async () => {
  const h = history()
  h.write('/w/made.py', 'x\n', REAL.created)
  const disk = new Set(), files = [row('made.py', 1, 0, '?')]
  const env = await onDisk(h, disk, { tab: 'uncommitted', visible: true, files, respond: url => (url.pathname === '/api/fs/git-root' ? { root: '/w' }
    : url.pathname === '/api/git/review/list' ? { files: url.searchParams.get('scope') === 'uncommitted' ? files : [], base: 'abc' } : undefined) })
  const close = await env.composers('s1')
  await env.turn()
  await env.mount()
  assert.deepEqual(env.stats(), ['/w/made.py'], 'looked for, and not found')
  disk.add('/w/made.py') // restored by a shell command
  await click(see('made.py'))
  await env.emit('tool.complete', { session_id: 's1', payload: { name: 'write_file', args: {} } })
  assert.equal(isSeen('made.py'), true)
  await env.unmount()
  await close()
})

test('a comment saved with a long line in full still finds that line', async () => {
  const long = 'x'.repeat(2500)
  const note = (id, text) => ({ id, view: 'vm|/repo', file: 'a.js', label: 'line 1', scope: 'Uncommitted', quote: [`+${text}`], marks: [`+:0:1:1:${text}`], note: id })
  const env = await boot({ diffs: { 'a.js': `@@ -0,0 +1 @@\n+${long}\n` } })
  env.store.sessions = [{ h: 'vm|default', ids: ['stored1'], marks: {}, notes: [note('same', long), note('other', `${long}y`)] }]
  await env.mount()
  await click(fileRow('a.js'))
  assert.deepEqual($$('.hd-item span').map(s => s.textContent.startsWith('[not in this diff]')), [false, true])
  assert.equal($$('.hd-diff .hd-marked').length, 1)
  await env.unmount()
})

test('with no session folder, patched files that end alike stay apart', () => {
  const h = history()
  const section = name => `--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-a\n+${name}\n`
  h.tool('patch', { mode: 'patch' }, { success: true, diff: section('src/a.js') + section('a.js'), files_modified: ['/repo/src/a.js', '/repo/a.js'] })
  const ledger = loaded.newLedger()
  loaded.applyRows(ledger, h.rows, '')
  assert.deepEqual([...ledger.files.values()].map(f => [f.path, f.ops.length]), [['/repo/src/a.js', 1], ['/repo/a.js', 1]])
})

test('a Markdown file has a rendered preview; other files and a commit\'s changed files do not', async () => {
  const env = await boot({
    files: [{ path: 'n.md', status: '?', added: 4, removed: 0 }, { path: 'a.js', status: 'M', added: 3, removed: 2 }],
    diffs: { 'n.md': '@@ -0,0 +1,4 @@\n+---\n+a: 1\n+---\n+# Title\n' }
  })
  await env.mount()
  const shown = name => !$$('.hd-mode button').find(b => b.textContent === name).hidden
  await click(fileRow('n.md'))
  assert.equal($$('.hd-diff .hd-add').length, 4)
  await click(byText('Preview'))
  assert.equal($('.hd-preview .md').textContent, '```yaml\na: 1\n```\n# Title')
  assert.equal($('.hd-preview .md').dataset.safe, 'true')
  assert.ok($('.hd').classList.contains('hd-previewing'))
  await click(byText('Full file'))
  assert.equal($('.hd-preview'), null)
  assert.equal($$('.hd-diff .hd-add').length, 0)
  await click(fileRow('a.js'))
  assert.equal(shown('Preview'), false)
  assert.equal(shown('Full file'), true)
  assert.equal($('.hd-preview'), null)
  await env.unmount()
})

test('switching modes asks nothing when what is loaded serves the new mode', async () => {
  const env = await boot({
    files: [{ path: 'n.md', status: '?', added: 1, removed: 0 }, { path: 'c.md', status: 'M', added: 3, removed: 2 }],
    diffs: { 'n.md': '@@ -0,0 +1 @@\n+# New\n' },
    respond: url => (url.pathname === '/api/fs/read-text' ? { text: '---\r\na: 1\r\n---\r\n# T\r\n', byteSize: 20 } : undefined)
  })
  await env.mount()
  const asked = async name => {
    const before = env.requests.length
    await click(byText(name))
    return env.requests.length - before
  }
  await click(fileRow('n.md'))
  for (const name of ['Full file', 'Preview', 'Diff', 'Preview', 'Full file', 'Diff']) assert.equal(await asked(name), 0, `new file: ${name}`)
  assert.equal($$('.hd-diff .hd-add').length, 1)
  await click(fileRow('c.md'))
  assert.equal(await asked('Full file'), 1, 'a changed file is read once')
  assert.equal(await asked('Preview'), 0)
  assert.match($('.hd-preview .md').textContent, /^```yaml\na: 1\r?\n```/, 'CRLF front matter')
  assert.equal(await asked('Full file'), 0)
  assert.equal($$('.hd-diff .hd-add').length, 0)
  assert.equal(await asked('Diff'), 1)
  assert.equal(await asked('Preview'), 1)
  await env.unmount()
})

test('a new Session file that cannot be read shows its recorded diff and note, not a preview', async () => {
  const h = history()
  h.write('/w/gone.md', '# kept\n', REAL.created)
  const env = await bootSession({ state: anywhere(), h, disk: {} })
  await env.mount()
  await click(fileRow('/w/gone.md'))
  for (const name of ['Preview', 'Full file', 'Preview']) {
    const before = env.requests.length
    await click(byText(name))
    assert.equal(env.requests.length, before, name)
    assert.equal($('.hd-preview'), null)
    assert.equal($('.hd').classList.contains('hd-previewing'), false)
    assert.match(diffText(), /Cannot read the file now.*\+one/)
  }
  await env.unmount()
})

test('a mode clicked while another git scope loads is kept and throws nothing', async t => {
  let release = null
  let hold = false
  const env = await boot({
    respond: url => hold && url.pathname === '/api/git/review/list' ? new Promise(resolve => { release = () => resolve({ files: env.files, base: 'abc' }) }) : undefined
  })
  const errors = []
  const report = event => { errors.push(event.message); event.preventDefault() }
  window.addEventListener('error', report)
  t.after(() => window.removeEventListener('error', report))
  await env.mount()
  await click(fileRow('a.js'))
  hold = true
  await click(byText('Branch'))
  await click(byText('Full file'))
  assert.ok(release, 'the list is still held')
  await React.act(async () => release())
  await settle()
  assert.deepEqual(errors, [])
  assert.equal(byText('Full file').getAttribute('aria-pressed'), 'true')
  await env.unmount()
})

test('Refresh in Session says it is loading until the read is drawn, also when nothing changed', async () => {
  const h = history()
  h.write('/w/new.md', 'v1\n', REAL.created)
  let hold = null
  const env = await bootSession({ state: anywhere(), h, disk: { '/w/new.md': 'v1\n' }, respond: url => (hold && url.pathname.endsWith('/messages') ? hold.then(() => serve({ stored1: h.rows })(url)) : undefined) })
  await env.mount()
  await click(fileRow('/w/new.md'))
  const said = () => /Loading…/.test($('.hd').textContent)
  await click($('.hd-refresh'))
  assert.equal(said(), false, 'a finished read replaces it')
  assert.match($('.hd').textContent, /1 file\./)
  assert.match(diffText(), /v1/)
  let release
  hold = new Promise(resolve => { release = resolve })
  await click($('.hd-refresh'))
  assert.equal(said(), true)
  release()
  await settle()
  assert.equal(said(), false)
  await env.unmount()
})

for (const [name, reply] of [['fails', () => () => { throw new Error('gone') }], ['succeeds with nothing to check on disk', () => serve({ stored1: [] })]]) {
  test(`a Refresh that ${name} while the window is hidden is not left on Loading`, async () => {
    let release = null, hold = null
    const env = await bootSession({ state: anywhere(), h: history(), disk: {}, respond: url => {
      if (!url.pathname.endsWith('/messages')) return undefined
      return hold ? hold.then(() => reply()(url)) : serve({ stored1: [] })(url)
    } })
    await env.mount()
    hold = new Promise(resolve => { release = resolve })
    await click($('.hd-refresh'))
    assert.match($('.hd').textContent, /Loading…/)
    hideWindow()
    try {
      release()
      await settle()
      hold = null
    } finally { await showWindow() }
    assert.doesNotMatch($('.hd').textContent, /Loading…/)
    await env.unmount()
  })
}
