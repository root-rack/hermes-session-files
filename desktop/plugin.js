// hermes-session-files: a read-only diff pane with unified/split view and line comments,
// and Files and Viewer buttons above the composer. Files lists what the focused session and its spawned work
// (subagents, kanban workers) edited or created.
//
// Not catalog-safe: the SDK has no git door, so diffs are read over
// window.hermesDesktop.api from the app's own dashboard routes (/api/sessions/{id},
// /api/sessions/{id}/messages, /api/sessions/search, the session list, /api/plugins/kanban/{boards,board,tasks/{id}},
// /api/git/*, /api/fs/git-root, /api/fs/list, /api/fs/stat, /api/fs/read-text). Those routes are
// internal and can change with an app update.
// Only GET is used. No timers, no polling. A diff is fetched only while the pane is visible and a
// file is open. A transcript is read whole once, then only its newest page, while its session is
// one of the last few looked at.
import * as SDK from '@hermes/plugin-sdk'
import * as React from 'react'

const ID = 'hermes-session-files'
// host.openWorkspace names its pane this way.
const PANE = `plugin-workspace:${ID}`
const ROW = 18
const OVERSCAN = 12
const HELD_ROWS = 1000 // most rows drawn to keep a text selection while scrolling away from it
const SHOWN_CHARS = 2000
const NEW_SHOWN_CHARS = 20000 // a new file is read whole, so it gets longer lines
const MAX_NEW_BYTES = 1024 * 1024 // the host stops counting lines of a new file here too
const MAX_CHANGED_LINES = 50000
const SCOPES = [['session', 'Session'], ['uncommitted', 'Uncommitted'], ['branch', 'Branch'], ['lastCommit', 'Last commit']]
const MAX_REPOS = 12
const MAX_AGENTS = 100
const MAX_FOLDERS = 40 // new folders git names without their files, listed per git read
const MAX_LIST_ROWS = 1000 // rows drawn in the composer list
const CARD_DONE = new Set(['done', 'archived'])
const MAX_NEW_CHECKS = 500 // one request per committed file that may be new or gone
const KEEP_SESSIONS = 3 // sessions whose transcripts and cards stay in memory
// Bounds on what is saved (viewed marks and unsent comments), the least recently written going first.
const MAX_SAVED = 30 // sessions
const MAX_SAVED_CHARS = 500000
const MAX_MARKS = 500 // per session
const MAX_NOTE_CHARS = 300000 // unsent comments per session: past this, adding one is refused
const HINT = 'Click a line, or drag over line numbers, to comment'
const MARKDOWN = /\.(md|markdown|mdx)$/i
// YAML front matter would draw as a rule and a heading: show it as the block it is.
const previewText = lines => lines.filter(line => line.t !== '@').map(line => line.s).join('\n')
  .replace(/^---\r?\n([\s\S]*?)\r?\n---(?=\r?\n|$)/, '```yaml\n$1\n```')
const NO_ID = 'Comments and viewed marks are off until this chat has an ID.'
// git's empty tree (SHA-1 and SHA-256 repos): the "before" of a commit that has no parent.
const EMPTY_TREE = {
  40: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  64: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
}
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv'])
// Listed apart, collapsed and not counted. A project's own scratch/ or cache/ folder matches neither.
const TEMPORARY = /^(\/private)?(\/tmp|\/var\/tmp|\/var\/folders|\/dev\/shm)\/|^[A-Za-z]:.*\/AppData\/Local\/Temp\/|\/\.hermes\/((profiles\/[^/]+\/)?(cache|scratch|tmp)|kanban\/(boards\/[^/]+\/)?workspaces)\//
const HERMES_STORE = /\/\.hermes\/(profiles\/[^/]+\/)?(skills|memories)\//
const GROUPS = ['Other']
// The plugin's settings page. They are global, and saved as "settings".
const DEFAULTS = { from: 'folder', spawned: true, temporary: false }
const FROM = [{ id: 'folder', label: 'Session folder' }, { id: 'anywhere', label: 'Anywhere' }]
const FROM_HELP = 'Session folder: everything in it. Anywhere: also recorded edits outside it.'
const TOGGLES = [
  ['spawned', 'Include subagents and kanban workers', 'Also list the files changed by the work this session started.'],
  ['temporary', 'Include temporary files', 'List files in temporary and scratch folders under Other changes.']
]
const SESSION_ATOMS = ['cwd', 'focusedSessionId', 'activeSessionId', 'focusedStoredSessionId', 'focusedSessionOwner', 'connectionId']
// Icon shapes on a 16x16 grid: [tag, attributes].
const FRAME = ['rect', { x: 2, y: 3, width: 12, height: 10, rx: 1.5 }]
const VIEWS = [
  [false, 'Unified view', [FRAME, ['path', { d: 'M4.5 6.5h7M4.5 9.5h7' }]]],
  [true, 'Split view', [FRAME, ['path', { d: 'M8 3v10' }]]]
]
const WRAP_ICON = [['path', { d: 'M2 4h12M2 8h10a2 2 0 0 1 0 4H8M10 10l-2 2 2 2M2 12h3' }]]
const REFRESH_ICON = [['path', { d: 'M3 7a5 5 0 0 1 9-2M13 9a5 5 0 0 1-9 2M12 2v3H9M4 14v-3h3' }]]
const INDENT = 16 // per tree level
const NAME_MIN = '6ch' // a file name never gets narrower than this
const SEE_WIDTH = 28 // the click target of a viewed box: this wide, and as high as its row
// The tree both file lists draw. A row carries its level as --hd-depth and its list the left padding as
// --hd-pad, so the guides are one background per row: no extra elements, unbroken from row to row. A folder
// row is chevron, folder icon, name; a file's mark takes those two slots, so sibling names line up.
const TREE_CSS = `
.hd-tree{background-image:repeating-linear-gradient(to right,var(--ui-stroke-secondary,#8886) 0 1px,transparent 1px ${INDENT}px);background-repeat:no-repeat;background-position:calc(var(--hd-pad) + 5px) 0;background-size:calc(var(--hd-depth,0) * ${INDENT}px) 100%}
.hd-dirrow::before,.hd-grouprow::before{content:'▸';order:-2;flex:0 0 12px;margin-right:4px;text-align:center;font-weight:400;color:var(--ui-text-tertiary,#888)}
.hd-dirrow[aria-expanded=true]::before,.hd-grouprow[aria-expanded=true]::before{content:'▾'}
.hd-dirrow::after{content:'';order:-1;flex:0 0 13px;height:13px;margin-right:3px;align-self:center;background:var(--ui-text-tertiary,#888);-webkit-mask:var(--hd-folder) center/contain no-repeat;mask:var(--hd-folder) center/contain no-repeat}
.hd-dirrow{--hd-folder:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M1 3.5Q1 2 2.5 2H6l2 2h5.5Q15 4 15 5.5v7Q15 14 13.5 14h-11Q1 14 1 12.5z'/%3E%3C/svg%3E")}
.hd-label{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hd-n{margin-left:8px;font-weight:400;font-variant-numeric:tabular-nums;color:var(--ui-text-tertiary,#888)}
.hd-mark{flex:0 0 ${2 * INDENT - 8}px;text-align:right;white-space:nowrap;color:var(--ui-text-tertiary,#888)}
.hd-apart{box-shadow:inset 0 1px var(--ui-stroke-tertiary,#8884)}
.hd-totals{margin-left:.5em;white-space:nowrap;font-variant-numeric:tabular-nums}
.hd-counts{flex:0 0 var(--hd-counts,auto);text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.hd-counts>span{display:inline-block;text-align:left}
.hd-counts>.hd-plus{width:var(--hd-plus,auto)}
.hd-counts>.hd-minus{width:var(--hd-minus,auto)}
.hd-counts>.hd-q{width:var(--hd-q,auto);text-align:right}
.hd-counts>.hd-minus:last-child{margin-right:var(--hd-q,0)}
.hd-plus{color:var(--ui-green,#2ea043)}
.hd-minus{color:var(--ui-red,#f85149)}
.hd-entry>.hd-label{min-width:${NAME_MIN}}
.hd-line{display:flex}
.hd-seen .hd-label,.hd-file.hd-seen>span:nth-child(2){opacity:.5;font-style:italic}
.hd-see,.hd-see-all{display:flex;align-items:center;justify-content:center;position:relative}
.hd-see::before,.hd-see-all::before{content:'';box-sizing:border-box;width:12px;height:12px;border:1px solid var(--ui-text-tertiary,#888);border-radius:2px}
.hd-see:hover::before,.hd-see-all:hover::before{border-color:var(--ui-text-primary,currentColor)}
.hd-see[aria-pressed=true]::before,.hd-see-all[aria-pressed=true]::before,.hd-see-all[aria-pressed=mixed]::before{border-color:var(--ui-green,#2ea043)}
.hd-see[aria-pressed=true]::after,.hd-see-all[aria-pressed=true]::after{content:'';position:absolute;left:50%;top:50%;width:3px;height:6px;margin:-5px 0 0 -2.5px;border:solid var(--ui-green,#2ea043);border-width:0 2px 2px 0;transform:rotate(45deg)}
.hd-see-all[aria-pressed=mixed]::after{content:'';position:absolute;left:50%;top:50%;width:6px;height:2px;margin:-1px 0 0 -3px;background:var(--ui-green,#2ea043)}
.hd-all{display:flex;justify-content:flex-end;flex:0 0 auto;height:24px;overflow:hidden;scrollbar-gutter:stable}
.hd-see-all{flex:0 0 ${SEE_WIDTH}px;height:24px;cursor:pointer}
`
// Files and Viewer, under the app's coding row. Its sizes (composer/status-stack/coding-row.tsx): text-xs,
// muted ink, icon 0.875rem from the edge. Spacing is taken from the composer's own padding and row gap,
// so the row sits 0.5rem from the divider above and from whatever follows. The redesigned shell sets
// those variables to a unitless 0, which voids calc(), and has no padding of its own to subtract, so it
// takes 0.5rem outright. A stylesheet, not inline styles, for hover, pressed and focus.
const BAR_CSS = `
.hd-composer{margin:max(0px,calc(.5rem - var(--composer-surface-pad-y,.3125rem))) 0 max(0px,calc(.5rem - var(--composer-row-gap,.25rem)))}
.hd-composer-row{display:flex;gap:.5rem;padding-left:max(0px,calc(.5rem - var(--composer-surface-pad-x,.5rem)))}
[data-portal-composer] .hd-composer{margin:.5rem 0}
[data-portal-composer] .hd-composer-row{padding-left:.5rem}
.hd-all>.hd-see-all{padding:0;border:0;background:none;margin-right:1px}
.hd-line>.hd-see{flex:0 0 ${SEE_WIDTH}px;height:${ROW}px;padding:0;border:0;background:none;cursor:pointer}
.hd-composer-row button{font:inherit;font-size:.75rem;line-height:1rem;color:var(--ui-text-secondary,inherit);background:var(--ui-bg-quinary,#8881);border:1px solid var(--ui-stroke-secondary,#8886);border-radius:var(--radius-sm,.25rem);padding:.1875rem .625rem;cursor:pointer}
.hd-composer-row button:hover{color:var(--ui-text-primary,inherit);background:var(--ui-bg-tertiary,#8882);border-color:var(--ui-stroke-primary,#888a)}
.hd-composer-row button[aria-expanded=true],.hd-composer-row button[aria-pressed=true]{color:var(--ui-text-primary,inherit);background:color-mix(in srgb,var(--ui-accent,currentColor) 18%,transparent);border-color:var(--ui-accent,currentColor)}
.hd-composer-row button:active{color:var(--ui-text-primary,inherit);background:color-mix(in srgb,var(--ui-accent,currentColor) 32%,transparent)}
.hd-composer-row button:focus-visible{color:var(--ui-text-primary,inherit);outline:2px solid var(--ui-accent,currentColor);outline-offset:1px}
${TREE_CSS}`
const WRAP_STYLE = { display: 'flex', flexDirection: 'column', minWidth: 0, width: '100%' }
const LIST_STYLE = {
  maxHeight: '40vh', overflowY: 'auto', scrollbarGutter: 'stable', margin: '0 0 4px', padding: '2px 0', fontSize: '12px',
  border: '1px solid var(--ui-stroke-tertiary,#8884)', borderRadius: '6px'
}
const ENTRY_STYLE = {
  display: 'flex', gap: '8px', width: '100%', font: 'inherit', lineHeight: '18px', color: 'inherit', backgroundColor: 'transparent', border: 0,
  padding: '0 8px', textAlign: 'left', cursor: 'pointer', overflow: 'hidden'
}
const CLIP = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const DIM = { color: 'var(--ui-text-tertiary,#888)' }
// backgroundColor, not background: the shorthand would wipe the guides.
const FOLDER_STYLE = { display: 'flex', width: '100%', font: 'inherit', fontWeight: 600, lineHeight: '18px', color: 'inherit', backgroundColor: 'transparent', border: 0, textAlign: 'left', padding: '0 8px' }

const CSS = `
.hd{display:flex;flex-direction:column;height:100%;min-height:0;width:100%;font-size:12px;color:var(--ui-text-primary,inherit)}
.hd *{box-sizing:border-box}
.hd-bar{display:flex;flex-wrap:wrap;gap:4px;align-items:center;padding:4px 6px;border-bottom:1px solid var(--ui-stroke-tertiary,#8884)}
.hd button{font:inherit;color:inherit;background:none;border:1px solid var(--ui-stroke-tertiary,#8884);border-radius:4px;padding:1px 7px;cursor:pointer}
.hd button[aria-pressed=true]{background:color-mix(in srgb,currentColor 14%,transparent)}
.hd button:disabled{opacity:.45;cursor:default}
.hd-end{display:flex;gap:4px;align-items:center;margin-left:auto}
.hd-seg{display:flex;border:1px solid var(--ui-stroke-tertiary,#8884);border-radius:4px;overflow:hidden}
.hd .hd-seg button{border:0;border-radius:0}
.hd .hd-icon{display:flex;align-items:center;padding:2px 7px}
.hd .hd-refresh{border-color:transparent}
.hd svg{display:block}
.hd-note{color:var(--ui-text-tertiary,#888);padding:2px 6px;white-space:pre-wrap}
.hd-list{overflow:auto;position:relative;min-height:0}
.hd-files{scrollbar-gutter:stable;flex:0 0 28%;border-bottom:1px solid var(--ui-stroke-tertiary,#8884);--hd-pad:6px}
.hd-diff{flex:1 1 0;overflow-x:hidden;font-family:var(--font-mono,monospace);--hd-x:0px}
.hd-rows{position:absolute;left:0;right:0;top:0}
.hd-row{display:flex;height:${ROW}px;line-height:${ROW}px;white-space:pre;overflow:hidden}
.hd-diff .hd-row{-webkit-user-select:text;user-select:text}
.hd-diff ::selection{background:Highlight;color:HighlightText}
.hd-only-old .hd-row>.hd-row:last-child,.hd-only-new .hd-row>.hd-row:first-child{user-select:none}
.hd-file{cursor:pointer;padding:0 6px;gap:8px}
.hd-dir{display:block;padding:0 6px;color:var(--ui-text-tertiary,#888);text-overflow:ellipsis}
.hd-fold{display:flex;cursor:pointer;font-weight:600;color:inherit}
.hd-group{display:flex;padding:0 6px;cursor:pointer;color:var(--ui-text-secondary,inherit)}
.hd>.hd-note{flex:0 0 auto;max-height:6.5em;overflow:auto}
.hd-mode{display:flex;gap:4px;padding:2px 6px}
.hd-file[aria-current=true]{background-color:color-mix(in srgb,currentColor 12%,transparent)}
.hd-file>span:nth-child(2){flex:1;min-width:${NAME_MIN};overflow:hidden;text-overflow:ellipsis}
.hd .hd-file>.hd-see{flex:0 0 ${SEE_WIDTH}px;height:${ROW}px;margin-right:-6px;border:0;border-radius:0;padding:0;background:none}
.hd .hd-all>.hd-see-all{border:0;padding:0;background:none}
.hd-no{flex:0 0 5.5ch;text-align:right;padding-right:1ch;color:var(--ui-text-tertiary,#888);cursor:pointer;user-select:none}
.hd-sign{flex:0 0 3ch;text-align:center;user-select:none}
.hd-code{flex:1 1 0;min-width:0;overflow:hidden}
span.hd-code>span{display:inline-block;transform:translateX(var(--hd-x));tab-size:4}
.hd-add,.hd-del{--hd-tone:var(--ui-green,#2ea043);position:relative;background:color-mix(in srgb,var(--hd-tone) 30%,transparent)}
.hd-del{--hd-tone:var(--ui-red,#f85149)}
.hd-add::before,.hd-del::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--hd-tone)}
.hd-add .hd-sign,.hd-del .hd-sign{color:var(--hd-tone);font-weight:700}
.hd-add .hd-no,.hd-del .hd-no{color:var(--ui-text-secondary,inherit)}
.hd-hunk{color:var(--ui-text-tertiary,#888);background:color-mix(in srgb,currentColor 7%,transparent)}
.hd-sel{position:relative;box-shadow:inset 0 0 0 100px color-mix(in srgb,var(--ui-yellow,#d29922) 30%,transparent)}
.hd-sel::after{content:'';position:absolute;inset:0;pointer-events:none;border:solid var(--ui-yellow,#d29922);border-width:0 2px}
.hd-first::after{border-top-width:2px}
.hd-last::after{border-bottom-width:2px}
.hd-marked>.hd-no{font-weight:700;color:var(--ui-yellow,#d29922)}
.hd-x{flex:0 0 auto;overflow-x:auto;overflow-y:hidden;height:12px}
.hd-x>div{height:1px}
.hd-wrap{scrollbar-gutter:stable;overflow-anchor:none}
.hd-wrap .hd-row{height:auto;min-height:${ROW}px}
.hd-wrap span.hd-code>span{display:block;transform:none;white-space:break-spaces;word-break:break-all}
.hd-probe{position:absolute;left:0;top:0;visibility:hidden;white-space:pre}
.hd-comments{flex:0 0 auto;max-height:35%;overflow:auto;border-top:1px solid var(--ui-stroke-tertiary,#8884);padding:4px 6px}
.hd-comments textarea{display:block;width:100%;font:inherit;color:inherit;background:transparent;border:1px solid var(--ui-stroke-tertiary,#8884);border-radius:4px;margin:3px 0;padding:3px}
.hd-comments textarea:focus{outline:1px solid var(--ui-accent,#4a90e2);outline-offset:-1px}
.hd-editor{border:1px solid color-mix(in srgb,var(--ui-accent,#4a90e2) 45%,transparent);border-radius:6px;background:color-mix(in srgb,var(--ui-accent,#4a90e2) 6%,transparent);padding:4px 6px;margin-bottom:4px}
.hd-editor>.hd-note{padding:0;color:inherit;font-weight:600}
.hd-row:has(>[data-i]):hover{background-image:linear-gradient(color-mix(in srgb,var(--ui-accent,#4a90e2) 25%,transparent),color-mix(in srgb,var(--ui-accent,#4a90e2) 25%,transparent))}
.hd-item{display:flex;gap:6px;align-items:baseline;padding:1px 0}
.hd-item span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hd [hidden]{display:none}
.hd.hd-previewing{height:auto}
.hd.hd-previewing>.hd-files{flex:0 0 auto;max-height:28vh}
.hd.hd-previewing>.hd-diff,.hd.hd-previewing>.hd-x,.hd.hd-previewing>.hd-hint,.hd.hd-previewing>.hd-comments{display:none}
${TREE_CSS}`

// ── Diff model ───────────────────────────────────────────────────────────────

/** Unified diff of ONE file -> flat lines. t: ' ' context, '+', '-', '@' hunk header. */
export function parseDiff(text, cap = SHOWN_CHARS) {
  const lines = []
  let o = 0, n = 0, oLeft = 0, nLeft = 0, max = 0, binary = false

  for (const raw of String(text || '').split('\n')) {
    if (oLeft > 0 || nLeft > 0) {
      const t = raw[0] || ' '
      if (t === '\\') continue
      const s = raw.slice(1)
      if (s.length > max) max = s.length
      if (t === '-') { lines.push({ t, o: o++, n: 0, s }); oLeft-- }
      else if (t === '+') { lines.push({ t, o: 0, n: n++, s }); nLeft-- }
      else { lines.push({ t: ' ', o: o++, n: n++, s }); oLeft--; nLeft-- }
      continue
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw)
    if (hunk) {
      o = +hunk[1]; oLeft = hunk[2] === undefined ? 1 : +hunk[2]
      n = +hunk[3]; nLeft = hunk[4] === undefined ? 1 : +hunk[4]
      lines.push({ t: '@', o: 0, n: 0, s: raw })
    } else if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') binary = true
  }

  return { lines, max: Math.min(max, cap), cap, binary }
}

/** Side-by-side rows as [leftIndex, rightIndex] into lines; -1 is an empty side. */
export function splitRows(lines) {
  const rows = []
  for (let i = 0; i < lines.length;) {
    const t = lines[i].t
    if (t === ' ' || t === '@') { rows.push([i, i]); i++; continue }
    const del = [], add = []
    while (i < lines.length && lines[i].t === '-') del.push(i++)
    while (i < lines.length && lines[i].t === '+') add.push(i++)
    for (let k = 0; k < Math.max(del.length, add.length); k++) rows.push([del[k] ?? -1, add[k] ?? -1])
  }
  return rows
}

/** Lines picked by a selection. side null (unified) keeps both; 'old'/'new' keeps that side. */
export function pickLines(lines, sel) {
  const out = []
  for (let i = Math.min(sel.a, sel.b); i <= Math.max(sel.a, sel.b); i++) {
    const l = lines[i]
    if (!l || l.t === '@') continue
    if ((sel.side === 'old' && l.t === '+') || (sel.side === 'new' && l.t === '-')) continue
    out.push({ i, l })
  }
  return out
}

function span(numbers) {
  const a = numbers[0], b = numbers[numbers.length - 1]
  return a === b ? `line ${a}` : `lines ${a}-${b}`
}

export function rangeLabel(picked, side) {
  const news = picked.map(p => p.l.n).filter(Boolean)
  if (side !== 'old' && news.length) return span(news)
  const olds = picked.map(p => p.l.o).filter(Boolean)
  return olds.length ? `old ${span(olds)}` : 'unnumbered lines'
}

export function formatMessage(comments) {
  const blocks = comments.map((c, i) => {
    const body = c.quote.join('\n')
    const longest = Math.max(2, ...(body.match(/`+/g) || []).map(m => m.length))
    const fence = '`'.repeat(longest + 1)
    return `${i + 1}. ${c.file}, ${c.label} (${c.scope})\n${fence}diff\n${body}\n${fence}\n${c.note}`
  })
  return `Review comments (${comments.length}):\n\n${blocks.join('\n\n')}`
}

const shownText = (text, cap) => (text.length > cap ? `${text.slice(0, cap)}…` : text)

/** "local" and no connection are one machine: both are written as none. */
const unlocal = key => key.replace(/^local\|/, '|')

/** Several saved records of one session as one. */
function mergeRecords(h, mine, ids = []) {
  const all = mine.flatMap(r => r.drafts || [])
  const drafts = Object.values(Object.fromEntries(all.map(draft => [draft.view, draft])))
  // A view holds one draft: an older one is kept as a comment. Its id comes from its text, as oneLocal
  // redoes this on every read until something is written.
  const older = all.filter(draft => !drafts.includes(draft)).map(draft => ({ ...draft, id: hashText(JSON.stringify(draft)) }))
  return {
    h, ids: [...new Set([...mine.flatMap(r => r.ids), ...ids])].slice(-50),
    marks: Object.assign({}, ...mine.map(r => r.marks)), notes: [...mine.flatMap(r => r.notes), ...older], drafts
  }
}

/** Records saved under "local" are read as those under no connection, and joined with them. */
function oneLocal(stored) {
  if (!stored.some(r => r.h.startsWith('local|'))) return stored
  const here = item => ({ ...item, view: unlocal(item.view) })
  let out = []
  for (const saved of stored) {
    const record = { ...saved, h: unlocal(saved.h), notes: saved.notes.map(here), ...(saved.drafts && { drafts: saved.drafts.map(here) }) }
    const twin = other => other.h === record.h && other.ids.some(id => record.ids.includes(id))
    const twins = out.filter(twin)
    out = [...out.filter(other => !twin(other)), twins.length ? mergeRecords(record.h, [...twins, record]) : record]
  }
  return out
}

/** A short fingerprint of a diff, to tell that it changed. */
function hashText(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return `${(h >>> 0).toString(36)}:${text.length}`
}

/**
 * A viewed mark holds what was known of the file: r, the time of its last recorded edit; g and the
 * scope letters, git's line counts; x, gone (1) or not (0); h..., a diff that was shown. Only what
 * both sides know is compared, so a partial read clears nothing; what the mark lacked is filled in.
 * A file now known gone was not gone when marked unless the mark says so, or it had no x and git's
 * counts are the same as then.
 */
function compareMark(mark, sig) {
  let filled = false
  for (const [key, value] of Object.entries(sig)) {
    const goneThen = mark.x === undefined && mark.g !== undefined && mark.g !== '-' && mark.g === sig.g
    if (key === 'x' && value && mark.x !== 1 && !goneThen) return 'changed'
    // A mark made elsewhere never takes the last commit's numbers: the next commit would clear it.
    if (mark[key] === undefined) filled ||= !((key === 'c' || key === 'hc') && mark.c === undefined)
    else if (key === 'r' ? value > mark[key] : value !== mark[key]) return 'changed'
  }
  return filled ? 'filled' : ''
}

/** The viewed box's name, in both lists; the empty or ticked box is drawn by CSS. */
const seeLabel = seen => (seen ? 'Mark unread' : 'Mark viewed')
const allLabel = full => (full ? 'Mark all unread' : 'Mark all viewed')

/** git's C-quoting ("\303\274.txt"), which the host's branch and last-turn lists pass through. */
export function unquotePath(path) {
  if (!path.startsWith('"') || !path.endsWith('"')) return path
  const escapes = { t: 9, n: 10, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }
  const encoder = new TextEncoder()
  const bytes = []
  for (const [, octal, escape, plain] of path.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
    if (octal) bytes.push(parseInt(octal, 8))
    else if (escape) bytes.push(escapes[escape] ?? escape.charCodeAt(0))
    else bytes.push(...encoder.encode(plain))
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

// ── Session records ──────────────────────────────────────────────────────────
// What a session wrote, read from its own tool calls and results. A patch result keeps the whole
// diff. write_file keeps the content it wrote (call arguments) but only the app's capped, coloured
// preview of the diff (display_metadata.tool_result_metadata.inline_diff).

export const newLedger = () => ({
  calls: new Map(), seen: new Set(), files: new Map(), workdirs: new Set(), segments: new Set(), since: Infinity, at: 0,
  delegations: new Map(), // delegate_task call id -> the goals it dispatched
  cards: new Set(), // kanban_create call ids
  ran: new Set() // terminal and execute_code results: writes these made are in no record
})

const toolName = name => String(name || '').replace(/^mcp__hermes__/, '')
const isAbsolute = path => /^(\/|~|[A-Za-z]:[\\/])/.test(path)

export function joinPath(base, path) {
  if (!path || isAbsolute(path) || !base) return path
  const out = base.split('/')
  for (const part of path.split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return out.join('/')
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

/** The diff preview of a stored tool row: nested under tool_result_metadata, or flat. */
function storedDiff(metadata) {
  const object = value => (typeof value === 'string' ? parseJson(value) : value)
  const meta = object(metadata)
  return object(meta?.tool_result_metadata)?.inline_diff ?? meta?.inline_diff
}

/** A tool result's leading JSON object; Hermes may append hints after it. */
export function parseResult(content) {
  const text = String(content || '')
  if (!text.startsWith('{')) return null
  for (let end = text.length; end > 0; end = text.lastIndexOf('}', end - 2) + 1) {
    const value = parseJson(text.slice(0, end))
    if (value) return value
  }
  return null
}

/** The stored preview as diff text: colours, title and file header dropped. `cut` if it was capped. */
export function cleanPreview(preview) {
  let cut = false
  // eslint-disable-next-line no-control-regex -- ESC starts the ANSI colour codes being stripped
  const lines = String(preview || '').replace(/\x1b\[[0-9;]*m/g, '').split('\n')
  const start = lines.findIndex(line => line.startsWith('@@'))
  if (start < 0) return { text: '', cut }
  const body = lines.slice(start).filter(line => {
    if (line.startsWith('… ')) { cut = true; return false }
    return /^[-+ @]/.test(line)
  })
  return { text: body.join('\n'), cut }
}

/** A patch tool diff, which may cover several files, as one section per file. */
export function splitPatch(diff) {
  const sections = []
  const lines = String(diff || '').split('\n')
  let current = null, oLeft = 0, nLeft = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (oLeft > 0 || nLeft > 0) {
      current.text.push(line)
      if (line[0] === '-') oLeft--
      else if (line[0] === '+') nLeft--
      else if (line[0] !== '\\') { oLeft--; nLeft-- }
      continue
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
    const moved = /^# Moved: (.+) -> (.+)$/.exec(line)
    const deleted = /^# Deleted: (.+)$/.exec(line)
    if (hunk && current) {
      oLeft = hunk[1] === undefined ? 1 : +hunk[1]
      nLeft = hunk[2] === undefined ? 1 : +hunk[2]
      current.text.push(line)
    } else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      const from = line.slice(4), to = lines[++i].slice(4)
      current = { name: (to === '/dev/null' ? from : to).replace(/^[ab]\//, ''), deleted: to === '/dev/null', created: from === '/dev/null', text: [] }
      sections.push(current)
    } else if (moved) sections.push({ name: moved[1], movedTo: moved[2], text: [] })
    else if (deleted) sections.push({ name: deleted[1], deleted: true, text: [] })
  }
  return sections.map(section => ({ ...section, text: section.text.join('\n') }))
}

function addOp(ledger, path, device, op) {
  const key = device ? `${device}:${path}` : path
  const file = ledger.files.get(key) || { key, path, device, ops: [] }
  file.ops.push({ ...op, at: ledger.at })
  ledger.files.set(key, file)
}

function recordWrite(ledger, args, result, preview, device, cwd) {
  const stored = cleanPreview(preview)
  const ok = result && !result.error && (result.bytes_written !== undefined || result.files_modified)
  if (!ok && !stored.text) return
  const path = result?.resolved_path || (device ? args.path : joinPath(cwd, args.path))
  if (!path) return
  addOp(ledger, path, device, {
    tool: 'write_file', diff: stored.text, cut: stored.cut,
    // Shown only when there is no whole diff, so kept only then.
    content: typeof args.content === 'string' && (!stored.text || stored.cut) ? args.content : null,
    created: stored.text ? /^@@ -0,0 /.test(stored.text) : undefined
  })
}

function recordPatch(ledger, args, result, preview, device, cwd, spilled) {
  if (result ? result.no_change || ((result.error || result.success === false) && !result.diff) : !spilled && !preview) return
  const resolved = (result?.files_modified || []).filter(Boolean)
  // The path itself before one that only ends like it: a.js is not src/a.js.
  const exact = name => (device ? name : joinPath(cwd, name))
  // Of several ending in the name, the shortest: with no folder to resolve against, a.js is still not src/a.js.
  const ending = name => resolved.filter(p => p.endsWith(`/${name}`)).sort((a, b) => a.length - b.length)[0]
  const resolve = (name, only) => resolved.find(p => p === name || p === exact(name)) || ending(name)
    || (only && (result?.resolved_path || (resolved.length === 1 && resolved[0]))) || exact(name)
  const sections = splitPatch(result?.diff)

  if (sections.length) {
    const created = new Set(result.files_created || [])
    for (const s of sections) {
      const path = resolve(s.name, sections.length === 1)
      if (s.movedTo) {
        const to = resolve(s.movedTo)
        addOp(ledger, path, device, { tool: 'patch', diff: '', deleted: true, created: false, note: `moved to ${to}` })
        addOp(ledger, to, device, { tool: 'patch', diff: '', note: `moved from ${path}` })
      } else {
        const isNew = !s.deleted && (s.created || created.has(s.name) || /^@@ -0,0 /.test(s.text))
        addOp(ledger, path, device, { tool: 'patch', diff: s.text, deleted: s.deleted, created: isNew })
      }
    }
    return
  }

  // No diff to read (result too large to keep, or an empty file): say what was asked for.
  const target = args.path || result?.resolved_path
  if (args.mode !== 'patch' && typeof args.old_string === 'string' && target) {
    const stored = cleanPreview(preview)
    const fragment = [['-', args.old_string], ['+', args.new_string || '']]
      .flatMap(([t, text]) => String(text).split('\n').map(s => ({ t, o: 0, n: 0, s })))
    addOp(ledger, resolve(target, true), device, stored.text
      ? { tool: 'patch', diff: stored.text, cut: stored.cut, created: false }
      : { tool: 'patch', diff: '', fragment, created: false, note: 'no diff stored: the requested replacement, line numbers unknown' })
    return
  }
  for (const [, verb, name] of String(args.patch || '').matchAll(/^\*\*\* (Update|Add|Delete) File: (.+)$/gm)) {
    addOp(ledger, resolve(name.trim()), device, { tool: 'patch', diff: '', deleted: verb === 'Delete', created: verb === 'Add', note: 'no diff stored for this edit' })
  }
}

/** Absolute folders a shell command moved into (`cd`, `git -C`). Variables and globs are skipped. */
export function commandDirs(command) {
  const found = String(command || '').matchAll(/(?:^|[;&|\n(])\s*(?:cd|git\s+-C)\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|()<>"']+))/g)
  return [...found].map(m => m[1] || m[2] || m[3]).filter(dir => /^(\/|~\/)/.test(dir) && !/[$*?`]/.test(dir))
}

const WATCHED_CALLS = new Set(['write_file', 'patch', 'terminal', 'delegate_task', 'kanban_create'])

/** The calls a tool name and its arguments stand for. Deferred tools are called through the
 * `tool_call` wrapper: {calls: [{name, arguments}]}, or one {name, arguments}. */
function unwrapCall(name, raw) {
  const object = value => (typeof value === 'string' ? parseJson(value) : value) || {}
  const args = object(raw)
  if (toolName(name) !== 'tool_call') return [{ name: toolName(name), args }]
  const calls = typeof args.calls === 'string' ? parseJson(args.calls) : args.calls
  return (Array.isArray(calls) ? calls : [args]).map(call => ({ name: toolName(call?.name), args: object(call?.arguments) }))
}

/** Adds rows (oldest first) from GET /api/sessions/{id}/messages. Rows seen before are ignored. */
export function applyRows(ledger, rows, cwd) {
  for (const row of rows) {
    if (row.session_id) ledger.segments.add(row.session_id)
    if (row.timestamp > 0) ledger.since = Math.min(ledger.since, row.timestamp)

    for (const call of (row.role === 'assistant' && row.tool_calls) || []) {
      const id = call.id || call.call_id
      for (const { name, args } of unwrapCall(call.function?.name, call.function?.arguments)) {
        if (!WATCHED_CALLS.has(name)) continue
        if (name === 'kanban_create') {
          ledger.cards.add(id)
          continue
        }
        if (name === 'terminal') {
          if (args.device && args.device !== 'agent') continue
          if (args.workdir) ledger.workdirs.add(args.workdir)
          for (const dir of commandDirs(args.command)) ledger.workdirs.add(dir)
        } else if (name === 'delegate_task') {
          if (args.action && args.action !== 'spawn') continue
          const goals = (Array.isArray(args.tasks) ? args.tasks.map(task => task?.goal) : [args.goal]).filter(Boolean).map(String)
          if (id && goals.length) ledger.delegations.set(id, goals)
        }
        // The result row may name only the wrapper: the call says which tool answered.
        const made = { name, args: name === 'write_file' || name === 'patch' ? args : null, keys: [call.id, call.call_id].filter(Boolean) }
        for (const key of made.keys) ledger.calls.set(key, made)
      }
    }

    if (row.role !== 'tool') continue
    const id = String(row.tool_call_id || '')
    const call = ledger.calls.get(id) || ledger.calls.get(id.split('|')[0])
    for (const key of call?.keys || []) ledger.calls.delete(key) // answered: its arguments can go
    const stored = toolName(row.tool_name)
    const name = stored && stored !== 'tool_call' ? stored : call?.name
    const key = row.tool_call_uid || row.message_uid || `${id}:${row.timestamp}`
    if (name === 'terminal' || name === 'execute_code') ledger.ran.add(key)
    if (name === 'delegate_task') { // a refused call started nothing
      const result = parseResult(row.content)
      if (result?.error && !result.delegation_id) for (const k of [id, id.split('|')[0]]) ledger.delegations.delete(k)
    }
    if (name !== 'write_file' && name !== 'patch') continue
    if (ledger.seen.has(key)) continue
    ledger.seen.add(key)
    ledger.at = row.timestamp || 0

    const args = call?.args || {}
    const device = args.device && args.device !== 'agent' ? args.device : ''
    const result = parseResult(row.content)
    const preview = storedDiff(row.display_metadata)
    if (name === 'write_file') recordWrite(ledger, args, result, preview, device, cwd)
    else recordPatch(ledger, args, result, preview, device, cwd, String(row.content).startsWith('<persisted-output>'))
  }
}

/** One row per file across agents, its edits in time order, with the agent that last wrote it as owner. */
export function mergeFiles(agents) {
  const files = new Map()
  for (const agent of agents) {
    for (const file of agent.entry.ledger.files.values()) {
      let merged = files.get(file.key)
      if (!merged) files.set(file.key, merged = { key: file.key, path: file.path, device: file.device, ops: [], agents: [] })
      merged.ops.push(...file.ops)
      merged.agents.push(agent)
    }
  }
  for (const file of files.values()) {
    file.ops.sort((a, b) => a.at - b.at)
    file.owner = file.agents[file.agents.length - 1]
  }
  return files
}

/** The first words of a delegated goal as a search phrase. */
export const goalPhrase = goal => {
  const words = String(goal).match(/[\p{L}\p{N}]+/gu)
  return words ? `"${words.slice(0, 8).join(' ')}"` : ''
}

/** A worker's profile, from the state.db path its run was admitted to. */
export const profileOfDb = db => /[\\/]profiles[\\/]([^\\/]+)[\\/]state\.db$/.exec(db || '')?.[1] || (db ? 'default' : '')

const textLines = text => {
  const lines = String(text).split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

// Not kept: parsed diffs would double what the ledger holds.
const opLines = op => op.fragment || parseDiff(op.diff, NEW_SHOWN_CHARS).lines

export function describeFile(file) {
  const first = file.ops[0], last = file.ops[file.ops.length - 1]
  const deleted = Boolean(last.deleted)
  const isNew = !deleted && first.created === true
  let added = 0, removed = 0, unsure = false
  for (const op of file.ops) {
    // A diff Hermes cut, or did not store, cannot be counted. A write that created the file still
    // can, from its content. A move changes no lines.
    const partial = Boolean(op.cut || (!op.diff && !op.note?.startsWith('moved ')))
    if (partial && op.created && typeof op.content === 'string') {
      added += op.written ??= textLines(op.content).length // once: every tool event describes every file
      continue
    }
    unsure ||= partial
    if (!op.counts) {
      const lines = opLines(op)
      op.counts = ['+', '-'].map(t => lines.filter(line => line.t === t).length)
    }
    added += op.counts[0]
    removed += op.counts[1]
  }
  return { status: deleted ? 'D' : isNew ? 'A' : first.created === false ? 'M' : 'W', isNew, deleted, added, removed, ...(unsure && { unsure }) }
}

/** Lines added and removed over the counted files, null with none. `why` says what the sum leaves out. */
function totalsOf(entries) {
  const counted = entries.filter(entry => !entry.group)
  if (!counted.length) return null
  const sum = counted.reduce((sum, entry) => ({ added: sum.added + entry.added, removed: sum.removed + entry.removed }), { added: 0, removed: 0 })
  const n = counted.filter(entry => entry.unsure).length
  return n ? { ...sum, why: `${n} file${n === 1 ? '' : 's'} not counted in full: no whole diff was kept, or git gave no line count.` } : sum
}

const note = s => ({ t: '@', o: 0, n: 0, s: `── ${s} ──` })
const block = (lines, t) => lines.map((s, i) => ({ t, o: t === ' ' ? i + 1 : 0, n: i + 1, s }))

/** Every recorded edit of one file, oldest first. */
export function recordedDiff(file) {
  const total = file.ops.length
  // concat, not push(...lines): a long file has more lines than one call takes arguments.
  return file.ops.flatMap((op, e) => {
    let lines = opLines(op).slice()
    const noDiff = op.tool === 'write_file' && (!op.diff || op.cut)
    if (noDiff) {
      lines.push(note(op.cut ? 'Hermes kept only the start of this diff' : 'no diff stored for this write'))
      if (op.content === null) lines.push(note('the written content is not stored either'))
      else if (op.content.length > MAX_NEW_BYTES) lines.push(note('written content too large to show'))
      else lines = lines.concat(note('content written'), block(textLines(op.content), ' '))
    } else if (op.cut) lines.push(note('Hermes kept only the start of this diff'))
    if (total > 1) lines = lines.map(line => ({ ...line, e: e + 1 }))
    return total > 1 || op.note ? [note(`edit ${e + 1} of ${total}, ${op.tool}${op.note ? `: ${op.note}` : ''}`)].concat(lines) : lines
  })
}

/**
 * One `run` of a slot in flight and at most one queued. A caller gets a run that began after it
 * asked, so it waits for two at most, however many events keep arriving.
 */
function queued(slot, run) {
  if (!slot.busy) return (slot.busy = run().finally(() => { slot.busy = null }))
  slot.next ||= slot.busy.catch(() => {}).then(() => { slot.next = null; return queued(slot, run) })
  return slot.next
}

/** Thrown when no one is left to want the rest of a read. */
const STOPPED = new Error('stopped')

/** Runs `fn` on each item, six at a time. No further six start once `live` says no. */
async function sixAtATime(list, fn, live) {
  for (let i = 0; i < list.length; i += 6) {
    if (!live()) throw STOPPED
    await Promise.all(list.slice(i, i + 6).map(fn))
  }
}

// ── DOM helpers ──────────────────────────────────────────────────────────────

function el(tag, cls, text) {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function button(text, onClick) {
  const node = el('button', '', text)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function svgNode(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value))
  return node
}

// The app's tooltip (its `Tip` classes and delay) instead of the browser's: the pane is not React, so
// the SDK's component cannot wrap its nodes. A `title` is borrowed while hovered and given back.
const TIP = 'tooltip-bubble pointer-events-none z-(--z-over-modal) w-fit select-none bg-foreground px-2 py-1 text-[0.6875rem] font-medium leading-[1.4] text-background'
let tip = null // { node, text, bubble }

function hideTip() {
  if (!tip) return
  tip.bubble.remove()
  if (!tip.node.title) tip.node.title = tip.text
  tip = null
}

function showTip(node, text) {
  const bubble = document.createElement('div')
  tip = { node, text, bubble }
  bubble.className = TIP
  bubble.setAttribute('data-slot', 'tooltip-content')
  bubble.textContent = text
  bubble.style.cssText = 'position:fixed;white-space:pre-line'
  const arrow = svgNode('svg', { 'aria-hidden': 'true', 'data-slot': 'tooltip-arrow', width: 10, height: 5, viewBox: '0 0 10 5', style: 'position:absolute' })
  arrow.appendChild(svgNode('path', { d: 'M0 0h10L5.7 4.3a1 1 0 0 1-1.4 0Z' }))
  bubble.appendChild(arrow)
  document.body.appendChild(bubble)
  const at = node.getBoundingClientRect(), box = bubble.getBoundingClientRect()
  const middle = at.left + at.width / 2
  const left = Math.max(12, Math.min(middle - box.width / 2, window.innerWidth - box.width - 12))
  const above = at.top - box.height - 10 >= 0
  Object.assign(bubble.style, { left: `${left}px`, top: `${above ? at.top - box.height - 5 : at.bottom + 5}px` })
  Object.assign(bubble.lastChild.style, { left: `${middle - left - 5}px`, ...(above ? { top: '100%' } : { bottom: '100%', transform: 'rotate(180deg)' }) })
  bubble.animate?.([{ opacity: 0 }, { opacity: 0 }], 200) // the app's hover delay, without a timer
}

function tips(root) {
  root.onpointerover = event => {
    if (tip?.node.contains(event.target)) return
    hideTip()
    const node = event.target.closest('[title]')
    if (!node?.title) return
    showTip(node, node.title)
    node.removeAttribute('title')
  }
  root.onpointerleave = root.onpointerdown = root.onwheel = hideTip
}

/** Stable, so a re-render of the composer row does not drop an open tooltip. */
const composerTips = node => (node ? tips(node) : hideTip())

function iconButton(label, shapes, onClick) {
  const node = button('', onClick)
  node.className = 'hd-icon'
  node.title = label
  node.setAttribute('aria-label', label)
  const svg = svgNode('svg', {
    viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  })
  svg.append(...shapes.map(([tag, attributes]) => svgNode(tag, attributes)))
  node.append(svg)
  return node
}

// ── File tree ────────────────────────────────────────────────────────────────
// Every file list is one tree per place, built from the files' own paths.

const byName = (a, b) => a.localeCompare(b)

/** The path as segments, led by what it hangs from: "" for /, a drive, "~", or "." if relative. */
function segments(path) {
  const parts = path.split(/^[A-Za-z]:/.test(path) ? /[\\/]/ : '/')
  return parts[0] === '' || parts[0] === '~' || /^[A-Za-z]:$/.test(parts[0]) ? parts : ['.', ...parts]
}

/** The filesystem root and the homes: folders in them are separate trees, not one huge one. */
function isBoundary([top, first, ...rest]) {
  if (top === '.') return false
  if (first === undefined) return true
  if (top === '~') return false
  return ((first === 'home' || first === 'Users') && rest.length < 2) || (first === 'root' && !rest.length)
}

const pathOf = parts => (parts.length === 1 && parts[0] === '' ? '/' : parts.join('/'))
/** The home holding `cwd`, the one "~" may stand for; "" if it is in none. */
const homeOf = cwd => /^(?:[A-Za-z]:)?\/(?:(?:home|Users)\/[^/]+|root)(?=\/|$)/.exec(String(cwd || '').replace(/\\/g, '/'))?.[0] || ''
const shortPath = (path, home) => (home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path)
const folder = parts => ({ parts, dirs: new Map(), files: [] })
const countFiles = node => [...node.dirs.values()].reduce((n, child) => n + countFiles(child), node.files.length)

/**
 * The folder and file rows of one place (the counted files, a group, or another machine's). Folders
 * come first, a chain with nothing else in it is one row, and `closed` holds the folded ones.
 */
function placeRows(files, closed, { group = '', device = '', home = '', full, depth }) {
  const top = folder([])
  for (const file of files) {
    const at = file.at ?? file.path
    const dirEntry = at.endsWith('/') // a new folder git could not list
    const parts = segments(dirEntry ? at.slice(0, -1) : at)
    const name = parts.pop() + (dirEntry ? '/' : '')
    let node = top
    for (const part of parts) {
      let child = node.dirs.get(part)
      if (!child) node.dirs.set(part, child = folder([...node.parts, part]))
      node = child
    }
    node.files.push({ file, name })
  }
  const trees = []
  const split = node => {
    if (node.parts.length && !isBoundary(node.parts)) return void trees.push(node)
    if (node.files.length) trees.push({ parts: node.parts, dirs: new Map(), files: node.files })
    for (const child of node.dirs.values()) split(child)
  }
  split(top)
  trees.sort((a, b) => byName(pathOf(a.parts), pathOf(b.parts)))

  const rows = []
  const whole = full || trees.length > 1
  const emit = (node, depth, root) => {
    let end = node
    const names = [node.parts[node.parts.length - 1]]
    while (!end.files.length && end.dirs.size === 1) {
      end = end.dirs.values().next().value
      names.push(end.parts[end.parts.length - 1])
    }
    const path = pathOf(end.parts)
    const key = `${group}:${device}:${path}`
    const open = !closed.has(key)
    // A tree's own row is the folder its files share: by name, or by path when it is one of several,
    // listed apart, or / or a home.
    const label = !root ? names.join('/') : whole || isBoundary(end.parts) ? shortPath(path, home) : names[names.length - 1]
    rows.push({ folder: key, label, title: path, depth, open, count: open ? 0 : countFiles(end), apart: root && rows.length > 0, path: '' })
    if (!open) return
    for (const name of [...end.dirs.keys()].sort(byName)) emit(end.dirs.get(name), depth + 1, false)
    for (const entry of [...end.files].sort((a, b) => byName(a.name, b.name))) rows.push({ ...entry.file, name: entry.name, depth: depth + 1 })
  }
  for (const tree of trees) emit(tree, depth, true)
  return rows
}

/** This machine's tree, then each other machine's under its own heading. */
function treeRows(files, closed, group, home, depth = 0) {
  const here = files.filter(file => !file.device)
  const rows = here.length ? placeRows(here, closed, { group, home, full: Boolean(group), depth }) : []
  for (const device of [...new Set(files.map(file => file.device).filter(Boolean))].sort(byName)) {
    rows.push({ header: `On ${device} (another machine)`, group, depth, path: '' })
    rows.push(...placeRows(files.filter(file => file.device === device), closed, { group, device, full: true, depth }))
  }
  return rows
}

/** Unfold, in place, every folder that holds this file. */
function unfold(closed, { group = '', device = '', at }) {
  const path = pathOf(segments(at)) // spelled as the keys are: "./src/a.js", "C:/src/a.js"
  for (const key of closed) {
    const prefix = `${group}:${device}:`
    const dir = key.slice(prefix.length)
    if (key.startsWith(prefix) && path.startsWith(dir.endsWith('/') ? dir : `${dir}/`)) closed.delete(key)
  }
}

const groupName = name => (name === 'Other' ? 'Other changes' : name)
/** A folder row under "Other changes", which shows no number. */
const uncounted = row => row.folder.startsWith('Other:')
/** git's status letters as tooltips say them. */
const STATUS_WORDS = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed', U: 'unmerged' }
/** The git letter both lists show for a file, and its tooltip words. W (written outside git) is not git's. */
function statusMark({ isNew, status }) {
  if (status === 'W' && !isNew) return { mark: 'M', says: 'modified, may be new' }
  const mark = isNew || status === '?' ? 'A' : status
  return { mark, says: STATUS_WORDS[mark] || mark }
}
/** A file's count cells as both lists write them, as [class, text]. "?" stands for what is not known. */
function countCells({ added, removed, unsure, status }) {
  const q = unsure || (status === '?' && !added && !removed) ? '?' : '' // a git scope's uncounted new file
  const sums = [['hd-plus', `+${added}`], ['hd-minus', `−${removed}`]]
  if (!q) return sums
  return added || removed ? [...sums, ['hd-q', q]] : [['hd-q', q]]
}

/** Each cell has its own column, as wide as its longest entry: + lines up under + and − under −. */
function columnWidths(files) {
  const widest = { 'hd-plus': 0, 'hd-minus': 0, 'hd-q': 0 }
  for (const file of files) {
    for (const [cls, text] of countCells(file)) widest[cls] = Math.max(widest[cls], text.length)
  }
  const { 'hd-plus': plus, 'hd-minus': minus } = widest
  const q = widest['hd-q'] * 2 // with the gap before it
  return { '--hd-plus': `${plus}ch`, '--hd-minus': `${minus}ch`, '--hd-q': `${q}ch`, '--hd-counts': `${plus ? plus + 1 + minus + q : q}ch` }
}

/**
 * The rows of every file list: the tree of counted files, then each group of files that are not
 * counted, as one row, with its own tree only while `open` names it.
 */
function groupRows(files, open = new Set(), closed = new Set(), cwd = '') {
  // "~" stands for one home only, the session folder's, and not beside paths already written with it.
  const home = files.some(file => !file.device && String(file.at ?? file.path).startsWith('~')) ? '' : homeOf(cwd)
  const rows = treeRows(files.filter(file => !file.group), closed, '', home)
  for (const group of GROUPS) {
    const inside = files.filter(file => file.group === group)
    if (!inside.length) continue
    rows.push({ toggle: group, open: open.has(group), path: '' })
    if (open.has(group)) rows.push(...treeRows(inside, closed, group, home, 1))
  }
  return rows
}

/** Columns a line takes in a monospace cell, with the diff's tab size of 4. */
export function textColumns(text) {
  if (!text.includes('\t')) return text.length
  let n = 0
  for (let i = 0; i < text.length; i++) n += text[i] === '\t' ? 4 - (n % 4) : 1
  return n
}

/** Row heights with O(log n) "where does row i start" and "which row is at y" (a Fenwick tree). */
export function heightIndex(n, heightOf) {
  const size = new Float64Array(n)
  const sum = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) {
    sum[i] += size[i - 1] = heightOf(i - 1)
    const up = i + (i & -i)
    if (up <= n) sum[up] += sum[i]
  }
  const before = i => {
    let y = 0
    for (; i > 0; i -= i & -i) y += sum[i]
    return y
  }
  return {
    size: i => size[i],
    before,
    at(y) {
      let i = 0
      for (let step = 2 ** Math.floor(Math.log2(n || 1)); step >= 1; step /= 2) {
        if (i + step <= n && sum[i + step] <= y) { i += step; y -= sum[i] }
      }
      return Math.max(0, Math.min(i, n - 1))
    },
    set(i, height) {
      const delta = height - size[i]
      size[i] = height
      for (let k = i + 1; k <= n; k += k & -k) sum[k] += delta
    }
  }
}

/**
 * Windowed list: only the rows on screen (plus overscan) exist. Rows are ROW high, unless set() is
 * given `wrap` = { key, heights(width, charWidth) -> index -> px }: then every row's height is
 * estimated from its text, and corrected by measuring the rows that get drawn.
 */
function virtualList(cls) {
  const box = el('div', `hd-list ${cls}`)
  const spacer = el('div')
  const layer = el('div', 'hd-rows')
  box.append(spacer, layer)
  let count = 0, draw = null, shown = ''
  let wrap = null, tall = null, width = 0, probe = null, from = 0 // index of the first drawn row

  /** The ends of the browser's text selection that are in this list. */
  const selected = () => {
    const s = document.getSelection()
    return s && !s.isCollapsed ? [s.anchorNode, s.focusNode].filter(node => node !== layer && layer.contains(node)) : []
  }

  /** The window to draw, widened so the rows a text selection ends in, and those between, stay. */
  const widen = (first, last) => {
    const rows = selected().map(node => from + [...layer.children].findIndex(row => row.contains(node)))
    const a = Math.min(first, ...rows), b = Math.min(count, Math.max(last, ...rows.map(i => i + 1)))
    return b - a <= HELD_ROWS ? [a, b] : [first, last]
  }

  /** The drawn node, if `row` differs from it only in classes: a text selection in it survives. */
  const reuse = (old, row) => {
    if (!old || old === row) return row
    const was = [old, ...old.querySelectorAll('*')], now = [row, ...row.querySelectorAll('*')]
    if (was.length !== now.length) return row
    was.forEach((node, k) => { if (node.className !== now[k].className) node.className = now[k].className }) // no class="" on bare nodes
    return old.isEqualNode(row) ? old : row
  }

  /** Replaces the drawn rows; the keyboard stays on the folder or group row it was on. */
  const swap = (rows, first) => {
    const { folder, group, see } = (layer.contains(document.activeElement) && document.activeElement.dataset) || {}
    if (selected().length) {
      // Kept rows must not leave the document even for a moment, so only the others are touched.
      rows = rows.map((row, k) => reuse(layer.children[first + k - from], row))
      const keep = new Set(rows)
      for (const node of [...layer.children]) if (!keep.has(node)) node.remove()
      rows.forEach((row, k) => { if (layer.children[k] !== row) layer.insertBefore(row, layer.children[k] || null) })
    } else layer.replaceChildren(...rows)
    from = first
    if (folder || group) rows.find(row => row.dataset.folder === folder && row.dataset.group === group)?.focus({ preventScroll: true })
    if (see) rows.find(row => row.dataset.path === see)?.querySelector('.hd-see')?.focus({ preventScroll: true })
    return rows
  }

  /** Rows [first, last): a scroll keeps the drawn ones as they are; `force` (new content) draws all. */
  const build = (first, last, force) => {
    const rows = []
    for (let i = first; i < last; i++) rows.push((!force && layer.children[i - from]) || draw(i))
    return rows
  }

  const total = () => { spacer.style.height = `${tall ? tall.before(count) : count * ROW}px` }

  /** Estimate every row for the current width; with `keep`, the row at the top stays where it is. */
  const estimate = keep => {
    const top = keep && tall && count ? tall.at(box.scrollTop) : -1
    const part = top < 0 ? 0 : (box.scrollTop - tall.before(top)) / tall.size(top)
    width = box.clientWidth
    const ch = probe.getBoundingClientRect().width / probe.textContent.length || 7.2
    tall = heightIndex(count, width ? wrap.heights(width, ch) : () => ROW) // hidden: no width yet
    total()
    if (top >= 0) box.scrollTop = tall.before(top) + part * tall.size(top)
  }

  /** Correct the drawn rows' heights, moving the scroll by whatever changed above the top one. */
  const measure = (rows, first) => {
    const top = tall.at(box.scrollTop)
    const was = tall.before(top)
    let changed = false
    for (let k = 0; k < rows.length; k++) {
      const height = rows[k].getBoundingClientRect().height
      if (!height || Math.abs(height - tall.size(first + k)) < 0.5) continue
      tall.set(first + k, height)
      changed = true
    }
    if (!changed) return false
    total()
    layer.style.transform = `translateY(${tall.before(first)}px)`
    const moved = tall.before(top) - was
    if (moved) box.scrollTop += moved
    return true
  }

  const paintWrapped = force => {
    const view = box.clientHeight || 600
    const [first, last] = widen(Math.max(0, tall.at(box.scrollTop) - OVERSCAN), Math.min(count, tall.at(box.scrollTop + view) + 1 + OVERSCAN))
    const key = `${first}:${last}`
    if (!force && key === shown) return
    shown = key
    const made = build(first, last, force)
    layer.style.transform = `translateY(${tall.before(first)}px)`
    const rows = swap(made, first)
    // Rows lower than estimated can leave the view uncovered: draw the ones that now fit.
    if (measure(rows, first) && last < count && tall.at(box.scrollTop + view) >= last) paintWrapped(false)
  }

  const paint = force => {
    if (tall) return paintWrapped(force)
    const [first, last] = widen(Math.max(0, Math.floor(box.scrollTop / ROW) - OVERSCAN),
      Math.min(count, Math.ceil((box.scrollTop + (box.clientHeight || 600)) / ROW) + OVERSCAN))
    const key = `${first}:${last}`
    if (!force && key === shown) return
    shown = key
    const rows = build(first, last, force)
    layer.style.transform = `translateY(${first * ROW}px)`
    swap(rows, first)
  }
  box.addEventListener('scroll', () => draw && paint(false), { passive: true })

  return {
    box,
    set(n, render, wrapped = null) {
      // The same rows again (a selection, a comment): keep what has been measured.
      const same = Boolean(tall && wrapped && wrapped.key === wrap.key && n === count)
      count = n
      draw = render
      wrap = wrapped
      if (wrap) {
        box.classList.add('hd-wrap')
        if (!probe) box.append(probe = el('span', 'hd-probe', '0'.repeat(20)))
        if (!same || box.clientWidth !== width) estimate(same)
      } else {
        box.classList.remove('hd-wrap')
        probe?.remove()
        probe = tall = null
        total()
      }
      paint(true)
    },
    top: () => (tall ? tall.at(box.scrollTop) : Math.floor(box.scrollTop / ROW)),
    /** A test for nodes in a drawn row wholly past the view's top (dir -1) or bottom (1) edge. */
    past(dir) {
      const y = dir < 0 ? box.scrollTop : box.scrollTop + (box.clientHeight || 600) - 1
      const i = (tall ? tall.at(y) : Math.floor(y / ROW)) - from
      // Found once, however many nodes are asked about: the row at the top edge, or the one below the bottom.
      const edge = layer.children[Math.max(0, dir < 0 ? i : i + 1)]
      if (!edge) return () => dir < 0
      const side = dir < 0 ? edge.DOCUMENT_POSITION_PRECEDING : edge.DOCUMENT_POSITION_FOLLOWING
      return node => Boolean(edge.compareDocumentPosition(node) & side)
    },
    scrollToRow(i) {
      box.scrollTop = tall ? tall.before(i) : i * ROW
      if (draw) paint(false)
    },
    repaint: () => draw && paint(true),
    resize() {
      if (!draw) return
      const narrowed = Boolean(tall && box.clientWidth && box.clientWidth !== width)
      if (narrowed) estimate(true)
      paint(narrowed)
    }
  }
}

// ── Plugin ───────────────────────────────────────────────────────────────────

function createController(ctx, host, openPane) {
  const read = atom => atom?.get?.()
  const $visible = host.paneVisibility(PANE)
  const cwdBySession = new Map()
  const histories = new Map() // "connection|profile|session" -> what that session wrote
  const prefs = ctx.storage?.get('prefs', {}) || {}
  const settings = { ...DEFAULTS, ...ctx.storage?.get('settings', {}) }
  if (settings.from !== 'anywhere') settings.from = 'folder' // an older build saved "repo"

  const state = {
    // Saved as "tab": an older build's saved scope must not override the Session default.
    scope: SCOPES.some(s => s[0] === prefs.tab) ? prefs.tab : 'session',
    split: prefs.split === true,
    wrap: prefs.wrap === true,
    context: null, files: [], open: null, text: null, diff: null, failed: false, whole: false, preview: false,
    sel: null, pending: null, draft: '', note: '', sending: false,
    openGroups: new Set(), // groups opened in the pane
    viewed: new Set(), // files opened: only then does one under "Other changes" show its counts
    closed: new Set(), // folders folded in the pane
    partial: false, // the shown diff is a fallback: a viewed mark does not take it
    sig: null // Session scope: path -> what a viewed mark of it would hold
  }
  let ui = null, listSeq = 0, diffSeq = 0, stale = true

  // ── Saved: viewed marks and unsent comments, per session ──
  // One record a session, the last written last: { h: connection|profile, ids, marks, notes, drafts },
  // drafts holding at most one half-typed comment per view.
  // Read on first need, written only when a mark or a comment changes. A chat with no ID yet has one
  // starting "~": nothing is marked or commented there.

  let cache = null
  /** `fresh` reads storage again, so another window's writes are not lost. */
  function records(fresh) {
    if (!cache || (fresh && ctx.storage)) {
      const stored = ctx.storage?.get('sessions', [])
      cache = Array.isArray(stored) ? oneLocal(stored) : []
    }
    return cache
  }
  const holds = (record, s) => record.h === s.h && record.ids.includes(s.id)
  const find = s => (s ? records().find(record => holds(record, s)) : undefined)
  const unsent = record => record.notes.length > 0 || Boolean(record.drafts?.length)

  function persist(list) {
    const saved = [...list]
    const sizes = new Map(saved.map(record => [record, JSON.stringify(record).length]))
    let size = [...sizes.values()].reduce((a, b) => a + b, 0)
    while (saved.length > 1 && (saved.length > MAX_SAVED || size > MAX_SAVED_CHARS)) {
      // Marks go before anyone's unsent comments; the one just written, last, stays.
      const spare = saved.findIndex((record, i) => i < saved.length - 1 && !unsent(record))
      const [out] = saved.splice(Math.max(0, spare), 1)
      size -= sizes.get(out)
    }
    cache = saved
    ctx.storage?.set('sessions', saved)
  }

  function change(s, edit) {
    const list = records(true)
    const record = list.find(r => holds(r, s)) || { h: s.h, ids: [s.id], marks: {}, notes: [] }
    edit(record)
    const rest = list.filter(r => r !== record)
    persist(Object.keys(record.marks).length || unsent(record) ? [...rest, record] : rest)
  }

  /** One session under several ids (compaction): its records become one. */
  function link(h, ids) {
    const hit = record => record.h === h && record.ids.some(id => ids.includes(id))
    const found = records().filter(hit)
    if (!found.length || (found.length === 1 && ids.every(id => found[0].ids.includes(id)))) return
    const list = records(true), mine = list.filter(hit)
    if (!mine.length) return
    persist([...list.filter(r => !hit(r)), mergeRecords(h, mine, ids)])
  }

  const seen = (s, path) => Object.hasOwn(find(s)?.marks || {}, path)

  /** A file found deleted is no longer viewed. */
  function unmark(s, paths) {
    const marks = find(s)?.marks
    const due = marks ? paths.filter(path => Object.hasOwn(marks, path)) : []
    if (!due.length) return
    change(s, record => { for (const path of due) delete record.marks[path] })
    marksChanged()
  }

  /** Both lists show the marks as they now are. Asks nothing. */
  function marksChanged() {
    if (summary) summary = { ...summary }
    for (const fn of [...watchers]) fn()
    ui?.files.repaint()
    renderSeeAll()
  }

  /** A column header's box over these marks. `full`: as many are marked as can be, so a click unmarks. */
  function seenAll(s, paths) {
    const marks = find(s)?.marks || {}
    const count = paths.reduce((n, path) => n + Object.hasOwn(marks, path), 0)
    return {
      pressed: !count ? 'false' : count === paths.length ? 'true' : 'mixed',
      full: count > 0 && count >= Math.min(paths.length, MAX_MARKS)
    }
  }

  /** Marks or unmarks every listed file with one write. Past MAX_MARKS, the first in the list are kept. */
  function toggleAll(s, paths, sigOf) {
    const { full } = seenAll(s, paths)
    change(s, record => {
      const kept = full ? [] : paths.slice(0, MAX_MARKS).map(path => [path, record.marks[path] || sigOf(path)])
      for (const path of paths) delete record.marks[path]
      Object.assign(record.marks, Object.fromEntries(kept))
      const all = Object.keys(record.marks)
      for (const old of all.slice(0, Math.max(0, all.length - MAX_MARKS))) delete record.marks[old]
    })
    marksChanged()
  }

  /** Whether the shown review has somewhere to keep marks and comments. */
  const keeps = () => Boolean(state.context && !state.context.session.id.startsWith('~'))

  const markable = () => state.files.filter(file => !file.path.endsWith('/'))

  function renderSeeAll() {
    if (!ui) return
    const c = state.context
    const paths = keeps() ? markable().map(file => markPath(c, file.path)) : []
    ui.all.hidden = !paths.length
    if (!paths.length) return
    const { pressed, full } = seenAll(c.session, paths)
    const label = allLabel(full)
    ui.seeAll.title = label
    ui.seeAll.setAttribute('aria-label', label)
    ui.seeAll.setAttribute('aria-pressed', pressed)
  }

  function toggleSeen(s, path, sig) {
    change(s, record => {
      if (Object.hasOwn(record.marks, path)) return void delete record.marks[path]
      record.marks[path] = sig
      const paths = Object.keys(record.marks)
      for (const old of paths.slice(0, Math.max(0, paths.length - MAX_MARKS))) delete record.marks[old]
    })
    marksChanged()
  }

  /** Clears the marks of files that changed since. `sigOf`, what is now known, is asked of marked ones only. */
  function verify(s, files, pathOfFile, sigOf) {
    const marks = find(s)?.marks
    if (!marks) return
    const due = []
    for (const file of files) {
      const path = pathOfFile(file)
      if (!Object.hasOwn(marks, path)) continue
      const now = sigOf(file)
      if (compareMark(marks[path], now)) due.push([path, now])
    }
    if (!due.length) return
    let cleared = false
    change(s, record => {
      for (const [path, now] of due) {
        const mark = Object.hasOwn(record.marks, path) && record.marks[path]
        const result = mark ? compareMark(mark, now) : ''
        if (result === 'changed') { delete record.marks[path]; cleared = true }
        else if (result) record.marks[path] = { ...now, ...mark }
      }
    })
    if (cleared) marksChanged()
  }

  /** The git scopes' letter in a mark, and a listed file's counts under it. */
  const SCOPE_KEY = { uncommitted: 'u', branch: 'b', lastCommit: 'c' }
  const countsOf = file => `${file.added}:${file.removed}`
  const markPath = (c, path) => (c.scope === 'session' ? path : `${c.root}/${path}`)
  // A git-only new file is read as its own text until committed, then as git's diff: two keys.
  const diffKey = (c, file) => (c.scope === 'session'
    ? `h${state.whole && !file.isNew ? 'w' : ''}${file.git ? 'g' : ''}${!file.record && file.isNew && file.status === '?' ? 't' : ''}`
    : `h${SCOPE_KEY[c.scope]}`)
  /** A listed file's counts for a mark. 0:0 on an untracked file means git did not count it. */
  const scopeSig = (scope, file) => (file.status === '?' && !file.added && !file.removed ? {} : { [SCOPE_KEY[scope]]: countsOf(file) })

  function sigInPane(file) {
    const c = state.context
    const { path } = file
    const at = markPath(c, path)
    const known = c.scope === 'session' ? state.sig?.(at) : { ...summary?.sig?.(at), ...scopeSig(c.scope, file) }
    return { ...known, ...(state.open === path && state.text && !state.partial && { [diffKey(c, file)]: hashText(state.text) }) }
  }

  /** A diff just read of a marked file: one that differs from the one marked clears the mark. */
  function verifyDiff(c, file, text) {
    verify(c.session, [file], () => markPath(c, file.path), () => ({ [diffKey(c, file)]: hashText(text) }))
  }

  const savePrefs = () => ctx.storage?.set('prefs', { tab: state.scope, split: state.split, wrap: state.wrap })
  const isVisible = () => Boolean(ui && $visible.get() && document.visibilityState !== 'hidden')

  // ── Where is the focused session? ──

  function windowConnection() {
    return read(host.state.connectionId) || null
  }

  function pin(connectionId) {
    // An explicit 'local' is sent only when the window itself is on another machine.
    const win = windowConnection()
    if (!connectionId || (connectionId === 'local' && (!win || win === 'local'))) return {}
    return { connectionId }
  }

  function focused() {
    const sid = read(host.state.focusedSessionId) || null
    const active = read(host.state.activeSessionId) || null
    const stored = read(host.state.focusedStoredSessionId) || null
    const primary = sid ? sid === active : !active || !stored
    const owner = read(host.state.focusedSessionOwner) || null
    let route = null
    if (owner) route = { ...pin(owner.connectionId), ...(owner.profile ? { profile: owner.profile } : {}) }
    else if (primary) {
      const profile = read(host.state.profile)
      route = { ...pin(windowConnection()), ...(profile ? { profile } : {}) }
    }
    return { sid, stored, primary, owner, route, target: stored || sid || 'new' }
  }

  const api = (route, path) => window.hermesDesktop.api({ ...route, path })
  const query = (route, params) => `${route}?${new URLSearchParams(params)}`

  function rememberCwd(sid, cwd) {
    cwdBySession.delete(sid)
    cwdBySession.set(sid, cwd)
    if (cwdBySession.size > 200) cwdBySession.delete(cwdBySession.keys().next().value)
  }

  async function focusedCwd(f) {
    if (f.primary) return read(host.state.cwd) || ''
    if (cwdBySession.has(f.sid)) return cwdBySession.get(f.sid)
    // A tile we have had no session.info for: ask the persisted list, and keep what it finds.
    const other = f.owner?.connectionId && f.owner.connectionId !== (windowConnection() || 'local')
    if (!f.stored || other || !host.listPersistedSessions) return ''
    const page = await host.listPersistedSessions(null, { profile: f.owner?.profile || 'default', limit: 500 })
    const row = page?.sessions?.find(s => s.id === f.stored || s._lineage_root_id === f.stored)
    if (cwdBySession.has(f.sid)) return cwdBySession.get(f.sid) // session.info arrived meanwhile
    const cwd = row?.cwd || ''
    if (f.sid) rememberCwd(f.sid, cwd) // a miss too: tool events must not re-list the sessions
    return cwd
  }

  // ── Session history ──

  const hostKey = route => unlocal(`${route.connectionId || ''}|${route.profile || ''}`)

  function history(route, id) {
    const key = `${hostKey(route)}|${id}`
    let entry = histories.get(key)
    if (!entry) {
      entry = { key, host: hostKey(route), id, ledger: newLedger(), max: 0, loaded: false, busy: null, next: null, roots: new Map(), bases: new Map(), known: new Set() }
      histories.set(key, entry)
    }
    return entry
  }

  /** Reads what is new in the session. */
  function sync(route, id, cwd) {
    const entry = history(route, id)
    return queued(entry, () => pull(route, entry, cwd).then(() => entry))
  }

  /** Newest page first, walking back only until rows already read (all of them the first time). */
  async function pull(route, entry, cwd) {
    // Compaction can give a session a new id: an earlier read of its lineage is carried over.
    const earlier = entry.loaded ? [] : [...histories.values()].filter(e => e.loaded && e.host === entry.host)
    let seen = entry.max, cursor = null, carried = null
    // Rows read of the turn the walk is in. The host scans from each cut row to its turn's end,
    // which is quadratic in a very long turn: that deep, older pages are asked for whole.
    let turn = 0
    const pages = []
    do {
      const params = {
        limit: seen || (earlier.length && !pages.length) ? (pages.length ? 100 : 20) : 500, order: 'latest', include_compacted: true, inline_images: false, ...(turn < 500 ? { tool_preview_chars: 1 } : {}),
        ...(route.profile ? { profile: route.profile } : {}), ...(cursor ? { before_cursor: cursor } : {})
      }
      let reply
      try {
        reply = await api(route, query(`/api/sessions/${encodeURIComponent(entry.id)}/messages`, params))
      } catch (error) {
        if (/\b404\b/.test(String(error?.message || error))) return // nothing saved for a new session yet
        throw error
      }
      const rows = reply.messages || []
      pages.push(rows)
      const user = rows.findIndex(m => m.role === 'user') // the page is oldest first
      turn = user < 0 ? turn + rows.length : user
      cursor = reply.pagination?.has_more ? reply.pagination.next_cursor : null
      carried ||= earlier.find(e => rows.some(m => m.id <= e.max && e.ledger.segments.has(m.session_id)))
      if (carried && !seen) {
        seen = carried.max
        Object.assign(entry, { ledger: carried.ledger, max: carried.max, roots: carried.roots, bases: carried.bases, known: carried.known, forget: carried.forget, git: carried.git, comments: carried.comments || carried.key })
        histories.delete(carried.key)
      }
    } while (cursor && !(seen && pages[pages.length - 1].some(m => m.id <= seen)))
    const rows = pages.reverse().flat()
    applyRows(entry.ledger, rows, cwd)
    entry.max = rows.reduce((max, m) => Math.max(max, m.id || 0), entry.max)
    entry.loaded = true
  }

  // ── Spawned work ──
  // A link is used only when a record states it: a delegate child by its parent_session_id, a
  // kanban card by its session_id or a parent link, a worker by the session its run was given.

  const trees = new Map() // lineage key -> what that session spawned
  const boards = new Map() // "connection|board" -> { sig, rows }
  const hints = new Map() // live session id -> Map(child session id -> goal), from subagent.* events

  function treeFor(key) {
    const tree = trees.get(key) || {
      agents: new Map(), cards: new Map(), index: [], stale: true, gitStale: true, gitRead: false, gitSeen: '', gitCwd: null, repos: [], gitProblems: [],
      turn: -1, due: new Set(), unrelated: new Set(), gone: new Map(), unread: []
    }
    trees.delete(key)
    trees.set(key, tree) // newest last
    if (trees.size > KEEP_SESSIONS) {
      trees.delete(trees.keys().next().value)
      const used = new Set()
      for (const kept of trees.values()) for (const agent of kept.agents.values()) used.add(agent.entry)
      for (const [id, entry] of histories) {
        if (!used.has(entry) && !entry.busy && !trees.has(entry.comments || entry.key)) histories.delete(id)
      }
    }
    return tree
  }

  const profileOf = route => route.profile || 'default'
  const why = error => String(error?.message || error)
  const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

  function agentFor(tree, route, id, label) {
    const key = `${profileOf(route)}|${id}`
    let agent = tree.agents.get(key)
    if (!agent) {
      agent = { key, id, route, label, delegates: new Map(), shared: new Set(), dirty: false, done: false, readDone: false, cwd: null, dirs: new Set() }
      tree.agents.set(key, agent)
    }
    agent.route = route // the window's connection may have changed since
    return agent
  }

  const idsOf = agent => new Set([agent.id, ...(agent.entry?.ledger.segments || [])])

  async function readAgent(agent, problems) {
    agent.dirty = false
    const done = agent.done
    if (agent.cwd === null) {
      try {
        const params = agent.route.profile ? { profile: agent.route.profile } : {}
        agent.cwd = (await api(agent.route, query(`/api/sessions/${encodeURIComponent(agent.id)}`, params)))?.cwd || ''
      } catch {
        agent.cwd = '' // only the folder to check for git is lost
      }
    }
    try {
      agent.entry = await sync(agent.route, agent.id, agent.cwd)
      if (!agent.entry.loaded) problems.push(`${agent.label}: its transcript was not found.`)
      agent.readDone = done
    } catch (error) {
      agent.entry ||= history(agent.route, agent.id)
      agent.dirty = true
      problems.push(`${agent.label}: could not read its transcript: ${why(error)}`)
    }
  }

  /** Delegate children of one agent: search for each goal, keep hits whose parent is that agent. */
  async function findDelegates(agent, problems) {
    const goals = [...agent.entry.ledger.delegations.values()].flat()
    const ids = idsOf(agent)
    const profile = agent.route.profile ? { profile: agent.route.profile } : {}
    const times = (list, goal) => list.filter(one => one === goal).length
    // A subagent that came up under two goals counts for neither: whose it is is not known.
    const short = goal => times([...agent.delegates].filter(([id]) => !agent.shared.has(id)).map(([, own]) => own), goal) < times(goals, goal)
    for (const goal of new Set(goals)) {
      if (agent.delegates.size >= goals.length) break
      if (!short(goal)) continue // found already
      const q = goalPhrase(goal)
      if (!q) continue
      try {
        const reply = await api(agent.route, query('/api/sessions/search', { q, sources: 'subagent', limit: 100, ...profile }))
        for (const hit of reply.results || []) {
          const id = hit.lineage_root || hit.session_id
          if (!id) continue
          if (agent.delegates.has(id)) { // search matched it under another goal's words too
            if (agent.delegates.get(id) !== goal) agent.shared.add(id)
            continue
          }
          let parent = hit.parent_session_id
          // A compacted child's newest segment names the one before it: ask its first segment.
          if (!ids.has(parent) && id !== hit.session_id) {
            parent = (await api(agent.route, query(`/api/sessions/${encodeURIComponent(id)}`, profile)))?.parent_session_id
          }
          if (ids.has(parent)) agent.delegates.set(id, goal)
        }
      } catch (error) {
        problems.push(`${agent.label}: could not search for its subagents: ${why(error)}`)
        return
      }
    }
  }

  /** Every card's row, by board. A board is read again only when its counts moved, or when asked. */
  async function scanBoards(tree, route, force, problems) {
    const kanban = (path, params) => api(route, query(`/api/plugins/kanban/${path}`, params))
    let listed
    try {
      listed = (await kanban('boards', { include_archived: true })).boards || []
    } catch (error) {
      problems.push(`Kanban could not be read, so worker edits may be missing: ${why(error)}`)
      return
    }
    const index = []
    for (const { slug, counts } of listed) {
      const key = `${route.connectionId || ''}|${slug}`
      const sig = JSON.stringify(counts || {})
      let cached = boards.get(key)
      if (force || !cached || cached.sig !== sig) {
        try {
          const reply = Object.values(counts || {}).some(Boolean)
            ? await kanban('board', { board: slug, include_archived: true })
            : { columns: [] }
          // Only what the walk reads is kept: a board's cards carry their whole bodies.
          cached = {
            sig,
            rows: reply.columns.flatMap(column => column.tasks).map(({ id, session_id, status, current_run_id, completed_at }) =>
              ({ id, session_id, status, current_run_id, completed_at }))
          }
          boards.set(key, cached)
        } catch (error) {
          problems.push(`Kanban board ${slug} could not be read: ${why(error)}`)
        }
      }
      if (cached) index.push({ slug, rows: new Map(cached.rows.map(row => [row.id, row])) })
    }
    tree.index = index
  }

  const rowSig = row => (row ? [row.status, row.current_run_id, row.completed_at].join('|') : '')

  async function cardDetail(tree, route, slug, id, row, force) {
    const key = `${slug}/${id}`
    const cached = tree.cards.get(key)
    const due = tree.due.delete(key)
    if (cached && !due && cached.sig === rowSig(row) && !cached.claimed && !(force && !CARD_DONE.has(cached.task.status))) return cached
    let detail
    try {
      detail = await api(route, query(`/api/plugins/kanban/tasks/${encodeURIComponent(id)}`, { board: slug }))
    } catch (error) {
      // Still owed, unless the card is gone: an id already looked into counts as new again.
      if (due && !/\b404\b/.test(why(error))) tree.unrelated.clear()
      throw error
    }
    const admitted = new Map()
    for (const event of detail.events || []) {
      if (event.kind === 'owner_admitted' && event.payload?.session_id) admitted.set(event.run_id, event.payload)
    }
    const workers = [], unknown = []
    for (const run of detail.runs || []) {
      const owner = admitted.get(run.id)
      const sid = owner?.session_id || run.metadata?.worker_session_id
      const profile = profileOfDb(owner?.db) || run.profile
      if (sid && profile) workers.push({ sid, profile, ended: run.ended_at != null })
      else unknown.push(run)
    }
    const { task } = detail
    const next = {
      sig: rowSig(row), task: { id: task.id, status: task.status, assignee: task.assignee, workspace_path: task.workspace_path },
      children: detail.links?.children || [], workers, unknown,
      // Claimed but not yet given a session: look again next time.
      claimed: unknown.some(run => run.ended_at == null)
    }
    tree.cards.set(key, next)
    return next
  }

  /** The cards an agent created (tasks.session_id), and everything linked below them. */
  async function cardsOf(tree, agent, route, seen, force, problems) {
    const ids = idsOf(agent)
    const queue = []
    for (const { slug, rows } of tree.index) {
      for (const row of rows.values()) if (row.session_id && ids.has(row.session_id)) queue.push({ slug, id: row.id, rows })
    }
    const found = []
    while (queue.length) {
      const { slug, id, rows } = queue.shift()
      if (seen.has(`${slug}/${id}`)) continue
      seen.add(`${slug}/${id}`)
      try {
        const card = await cardDetail(tree, route, slug, id, rows.get(id), force)
        found.push(card)
        for (const child of card.children) queue.push({ slug, id: child, rows })
      } catch (error) {
        problems.push(`Kanban card ${id} could not be read, so its edits are missing: ${why(error)}`)
      }
    }
    return found
  }

  /** Every agent reachable from the focused session, with its transcript read as far as needed. */
  async function walk(tree, f, entry, cwd, force, live) {
    const problems = []
    let scan = force || tree.stale
    tree.stale = false
    const root = agentFor(tree, f.route, f.stored, 'This session')
    Object.assign(root, { entry, cwd, root: true })
    for (const [id, goal] of hints.get(f.sid) || []) if (!root.delegates.has(id)) root.delegates.set(id, goal)

    const reached = [], queued = new Set([root.key]), queue = [root], seenCards = new Set()
    const add = agent => {
      if (queued.has(agent.key)) return
      queued.add(agent.key)
      if (queued.size <= MAX_AGENTS) queue.push(agent)
    }
    let boardsRead = false
    const read = new Set([root]), failed = new Map() // each agent is read once a walk, all those waiting together
    while (queue.length) {
      const due = queue.filter(agent => !read.has(agent) && (!agent.entry?.loaded || agent.dirty || (force && !agent.readDone)))
      for (const agent of due) { read.add(agent); failed.set(agent, []) }
      await sixAtATime(due, agent => readAgent(agent, failed.get(agent)), live)
        .catch(error => { tree.stale ||= scan; throw error })
      const agent = queue.shift()
      problems.push(...failed.get(agent) || []) // in walk order, not in the order the replies came
      reached.push(agent)
      if (!settings.spawned) break // only this session, which is first
      const { ledger } = agent.entry
      const spawned = ledger.delegations.size + ledger.cards.size
      if (spawned !== (agent.spawned || 0)) scan = true
      agent.spawned = spawned
      if (scan) await findDelegates(agent, problems)
      for (const [id, goal] of agent.delegates) {
        add(agentFor(tree, agent.route, id, `${agent.root ? 'subagent' : `subagent of ${agent.label}`}: ${clip(goal, 40)}`))
      }
      const missing = [...ledger.delegations.values()].flat().length - agent.delegates.size
      if (missing > 0) problems.push(`${agent.label}: ${missing} delegated task${missing === 1 ? '' : 's'} not found, so those edits are missing.`)

      // Boards are read only when there is a card to look for.
      if (scan && !boardsRead && (ledger.cards.size || tree.cards.size)) {
        boardsRead = true
        await scanBoards(tree, f.route, force, problems)
      }
      for (const card of await cardsOf(tree, agent, f.route, seenCards, force, problems)) {
        const { task } = card
        for (const worker of card.workers) {
          const child = agentFor(tree, { ...f.route, profile: worker.profile }, worker.sid, `${worker.profile} · ${task.id}`)
          child.done = worker.ended
          if (task.workspace_path) child.dirs.add(task.workspace_path)
          add(child)
        }
        for (const run of card.unknown) {
          problems.push(`Card ${task.id}: a run by ${run.profile || 'an unnamed worker'} has no recorded session${run.ended_at == null ? ' yet' : ''}, so its edits cannot be shown.`)
        }
      }
    }
    if (queued.size > MAX_AGENTS) problems.push(`Only ${MAX_AGENTS} of ${queued.size} agents were read.`)
    return { agents: reached, problems }
  }

  // ── Git since the session started ──

  const parentOf = path => path.slice(0, path.lastIndexOf('/')) || '/'

  /** git names a new folder, not its files: list them, leaving a row for what cannot be listed. */
  async function expandFolders(route, root, files, budget) {
    let listed = files
    const tried = new Set()
    for (let dir; budget.left > 0 && (dir = listed.find(file => file.path.endsWith('/') && !tried.has(file.path)));) {
      tried.add(dir.path)
      budget.left--
      try {
        const next = await withFolder({ route }, listed, dir.path, root)
        if (next.length >= listed.length) listed = next
      } catch {
        // Unlistable: the folder keeps its row.
      }
    }
    return listed
  }

  const under = (path, base) => path === base || path.startsWith(`${base.replace(/\/$/, '')}/`)

  /**
   * The session folder's repo, and those inside it that any agent wrote or ran in, with what differs
   * from HEAD as of the session's first message. A repo read before whose folder is gone is named
   * until `dismiss` or its return.
   */
  async function sinceStart(route, entry, cwd, since, dirs, dismiss, live) {
    if (!Number.isFinite(since)) return { repos: [], unread: [], problems: [], home: cwd }
    // With no folder to keep to, any folder a command named would pass for the session's.
    if (!cwd) return { repos: [], unread: [], problems: ['Git information is unavailable: the session folder is unknown.'], home: '' }
    const at = new Date(since * 1000).toISOString()
    const roots = new Set(), problems = [], lost = [] // lost: folders gone, which do not hide the totals
    const rootOf = async dir => {
      try {
        if (!entry.roots.has(dir)) entry.roots.set(dir, (await api(route, query('/api/fs/git-root', { path: dir }))).root || null)
        return entry.roots.get(dir)
      } catch (error) {
        problems.push(`Could not check ${dir} for git: ${why(error)}`)
        return null
      }
    }
    const top = cwd ? await rootOf(cwd) : null
    const home = top || cwd
    const inside = path => !home || under(path, home) || under(path, cwd)
    if (top) roots.add(top)
    const look = [...dirs].filter(dir => dir !== cwd && inside(dir) && !leftOut(`${dir}/`, cwd))
    for (let i = 0; i < look.length; i += 6) {
      if (!live()) throw STOPPED
      for (const root of await Promise.all(look.slice(i, i + 6).map(rootOf))) if (root && inside(root)) roots.add(root)
    }
    for (const root of entry.known) if (inside(root)) roots.add(root)
    if (roots.size > MAX_REPOS) problems.push(`Git checked in ${MAX_REPOS} of ${roots.size} repositories.`)
    const repos = [], budget = { left: MAX_FOLDERS }
    const unread = [...roots].slice(MAX_REPOS) // git has not answered for these, so nothing is concluded there
    for (const root of [...roots].slice(0, MAX_REPOS)) {
      try {
        let base = entry.bases.get(root)
        if (!base) {
          base = await revParse(route, root, `HEAD@{${at}}`)
          if (!base) continue // no commits yet
          entry.bases.set(root, base)
        }
        const list = await api(route, query('/api/git/review/list', { path: root, scope: 'lastTurn', base }))
        if (list.base === null) { // the folder is gone
          if (dismiss) entry.known.delete(root)
          else lost.push(`Folder not found: ${root.slice(root.lastIndexOf('/') + 1)}. Its changes are not shown.`)
          continue
        }
        const files = [...new Map((list.files || []).map(file => {
          const path = unquotePath(file.path)
          return [path, { ...file, path }]
        })).values()]
        // .worktrees holds other checkouts, not files; one an agent worked in is checked as its own repo.
        const own = files.filter(file => !/(^|\/)\.worktrees\//.test(file.path) && !leftOut(`${root}/${file.path}`, cwd))
        repos.push({ root, base, files: await expandFolders(route, root, own, budget) })
        entry.known.add(root)
      } catch (error) {
        unread.push(root)
        problems.push(`Could not read git in ${root}: ${why(error)}`)
      }
    }
    return { repos, unread, problems: [...problems, ...lost], lost: lost.length, home }
  }

  const notFound = error => /\b404: .*File not found(?! on)/.test(why(error))

  /** True if the path is not on disk, false if it is, null if that cannot be told. */
  const gone = async (route, path) => {
    try {
      await api(route, query('/api/fs/stat', { path }))
      return false
    } catch (error) {
      return notFound(error) || null
    }
  }

  /**
   * Looks on disk for the recorded files git does not report, and keeps what it finds in
   * `tree.gone` until asked again: one stat each. git's own files are asked about by the two
   * checks below, so none is asked twice. `edited` dates each answer: a later edit outdates it.
   */
  async function markGone(route, tree, files, cwd, edited, live) {
    const roots = [...tree.repos.map(repo => repo.root), ...tree.unread]
    // The repo a path is in is the deepest one holding it.
    const unread = path => tree.unread.includes(roots.filter(root => under(path, root)).sort((a, b) => b.length - a.length)[0])
    const maybe = listEntries(files, tree.repos, cwd, tree.home)
      .filter(entry => entry.record && !entry.git && !entry.device && isAbsolute(entry.at)
        && (tree.gone.get(entry.at)?.missing || !unread(entry.at))) // a hidden file may be back
      // A recorded delete of a file that was there before is D whatever the disk says.
      .filter(entry => !entry.deleted || entry.record.ops[0].created === true)
      .slice(0, MAX_NEW_CHECKS)
    await sixAtATime(maybe, async ({ at }) => {
      const missing = await gone(route, at)
      if (missing !== null) tree.gone.set(at, { missing, upTo: edited.get(at) || 0 })
    }, live)
  }

  /**
   * A file that is gone and was created in this session is left out, counts and all; one that was
   * there before, or may have been, is D. An edit recorded since the look outdates the answer.
   */
  function withoutGone(entries, found = new Map(), dropped = []) {
    return entries.flatMap(entry => {
      const answer = entry.record && !entry.git && !entry.device && found.get(entry.at)
      const ops = entry.record?.ops
      if (!answer || ops[ops.length - 1].at > answer.upTo) return [entry]
      const created = ops[0].created === true
      if (answer.missing) {
        if (!created) return [{ ...entry, isNew: false, deleted: true, status: 'D' }]
        // Its mark is cleared once a look: one made since is of a file that has come back.
        if (!answer.dropped) dropped.push(entry.path)
        answer.dropped = true
        return []
      }
      // Recorded as deleted, and back on disk.
      return [created && entry.deleted ? { ...entry, isNew: true, deleted: false, status: 'A' } : entry]
    })
  }

  /**
   * The lastTurn list calls every committed path "M". One that removes no lines and has no path at
   * the base is new; one that adds none and is not on disk is deleted. Asked once per git answer,
   * and only when the marks can be seen.
   */
  async function markCommitted(route, repos, edited, live) {
    for (const repo of repos) {
      if (repo.marked) continue
      repo.marked = true
      const maybe = repo.files.filter(file => file.status === 'M' && (!file.removed || !file.added)).slice(0, MAX_NEW_CHECKS)
      await sixAtATime(maybe, async file => {
        try {
          if (!file.removed && !await exists(route, repo.root, `${repo.base}:${file.path}`)) file.status = 'A'
          else if (!file.added && await gone(route, `${repo.root}/${file.path}`)) {
            file.status = 'D'
            file.upTo = edited.get(`${repo.root}/${file.path}`) || 0
          }
        } catch {
          repo.marked = false // stays "edited" and is asked again
        }
      }, live).catch(error => { repo.marked = false; throw error })
      if (repo.marked) repo.checked = true
    }
  }

  /**
   * Marks tracked files whose uncommitted or committed change was on disk before the session began.
   * Only a file that removes lines is asked about: it was there before, so no move put an old time
   * on a new path. One found newer than the session is not asked about again; one found older is
   * asked again when its line counts change, or after `entry.old` is cleared.
   */
  async function markOlder(route, entry, repos, since, edited, live) {
    entry.newer ||= new Set()
    const was = entry.old, old = entry.old = new Map() // rebuilt, so a file that left git's list is forgotten
    const counts = file => `${file.added}:${file.removed}`
    const maybe = repos.flatMap(repo => repo.files.filter(file => file.status === 'M' && file.removed)
      .map(file => ({ file, path: `${repo.root}/${file.path}` })))
      // A recorded edit keeps a file counted whatever its age.
      .filter(({ path }) => !edited.has(path) && !TEMPORARY.test(path) && !HERMES_STORE.test(path)).slice(0, MAX_NEW_CHECKS)
      .filter(({ file, path }) => {
        if (was?.get(path) !== counts(file)) return !entry.newer.has(path)
        old.set(path, counts(file))
        file.older = true
        return false
      })
    await sixAtATime(maybe, async ({ file, path }) => {
      try {
        file.older = (await api(route, query('/api/fs/stat', { path }))).mtimeMs < since * 1000
        if (file.older) old.set(path, counts(file))
        else entry.newer.add(path)
      } catch (error) {
        // Deleted: said here, so markCommitted does not ask again. Otherwise unknown: it stays counted.
        if (!file.added && notFound(error)) file.status = 'D'
      }
    }, live)
  }

  // ── Every file ──

  /** What git reports that no agent's records name, per repo. */
  const unrecorded = (files, repos) =>
    repos.map(repo => ({ ...repo, files: repo.files.filter(file => !files.has(`${repo.root}/${file.path}`)) }))

  /** Listed "M" and adding nothing, before markCommitted has looked: it may be deleted. */
  const uncheckedGone = (checked, status, added) => !checked && status === 'M' && !added

  function gitMap(repos) {
    const git = new Map()
    for (const { root, base, files, checked } of repos) {
      for (const { path, status, upTo, added, removed } of files) git.set(`${root}/${path}`, { root, base, rel: path, status, upTo, untracked: status === '?', n: `${added}:${removed}`, unchecked: uncheckedGone(checked, status, added) })
    }
    return git
  }

  /** Records that cannot say whether a written file existed take that from git, where it has the file. */
  function describeWith(file, git) {
    const d = describeFile(file)
    // Gone since, unless it was written again after git answered.
    if (git?.status === 'D' && !(file.ops[file.ops.length - 1].at > git.upTo)) return { ...d, isNew: false, deleted: true, status: 'D' }
    if (d.status !== 'W' || !git) return d
    const isNew = git.status === '?' || git.status === 'A'
    return { ...d, isNew, status: isNew ? 'A' : 'M' }
  }

  /** A path in a temporary or Hermes folder. A session working there keeps it. */
  const noise = (pattern, path, cwd) => pattern.test(path) && !(pattern.test(`${cwd}/`) && path.startsWith(`${cwd}/`))
  /** Temporary and not asked for: not listed, and nothing is asked about it. */
  const leftOut = (path, cwd) => !settings.temporary && noise(TEMPORARY, path, cwd)

  /** The group a file is listed in instead of being counted, if any. */
  function groupOf(entry, cwd, home) {
    const path = entry.record?.path ?? entry.path
    const other = why => ({ group: 'Other', why })
    if (noise(TEMPORARY, path, cwd)) return other('temporary file')
    const outside = settings.from !== 'anywhere' && home && !entry.device && path.startsWith('/') && !under(path, home) && !under(path, cwd)
    if (outside) return other('outside the session folder')
    if (entry.record) return {}
    if (noise(HERMES_STORE, path, cwd)) return other('Hermes skill or memory store, no recorded edit here')
    return entry.older ? other('last changed before this session') : {}
  }

  /** Every file of the session: what agents recorded, and what only git reports. */
  function listEntries(files, repos, cwd, home, found, dropped) {
    const git = gitMap(repos)
    let entries = [...files.values()].map(file => ({
      path: file.key, device: file.device, record: file,
      ...describeWith(file, !file.device && git.get(file.path)), git: file.device ? null : git.get(file.path)
    }))
    for (const { root, base, checked, files: others } of unrecorded(files, repos)) {
      entries.push(...others.map(file => ({
        ...file, path: `${root}/${file.path}`, since: base.slice(0, 7),
        isNew: file.status === '?' || file.status === 'A', deleted: file.status === 'D',
        git: { root, base, rel: file.path, untracked: file.status === '?', n: countsOf(file), unchecked: uncheckedGone(checked, file.status, file.added) },
        // The host gives 0 for a new file it did not count: binary, over 1 MB, or inside a new folder.
        unsure: file.status === '?' && !file.added && !file.removed
      })))
    }
    for (const entry of entries) entry.at = entry.record?.path ?? entry.path
    entries = withoutGone(entries, found, dropped)
    for (const entry of entries) Object.assign(entry, groupOf(entry, cwd, home))
    return entries.filter(entry => !leftOut(entry.at, cwd))
  }

  function modelOf(walked, cwd, tree, session, home = cwd) {
    const { repos = [], gitProblems = [], lost = 0, gitRead, gone: found } = tree
    const files = mergeFiles(walked.agents)
    const dropped = []
    const entries = listEntries(files, repos, cwd, home, found, dropped)
    // Before git has answered, or with anything unread, files are missing: then there is no total.
    // A folder that is gone has nothing left to read: the total stays, marked as leaving it out.
    let totals = gitRead && !walked.problems.length && gitProblems.length === lost ? totalsOf(entries) : null
    if (totals && lost) totals.why = [totals.why, 'Changes in a folder not found are left out.'].filter(Boolean).join(' ')
    const items = entries.map(e => ({
      path: e.path, at: e.at, device: e.device, since: e.since, group: e.group, why: e.why,
      ...statusMark(e), added: e.added, removed: e.removed, unsure: e.unsure
    })).sort((a, b) => byName(a.path, b.path))
    const ran = walked.agents.reduce((n, agent) => n + agent.entry.ledger.ran.size, 0)
    const problems = [...walked.problems, ...gitProblems]
    // For the pane only: the Files list shows real read failures, not this standing limit.
    const unlisted = ran ? `${ran} terminal run${ran === 1 ? '' : 's'}: file changes outside git not listed` : ''
    let byPath = null // built when a mark is made
    const sigOf = e => {
      const answer = e.record && found?.get(e.at)
      return {
        ...(e.record && { r: e.record.ops[e.record.ops.length - 1].at }),
        // "-": its repo was read and does not list it. An untracked 0:0 is not a count.
        ...(!e.device && (e.git ? !(e.git.untracked && e.git.n === '0:0') && { g: e.git.n } : repos.some(repo => under(e.at, repo.root)) && { g: '-' })),
        ...(e.deleted ? { x: 1 } : ((e.git && !e.git.unchecked) || answer?.missing === false) && { x: 0 })
      }
    }
    const sig = path => {
      byPath ||= new Map(entries.map(e => [e.path, e]))
      return byPath.has(path) ? sigOf(byPath.get(path)) : undefined
    }
    unmark(session, dropped)
    verify(session, entries, e => e.path, sigOf)
    return { entries, items, problems, unlisted, totals, session, sig, text: JSON.stringify([items, totals]) }
  }

  /**
   * Walks the focused session and all it spawned and brings the tree's git answer up to date.
   * `partial` gets the walk before git is asked again.
   */
  async function gather(tree, f, cwd, entry, { force, dismiss, turn, partial, live }) {
    const before = tree.turn
    const turnEnded = tree.turn !== turn, firstPass = tree.turn < 0
    tree.turn = turn
    const { forget } = entry
    if (forget) entry.known.clear()
    entry.forget = false
    // Cut short: the turn and the forgetting are still owed, as is the step that was cut.
    const owed = error => {
      tree.turn = before
      entry.forget ||= forget
      throw error
    }
    const walked = await walk(tree, f, entry, cwd, force, live).catch(owed)
    const dirs = new Set([cwd])
    for (const agent of walked.agents) {
      const { ledger } = agent.entry
      for (const dir of [agent.cwd, ...agent.dirs, ...ledger.workdirs]) dirs.add(dir)
      for (const file of ledger.files.values()) if (!file.device && file.path.startsWith('/')) dirs.add(parentOf(file.path))
    }
    dirs.delete('')
    dirs.delete(null)
    const userHome = homeOf(cwd) // the host expands "~" too
    if (userHome) for (const dir of [...dirs]) if (/^~(\/|$)/.test(dir)) { dirs.delete(dir); dirs.add(userHome + dir.slice(1)) }
    // git is asked on a first look, a session switch, a change of working folder or a request, and
    // when a turn that wrote or ran something ends. Not on each tool call.
    const seen = JSON.stringify([[...dirs].sort(), walked.agents.map(a => a.entry.ledger.ran.size + a.entry.ledger.seen.size)])
    if (force) entry.roots.clear() // a folder may be a repo by now
    // The latest recorded edit of each file before git is asked: a later one outdates its "deleted".
    const edited = new Map()
    for (const agent of walked.agents) {
      for (const { path, device, ops } of agent.entry.ledger.files.values()) {
        if (!device) edited.set(path, Math.max(edited.get(path) || 0, ops[ops.length - 1].at))
      }
    }
    const since = Number.isFinite(entry.ledger.since) ? entry.ledger.since : Math.min(...walked.agents.map(a => a.entry.ledger.since))
    const readGit = async () => {
      const git = await sinceStart(f.route, entry, cwd, since, dirs, dismiss, live)
      tree.gitSeen = git.problems.some(p => p.startsWith('Could not')) ? '' : seen // a failed read is retried
      if (force) entry.old = null // Refresh or opening the list: ask every age again
      for (const { root, files } of git.repos) for (const file of files) file.upTo = edited.get(`${root}/${file.path}`) || 0
      tree.repos = git.repos
      tree.unread = git.unread
      tree.reads = (tree.reads || 0) + 1
      tree.home = git.home
      tree.gitProblems = git.problems
      tree.lost = git.lost || 0
      tree.gitRead = true
    }
    if (force || forget || tree.gitStale || cwd !== tree.gitCwd || (turnEnded && seen !== tree.gitSeen)) {
      if (cwd !== tree.gitCwd) tree.home = cwd
      tree.gitCwd = cwd
      partial(walked)
      tree.gitStale = false
      await readGit()
        .then(() => markOlder(f.route, entry, tree.repos, since, edited, live))
        .catch(error => { tree.gitStale = true; owed(error) })
    }
    if (force || listOpen || wantsPane()) await markCommitted(f.route, tree.repos, edited, live).catch(owed)
    // The disk is looked at when the list is opened or refreshed, when the pane first shows the
    // session, and when a turn that wrote or ran something ends.
    const work = walked.agents.reduce((n, agent) => n + agent.entry.ledger.ran.size + agent.entry.ledger.seen.size, 0)
    if (firstPass) tree.work = work
    if (force || (turnEnded && work !== tree.work) || (wantsPane() && !tree.looked)) {
      const looked = tree.work
      tree.looked = true
      tree.work = work
      partial(walked, true) // the git answer does not wait for the disk
      await markGone(f.route, tree, mergeFiles(walked.agents), cwd, edited, live)
        .catch(error => { tree.looked = false; tree.work = looked; owed(error) })
    }
    return walked
  }

  // ── Session scope ──

  /** Session scope in the pane: one model, drawn. */
  async function paint(f, cwd, entry, model, last, stamp) {
    const key = entry.comments || entry.key
    if (state.context?.key !== key || state.context.scope !== 'session') {
      // A file picked from the composer list stays open: it was chosen for this session.
      if (state.context && state.context.key !== key) state.open = state.picked || null
      resetDiff()
    }
    state.picked = null
    const drawn = `${JSON.stringify([stamp, cwd])}${model.text}`
    const before = state.context
    state.context = { key, view: 'session', session: model.session, cwd, route: f.route, scope: 'session', stored: f.stored, drawn, ui }
    state.files = model.entries
    state.sig = model.sig
    const count = model.items.filter(item => !item.group).length
    const line = model.items.length ? `${count} file${count === 1 ? '' : 's'}.` : 'No files edited or created.'
    state.totals = model.totals && { line, ...model.totals }
    const note = [line, ...model.problems, model.unlisted].filter(Boolean).join('\n')
    // Nothing read since it was drawn: no redraw, and the open file is not read again.
    if (before?.drawn === drawn && before.key === key && before.ui === ui && state.note === note && (!state.open || state.diff)) return
    state.note = note
    if (last && state.open && !state.files.some(file => file.path === state.open)) { state.open = null; resetDiff() }
    renderAll()
    if (last && state.open) await loadDiff()
  }

  /** The current file as all-added lines, or a note saying why it cannot be shown. */
  async function currentContent(c, path, owner, t = '+') {
    const route = owner?.route || c.route
    const reply = await api(route, query('/api/fs/read-text', {
      path, session_id: owner?.id || c.stored, ...(route.profile ? { profile: route.profile } : {})
    }))
    if (reply.byteSize > MAX_NEW_BYTES || reply.truncated) return { blank: `Too large to show (${(reply.byteSize / MAX_NEW_BYTES).toFixed(1)} MB).` }
    if (reply.binary) return { blank: 'Binary file.' }
    const lines = block(textLines(reply.text || ''), t)
    return lines.length ? { lines } : { blank: 'Empty file.' }
  }

  async function gitLines(c, git) {
    const reply = await api(c.route, git.untracked
      ? query('/api/git/file-diff', { path: git.root, file: git.rel })
      : query('/api/git/review/diff', { path: git.root, file: git.rel, scope: 'lastTurn', base: git.base }))
    const text = reply.diff || ''
    if (text.length > MAX_NEW_BYTES) return { lines: [], blank: `Too large to show (${(text.length / MAX_NEW_BYTES).toFixed(1)} MB).` }
    const parsed = parseDiff(text, NEW_SHOWN_CHARS)
    return { lines: parsed.lines, blank: parsed.binary ? 'Binary file.' : parsed.lines.length ? '' : 'No text changes.' }
  }

  async function sessionDiff(c, file) {
    if (state.whole && !file.isNew && canWhole(c, file)) {
      if (file.record?.device) return { lines: [], blank: `On ${file.record.device}, another machine: its content cannot be read.` }
      return { lines: [], ...await currentContent(c, file.path, file.record?.owner, ' ') }
    }
    if (!file.record) {
      if (file.added + file.removed > MAX_CHANGED_LINES) return { lines: [], blank: `Too large to show (${file.added + file.removed} changed lines).` }
      // A file listed inside a new folder has no git row of its own to diff.
      if (file.isNew && file.status === '?') return { lines: [], ...await currentContent(c, file.path) }
      return gitLines(c, file.git)
    }
    const { record } = file
    if (file.isNew) {
      let reason = record.device ? `On ${record.device}, another machine` : ''
      if (!reason && !record.path.startsWith('/')) reason = 'The full path is unknown'
      if (!reason) {
        try {
          const current = await currentContent(c, record.path, record.owner)
          return { lines: [], ...current }
        } catch (error) {
          reason = `Cannot read the file now (${why(error)})`
        }
      }
      return { lines: [note(`${reason}: showing what the session recorded`), ...recordedDiff(record)], partial: true }
    }
    let partial = false
    let lines = recordedDiff(record)
    if (record.device) lines.unshift(note(`On ${record.device}, another machine`))
    if (file.git) {
      let section = [note(`git: all changes since ${file.git.base.slice(0, 7)} (session start), not all of them necessarily this session's`)]
      try {
        const git = await gitLines(c, file.git)
        section = section.concat(git.lines.map(line => ({ ...line, e: 'git' })))
        if (git.blank) section.push(note(git.blank))
      } catch (error) {
        partial = true
        section.push(note(`could not read it: ${why(error)}`))
      }
      // With no recorded diff at all, git's is the only diff there is: it goes first.
      lines = record.ops.every(op => !op.diff && !op.fragment) ? section.concat(lines) : lines.concat(section)
    }
    return { lines, blank: record.ops.length ? 'No text changes recorded.' : '', partial }
  }

  async function loadSessionDiff(c, file) {
    const seq = ++diffSeq
    try {
      const { lines, blank = '', partial = false } = await sessionDiff(c, file)
      if (seq !== diffSeq) return
      const text = JSON.stringify([blank, lines])
      state.partial = partial
      if (!partial) verifyDiff(c, file, text)
      if (text === state.text) return
      state.text = text
      const plain = state.whole && !partial && canWhole(c, file)
      state.diff = { lines, blank, plain, binary: false, cap: NEW_SHOWN_CHARS, max: lines.reduce((max, l) => Math.max(max, Math.min(l.s.length, NEW_SHOWN_CHARS)), 0) }
      state.sel = null
      renderDiff(false)
    } catch (error) {
      if (seq === diffSeq) diffFailed(file, error)
    }
  }

  function diffFailed(file, error) {
    resetDiff()
    state.failed = true
    state.note = `Could not read ${file.path}: ${error?.message || error}`
    renderStatus()
    renderDiff(false)
  }

  // ── Last commit ──

  const revisions = new Map() // "connection|root|sha~1[:path]" -> does it exist; pinned to a sha, so it keeps

  const revParse = async (route, root, ref) =>
    (await api(route, query('/api/git/review/rev-parse', { path: root, ref }))).sha

  async function exists(route, root, rev) {
    const key = `${route.connectionId || ''}|${root}|${rev}`
    if (!revisions.has(key)) {
      const found = Boolean(await revParse(route, root, rev))
      if (revisions.size >= 2000) revisions.clear()
      revisions.set(key, found)
      return found
    }
    return revisions.get(key)
  }

  /** HEAD against its first parent, as shas so a commit made meanwhile cannot mix two. */
  async function headCommit(route, root) {
    const sha = await revParse(route, root, 'HEAD')
    if (!sha) return null
    const first = !await exists(route, root, `${sha}~1`)
    return { sha, first, base: `${first ? EMPTY_TREE[sha.length] : `${sha}~1`}..${sha}` }
  }

  /** The list calls every file "M". A new one removes no lines and has no path in the parent. */
  async function markNew(c, files, live) {
    const added = new Set(c.first ? files : [])
    const maybe = c.first ? [] : files.filter(file => !file.removed).slice(0, MAX_NEW_CHECKS)
    await sixAtATime(maybe, async file => {
      if (!await exists(c.route, c.root, `${c.sha}~1:${file.path}`)) added.add(file)
    }, live)
    return files.map(file => (added.has(file) ? { ...file, status: 'A', isNew: true } : file))
  }

  // ── Loading ──

  async function refresh() {
    if (!isVisible()) { stale = true; return }
    stale = false
    const seq = ++listSeq
    const scope = state.scope
    if (scope === 'session') {
      if (state.context?.scope !== 'session') {
        resetDiff()
        state.files = []
        state.note = 'Loading…'
        renderAll()
      }
      return check() // shared with the Files button: one read for both
    }
    state.note = 'Loading…'
    renderStatus()
    try {
      const f = focused()
      if (!f.route) return fail(seq, 'Cannot tell which machine this session runs on.')
      const cwd = await focusedCwd(f)
      if (seq !== listSeq) return
      if (!cwd) return fail(seq, 'The focused session has no working folder.')
      const { root } = await api(f.route, query('/api/fs/git-root', { path: cwd }))
      if (seq !== listSeq) return
      if (!root) return fail(seq, `Not a git repository: ${cwd}`)
      const session = { h: hostKey(f.route), id: f.stored || `~${f.sid || ''}` }
      const key = unlocal(`${f.route.connectionId || ''}|${root}`)
      const commit = scope === 'lastCommit' ? await headCommit(f.route, root) : null
      if (seq !== listSeq) return
      const base = commit ? commit.base : null
      if (state.context?.key !== key || state.context.scope !== scope) {
        if (state.context?.key !== key) state.open = null
        resetDiff()
        state.files = []
      }
      state.context = { key, view: key, session, root, cwd, route: f.route, stored: f.stored, scope, base, sha: commit?.sha, first: commit?.first }
      if (scope === 'lastCommit' && !commit) return fail(seq, 'No commits yet.', true)
      const list = await api(f.route, query('/api/git/review/list', { path: root, scope: apiScope(scope), ...(base ? { base } : {}) }))
      if (seq !== listSeq) return
      // Last commit borrows the lastTurn route, which also lists untracked files.
      const listed = (list.files || []).filter(file => !commit || file.status !== '?')
      // An untracked file can arrive twice, quoted and plain; keep one row per real path.
      let files = [...new Map(listed.map(file => {
        const path = unquotePath(file.path)
        return [path, { ...file, path }]
      })).values()]
      // A file opened from inside a new folder: list that chain again so it stays open.
      for (let dir; state.open && !files.some(f => f.path === state.open)
        && (dir = files.find(f => f.path.endsWith('/') && state.open.startsWith(f.path)));) {
        files = await withFolder(state.context, files, dir.path)
        if (seq !== listSeq) return
      }
      if (commit) {
        files = await markNew(state.context, files, () => seq === listSeq && isVisible())
        if (seq !== listSeq) return
      }
      state.files = files
      verify(session, files, file => `${root}/${file.path}`, file => scopeSig(scope, file))
      state.note = state.files.length
        ? baseNote()
        : scope === 'branch' && !list.base ? 'No base branch found.'
          : commit ? `Commit ${commit.sha.slice(0, 7)} changes no files.` : 'No changes.'
      if (state.open && !files.some(file => file.path === state.open)) { state.open = null; resetDiff() }
      renderAll()
      if (state.open) await loadDiff()
    } catch (error) {
      if (error === STOPPED) { // hidden or left: read again when shown
        if (seq === listSeq) stale = true
        return
      }
      fail(seq, `Could not read the repository: ${error?.message || error}`)
    }
  }

  function fail(seq, message, keepContext) {
    if (seq !== listSeq) return
    if (!keepContext) state.context = null
    state.files = []
    state.open = null
    resetDiff()
    state.note = message
    renderAll()
  }

  function baseNote() {
    const { scope, sha, first } = state.context || {}
    if (scope === 'lastCommit') {
      const id = sha.slice(0, 7)
      if (first) return `Commit ${id} has no parent here (first commit, or a shallow clone): every file is new.`
      const unchecked = state.files.filter(file => !file.removed).length > MAX_NEW_CHECKS
      return `Commit ${id} against the one before it. Uncommitted changes are not shown.`
        + (unchecked ? ` New files are marked only among the first ${MAX_NEW_CHECKS}.` : '')
    }
    return scope === 'session' ? state.note : ''
  }

  const apiScope = scope => (scope === 'lastCommit' ? 'lastTurn' : scope)

  function resetDiff() {
    diffSeq++
    state.text = state.diff = state.sel = null
    state.failed = false
  }

  async function loadDiff() {
    const c = state.context
    const file = state.files.find(entry => entry.path === state.open)
    if (!c || !file || !isVisible()) return
    if (c.scope === 'session') return loadSessionDiff(c, file)
    const seq = ++diffSeq
    const untracked = file.status === '?'
    const whole = c.scope === 'uncommitted' || untracked
    const params = whole
      ? { path: c.root, file: file.path }
      : { path: c.root, file: file.path, scope: apiScope(c.scope), ...(c.base ? { base: c.base } : {}) }
    try {
      if (state.whole && !isAdded(file) && canWhole(c, file)) {
        const content = await currentContent(c, `${c.root}/${file.path}`)
        if (seq !== diffSeq) return
        // Not a diff: a viewed mark neither takes it nor is checked against it.
        state.partial = true
        const text = JSON.stringify(content)
        if (text === state.text) return
        state.text = text
        const lines = content.lines || []
        state.diff = { lines, blank: content.blank || '', plain: true, binary: false, cap: NEW_SHOWN_CHARS, max: lines.reduce((max, l) => Math.max(max, Math.min(l.s.length, NEW_SHOWN_CHARS)), 0) }
        state.sel = null
        return renderDiff(false)
      }
      // The host sends a diff whole, so size is checked before it is asked for.
      const lines = file.added + file.removed
      if (lines > MAX_CHANGED_LINES) return showNote(`Too large to show (${lines} changed lines).`)
      // Not for a commit: the working file may have changed or be gone since.
      if (c.scope !== 'lastCommit' && (untracked || file.status === 'A')) {
        const { size } = await api(c.route, query('/api/fs/stat', { path: `${c.root}/${file.path}` }))
        if (seq !== diffSeq) return
        if (size > MAX_NEW_BYTES) return showNote(`Too large to show (${(size / MAX_NEW_BYTES).toFixed(1)} MB).`)
      }
      const reply = await api(c.route, query(whole ? '/api/git/file-diff' : '/api/git/review/diff', params))
      if (seq !== diffSeq) return
      const text = reply.diff || ''
      if (file.isNew && text.length > MAX_NEW_BYTES) return showNote(`Too large to show (${(text.length / MAX_NEW_BYTES).toFixed(1)} MB).`)
      state.partial = false
      verifyDiff(c, file, text)
      if (text === state.text) return
      state.text = text
      state.diff = parseDiff(text, untracked || file.isNew ? NEW_SHOWN_CHARS : SHOWN_CHARS)
      if (file.isNew && text) state.diff.blank = 'Empty file.'
      // git gives an all-add diff: no text at all means it skipped the file, a header alone is empty.
      if (untracked) state.diff.blank = text ? 'Empty file.' : 'Nothing to show. Git may be ignoring this file.'
      // A new file's diff already holds all of it: the same lines, drawn without the diff marks.
      state.diff.plain = state.whole && canWhole(c, file)
      state.sel = null
      renderDiff(false)
    } catch (error) {
      if (seq === diffSeq) diffFailed(file, error)
    }
  }

  function showNote(blank) {
    state.text = state.sel = null
    state.diff = { lines: [], max: 0, binary: false, blank }
    renderDiff(false)
  }

  async function openFile(path) {
    if (path.endsWith('/') && state.context?.scope === 'session') {
      state.note = `Nothing in ${path} can be listed.`
      return renderStatus()
    }
    if (path.endsWith('/')) return expandFolder(path)
    state.viewed.add(path)
    if (state.open !== path) { state.open = path; state.whole = state.preview = false; resetDiff() }
    state.note = baseNote()
    renderStatus()
    ui?.files.repaint()
    renderMode()
    renderDiff(true)
    await loadDiff()
  }

  /** git reports a new folder as one "dir/" row; this returns `files` with that row listed. */
  async function withFolder(c, files, path, root = c.root) {
    const listing = await api(c.route, query('/api/fs/list', { path: `${root}/${path.slice(0, -1)}` }))
    if (listing.error) throw new Error(listing.error)
    const children = listing.entries
      .filter(entry => !(entry.isDirectory && SKIP_DIRS.has(entry.name)))
      .map(entry => ({ path: `${path}${entry.name}${entry.isDirectory ? '/' : ''}`, status: '?', added: 0, removed: 0 }))
    return files.flatMap(file => (file.path === path ? children : [file]))
  }

  async function expandFolder(path) {
    const seq = listSeq
    try {
      const files = await withFolder(state.context, state.files, path)
      if (seq !== listSeq) return
      // The host's listing leaves out build, dist, venv and similar: keep the row and say so.
      if (!files.length) {
        state.note = `Nothing in ${path} can be listed.`
        return renderStatus()
      }
      state.files = files
      renderAll()
    } catch (error) {
      state.note = `Could not list ${path}: ${error?.message || error}`
      renderStatus()
    }
  }

  // ── Comments ──

  const bucket = () => (state.context && find(state.context.session)?.notes.filter(c => c.view === state.context.view)) || []

  /** The line a selection starts from: with Shift on the same side, the one it started from before. */
  const anchorOf = (index, side, extend) => (extend && state.sel && state.sel.side === side ? state.sel.a : index)

  function select(index, side, extend) {
    const line = state.diff?.lines[index]
    if (!line || line.t === '@') return
    state.sel = { a: anchorOf(index, side, extend), b: index, side }
    propose()
  }

  /** The selection is final: show the editor for it. Focusing it would drop highlighted text. */
  function propose(focus = true) {
    restoreDraft() // first: text typed in another view is put away, never carried to these lines
    if (!keeps()) {
      state.sel = null
      return ui.diff.repaint()
    }
    const picked = pickLines(state.diff.lines, state.sel)
    const edit = picked[0]?.l.e
    const where = edit === 'git' ? 'git since session start, ' : edit ? `edit ${edit}, ` : ''
    state.pending = {
      key: state.context.key,
      view: state.context.view,
      session: state.context.session,
      file: state.open,
      scope: [SCOPES.find(s => s[0] === state.context.scope)[1], state.context.sha?.slice(0, 7)].filter(Boolean).join(' '),
      label: where + rangeLabel(picked, state.sel.side),
      quote: picked.map(p => `${p.l.t}${shownText(p.l.s, state.diff.cap)}`), // only what could be seen
      marks: picked.map(p => markOf(p.l))
    }
    ui.diff.repaint()
    renderComments()
    if (focus) ui.input.focus()
  }

  // With the text: a comment never marks a line that now says something else. A long line, which may
  // be shown cut, goes in as a fingerprint of all of it, so what was not seen is not saved.
  const markText = s => (s.length > SHOWN_CHARS ? `#${hashText(s)}` : s)
  const markOf = line => `${line.t}:${line.o}:${line.n}:${line.e || 1}:${markText(line.s)}`
  // Older comments saved a long line in full.
  const asMarked = mark => (mark.length > SHOWN_CHARS ? mark.replace(/^((?:[^:]*:){4})(.*)$/s, (_, at, s) => at + markText(s)) : mark)

  /** What is saved of the comment being made. */
  // eslint-disable-next-line no-unused-vars -- named only to leave them out of what is saved
  const savedForm = ({ key, session, ...comment }, note) => ({ ...comment, note })
  const tooMuch = (session, comment) => {
    const record = find(session)
    const others = (record?.drafts || []).filter(draft => draft.view !== comment.view)
    if (JSON.stringify([...(record?.notes || []), ...others, comment]).length <= MAX_NOTE_CHARS) return false
    state.note = 'Too much unsent comment text to keep. Add the comments to the composer first.'
    renderStatus()
    return true
  }

  const draftOf = (session, view) => find(session)?.drafts?.find(draft => draft.view === view)

  /** Replaces one view's draft; the other views' drafts stay. */
  function setDraft(record, view, draft) {
    const drafts = (record.drafts || []).filter(other => other.view !== view)
    if (draft) drafts.push(draft)
    if (drafts.length) record.drafts = drafts
    else delete record.drafts
  }

  const draftKey = (session, view) => `${session.h}|${session.id}|${view}`
  const unkept = new Map() // half-typed comments too big to save, held while the app runs

  /** The half-typed comment, saved when its box or view is left or the app closes, not as it is typed. */
  function saveDraft() {
    if (!state.pending || !ui) return
    const { session, view } = state.pending
    const draft = ui.input.value.trim() ? savedForm(state.pending, ui.input.value) : undefined
    unkept.delete(draftKey(session, view))
    if (JSON.stringify(draftOf(session, view)) === JSON.stringify(draft)) return
    if (draft && tooMuch(session, draft)) return void unkept.set(draftKey(session, view), draft)
    change(session, record => setDraft(record, view, draft))
  }

  /** A repo's key is shared by its sessions and profiles; the Session scope's is the session itself. */
  const belongs = (pending, c) => pending.key === c.key && pending.session.h === c.session.h
    && (c.scope === 'session' || pending.session.id === c.session.id)

  /** The box holds this view's half-typed comment only: another's is saved, and this one's put back. */
  function restoreDraft() {
    const c = state.context
    if (!c) return
    const held = state.pending
    if (held) {
      if (belongs(held, c)) return
      saveDraft()
      state.pending = null
      ui.input.value = ''
    }
    if (ui.input.value) return
    const draft = unkept.get(draftKey(c.session, c.view)) || draftOf(c.session, c.view)
    if (!draft) return
    const { note, ...pending } = draft
    state.pending = { ...pending, key: c.key, session: c.session }
    ui.input.value = note
  }

  const dropDraft = () => {
    if (!state.pending) return
    const { session, view } = state.pending
    unkept.delete(draftKey(session, view))
    if (draftOf(session, view)) change(session, record => setDraft(record, view))
  }

  function addComment() {
    const note = ui.input.value.trim()
    if (!note || !state.pending) return
    const { session } = state.pending
    const comment = { ...savedForm(state.pending, note), id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }
    if (tooMuch(session, comment)) return
    change(session, record => { record.notes.push(comment); setDraft(record, comment.view) })
    unkept.delete(draftKey(session, comment.view))
    cancelComment()
  }

  const dropComments = (session, ids) => change(session, record => { record.notes = record.notes.filter(c => !ids.has(c.id)) })

  function cancelComment() {
    ui?.dropDrag() // Esc or Ctrl+Enter with the button still held
    dropDraft()
    state.pending = state.sel = null
    if (ui) ui.input.value = ''
    renderDiff(false)
    renderComments()
  }

  async function send() {
    const list = [...bucket()]
    const insert = host.composer?.insertText
    if (!list.length || !insert || state.sending) return
    const { session } = state.context
    // The review of the last session stays up while the next one loads.
    const f = focused()
    if (!f.route || session.h !== hostKey(f.route) || session.id !== (f.stored || `~${f.sid || ''}`)) {
      state.note = 'These comments are from another session. Comments kept.'
      return renderStatus()
    }
    state.sending = true
    renderComments()
    let ok
    try {
      ok = await host.composer.insertText(f.target, formatMessage(list))
    } catch {
      ok = false
    }
    state.sending = false
    if (ok === true) dropComments(session, new Set(list.map(c => c.id)))
    state.note = ok === true ? 'Added to the composer. Not sent.' : 'The composer did not take the text. Comments kept.'
    renderStatus()
    renderDiff(false)
    renderComments()
  }

  // ── Rendering ──

  function renderStatus() {
    if (!ui) return
    const totals = state.totals
    // The totals sit on the count line; any other message replaces both.
    if (totals && state.context?.scope === 'session' && state.note.startsWith(totals.line)) {
      const span = el('span', 'hd-totals')
      span.append(el('span', 'hd-plus', `+${totals.added}`), ' ', el('span', 'hd-minus', `−${totals.removed}`))
      if (totals.why) {
        span.append(' ?')
        span.title = totals.why
      }
      ui.status.replaceChildren(totals.line, ' ', span, state.note.slice(totals.line.length))
    } else ui.status.textContent = state.note
    ui.status.hidden = !state.note
  }

  // Its diff is all added lines. Only Session and Last commit set isNew.
  const isAdded = file => Boolean(file.isNew) || file.status === '?' || file.status === 'A'

  /** Whether the file can be read whole. A commit's changed file cannot: only the working copy is readable. */
  const canWhole = (c, file) => !file.deleted && file.status !== 'D' && !file.path.endsWith('/')
    && (c.scope !== 'lastCommit' || isAdded(file))
  const modeOf = () => (state.preview ? 'preview' : state.whole ? 'whole' : 'diff')

  /** Diff, whole file, or rendered Markdown. */
  function renderMode() {
    if (!ui) return
    const file = state.context && state.files.find(entry => entry.path === state.open)
    ui.mode.hidden = !file || !canWhole(state.context, file)
    for (const [id, node] of ui.modes) {
      node.setAttribute('aria-pressed', String(modeOf() === id))
      if (id === 'preview') node.hidden = !SDK.MessageTextContent || !MARKDOWN.test(file?.path || '')
    }
  }

  // The rendered Markdown is the app's own component, so the pane draws it beside this DOM.
  let preview = null
  const previewWatchers = new Set()
  function renderPreview() {
    // Only the file itself: recorded edits shown in its place keep their note and their diff.
    const file = state.preview && state.diff?.plain && state.diff.lines.length && state.files.find(entry => entry.path === state.open)
    const text = file && MARKDOWN.test(file.path) ? previewText(state.diff.lines) : null
    ui?.root.classList.toggle('hd-previewing', text !== null)
    if (text === preview) return
    preview = text
    for (const fn of previewWatchers) fn()
  }
  const watchPreview = fn => {
    previewWatchers.add(fn)
    return () => previewWatchers.delete(fn)
  }
  const isSplit = () => state.split && !state.diff?.plain

  function renderViews() {
    for (const [split, node] of ui.views) node.setAttribute('aria-pressed', String(state.split === split))
    ui.wrap.setAttribute('aria-pressed', String(state.wrap))
  }

  function renderAll() {
    if (!ui) return
    for (const [id, node] of ui.scopes) node.setAttribute('aria-pressed', String(state.scope === id))
    renderViews()
    renderStatus()
    renderMode()
    // Session files know where they are; the git scopes hold paths relative to their one repo.
    const root = state.context?.scope === 'session' ? '' : state.context?.root
    const files = root ? state.files.map(file => ({ ...file, at: `${root}/${file.path}` })) : state.files
    const rows = groupRows(files, state.openGroups, state.closed, state.context?.cwd)
    const widths = columnWidths(files)
    for (const [name, width] of Object.entries(widths)) ui.files.box.style.setProperty(name, width)
    ui.files.set(rows.length, i => {
      const file = rows[i]
      if (file.toggle) {
        const toggle = el('div', 'hd-row hd-group hd-grouprow')
        toggle.append(el('span', 'hd-label', groupName(file.toggle)))
        toggle.dataset.group = file.toggle
        toggle.tabIndex = 0
        toggle.setAttribute('role', 'button')
        toggle.setAttribute('aria-expanded', String(file.open))
        return toggle
      }
      const indent = node => {
        node.classList.add('hd-tree')
        node.style.setProperty('--hd-depth', file.depth)
        node.style.paddingLeft = `${6 + file.depth * INDENT}px`
        return node
      }
      if (file.header !== undefined) {
        const heading = indent(el('div', 'hd-row hd-dir', file.header))
        heading.title = file.header
        return heading
      }
      if (file.folder) {
        const node = indent(el('div', `hd-row hd-dir hd-fold hd-dirrow${file.apart ? ' hd-apart' : ''}`))
        node.append(el('span', 'hd-label', file.label))
        if (!file.open && !uncounted(file)) node.append(el('span', 'hd-n', String(file.count)))
        node.title = file.title
        node.dataset.folder = file.folder
        node.tabIndex = 0
        node.setAttribute('role', 'button')
        node.setAttribute('aria-expanded', String(file.open))
        return node
      }
      const row = indent(el('div', 'hd-row hd-file'))
      row.dataset.path = file.path
      if (file.path === state.open) row.setAttribute('aria-current', 'true')
      const { mark, says } = statusMark(file)
      row.title = [file.path, says, file.since && `git, since ${file.since}`, file.why && `Not counted: ${file.why}`].filter(Boolean).join('\n')
      const changed = el('span', 'hd-counts')
      if (!file.group || state.viewed.has(file.path)) {
        countCells(file).forEach(([cls, text], i) => changed.append(...(i === 1 ? [' '] : []), el('span', cls, text)))
      }
      row.append(el('span', 'hd-mark', mark), el('span', '', file.name), changed)
      if (keeps() && !file.path.endsWith('/')) {
        const viewed = seen(state.context.session, markPath(state.context, file.path))
        const label = seeLabel(viewed)
        const see = el('button', 'hd-see')
        see.type = 'button'
        see.title = label
        see.setAttribute('aria-label', label)
        see.setAttribute('aria-pressed', String(viewed))
        see.dataset.see = file.path
        if (viewed) row.classList.add('hd-seen')
        row.append(see)
      }
      return row
    })
    renderSeeAll()
    renderDiff(false)
    renderComments()
  }

  function renderDiff(toTop) {
    if (!ui) return
    const d = state.diff
    const lines = d?.lines || []
    ui.empty.textContent = !state.open || !d ? '' : d.binary ? 'Binary file.' : lines.length ? '' : d.blank || 'No text changes.'
    ui.empty.hidden = !ui.empty.textContent
    ui.x.firstChild.style.width = d ? `calc(100% + ${d.max}ch)` : '0'
    ui.x.hidden = state.wrap
    if (toTop) ui.diff.box.scrollTop = 0
    if (toTop || state.wrap) { ui.x.scrollLeft = 0; ui.diff.box.style.setProperty('--hd-x', '0px') }

    const marked = new Set(bucket().filter(c => c.file === state.open).flatMap(c => c.marks).map(asMarked))
    const isMarked = line => marked.size > 0 && marked.has(markOf(line)) // a long line is hashed only if one is
    const inSelection = (i, side) => {
      const s = state.sel
      if (!s || i < Math.min(s.a, s.b) || i > Math.max(s.a, s.b) || lines[i].t === '@') return false
      const t = lines[i].t
      if (s.side === null) return side === null
      return s.side === side && !(side === 'old' ? t === '+' : t === '-')
    }
    // A selected line is bordered on top (below) when the one above (below) it in its column is not selected.
    const selected = (above, i, below, side) => (!inSelection(i, side) ? ''
      : ` hd-sel${inSelection(above, side) ? '' : ' hd-first'}${inSelection(below, side) ? '' : ' hd-last'}`)
    const number = (i, value, side) => {
      const node = el('span', 'hd-no', value ? String(value) : '')
      if (i >= 0) { node.dataset.i = i; node.dataset.side = side || '' }
      return node
    }
    const code = text => {
      const cell = el('span', 'hd-code')
      cell.append(el('span', '', shownText(text, d.cap)))
      return cell
    }
    const tint = t => (d?.plain ? '' : t === '+' ? ' hd-add' : t === '-' ? ' hd-del' : '')
    const hunk = line => {
      const row = el('div', 'hd-row hd-hunk')
      row.append(code(line.s))
      return row
    }

    const unified = i => {
      const line = lines[i]
      if (line.t === '@') return hunk(line)
      const row = el('div', `hd-row${tint(line.t)}${selected(i - 1, i, i + 1, null)}${isMarked(line) ? ' hd-marked' : ''}`)
      // The diff marker gets its own column, so it never runs into a line that starts with - or +.
      row.append(number(i, line.o, null), number(i, line.n, null), el('span', 'hd-sign', d.plain ? '' : line.t), code(line.s))
      return row
    }
    const half = (k, column, side) => {
      const i = rows[k][column], line = lines[i]
      const cell = el('div', 'hd-row hd-code')
      if (!line) return cell
      cell.className += `${tint(line.t)}${selected(rows[k - 1]?.[column] ?? -1, i, rows[k + 1]?.[column] ?? -1, side)}${isMarked(line) ? ' hd-marked' : ''}`
      cell.dataset.half = side
      cell.append(number(i, side === 'old' ? line.o : line.n, side), el('span', 'hd-sign', line.t), code(line.s))
      return cell
    }
    const side = k => {
      const [l] = rows[k]
      if (l >= 0 && lines[l].t === '@') return hunk(lines[l])
      const row = el('div', 'hd-row')
      row.append(half(k, 0, 'old'), half(k, 1, 'new'))
      return row
    }

    // Built on the first split draw of this diff, and dropped with it.
    const split = isSplit()
    const rows = split && d ? (d.rows ||= splitRows(lines)) : []
    // Wrapped row heights, from the CSS columns: two 5.5ch numbers and a 3ch sign, one number per split half.
    const heights = (width, ch) => {
      const fit = px => Math.max(1, Math.floor(px / ch))
      const full = fit(width), one = fit(width - 14 * ch), half = fit(width / 2 - 8.5 * ch)
      const high = (i, columns) => (i < 0 ? 1 : Math.max(1, Math.ceil(textColumns(shownText(lines[i].s, d.cap)) / columns))) * ROW
      if (!split) return i => high(i, lines[i].t === '@' ? full : one)
      return i => {
        const [l, r] = rows[i]
        return l >= 0 && lines[l].t === '@' ? high(l, full) : Math.max(high(l, half), high(r, half))
      }
    }
    ui.diff.set(split ? rows.length : lines.length, split ? side : unified,
      state.wrap && d ? { key: split ? rows : lines, heights } : null)
    renderPreview()
    // Which comments still match is told by the diff now shown.
    if (bucket().length) renderComments()
    else renderHint()
  }

  /** Says how to comment, while there are lines to pick and no editor open, or why it cannot be done. */
  function renderHint() {
    const off = Boolean(state.context) && !keeps()
    ui.hint.textContent = off ? NO_ID : HINT
    ui.hint.hidden = !off && (!ui.editor.hidden || !state.diff?.lines.some(line => line.t !== '@'))
  }

  function renderComments() {
    if (!ui) return
    restoreDraft()
    const c = state.context
    const list = bucket()
    const pending = state.pending && c && belongs(state.pending, c) ? state.pending : null
    ui.editor.hidden = !pending
    ui.editorLabel.textContent = pending ? `${pending.file}, ${pending.label}` : ''
    const d = state.diff
    const shown = d?.lines.length && list.some(comment => comment.file === state.open) ? (d.marks ||= new Set(d.lines.map(markOf))) : null
    ui.list.replaceChildren(...list.map(comment => {
      const row = el('div', 'hd-item')
      const remove = button('×', () => {
        dropComments(c.session, new Set([comment.id]))
        renderDiff(false)
        renderComments()
      })
      remove.setAttribute('aria-label', 'Delete comment')
      const moved = shown && comment.file === state.open && !comment.marks.every(mark => shown.has(asMarked(mark)))
      const text = el('span', '', `${moved ? '[not in this diff] ' : ''}${comment.file}, ${comment.label}: ${comment.note}`)
      text.title = comment.quote.join('\n')
      row.append(text, remove)
      return row
    }))
    const can = typeof host.composer?.insertText === 'function'
    ui.send.hidden = !list.length
    ui.send.textContent = `Add ${list.length} comment${list.length === 1 ? '' : 's'}`
    ui.send.disabled = !can || state.sending
    ui.send.title = can ? 'Adds to the composer. Does not send.' : 'This Hermes build cannot insert into the composer.'
    ui.comments.hidden = !pending && !list.length
    renderHint()
  }

  // ── Files button and list ──
  // One pass per session feeds the composer button and the pane's Session scope. It runs only
  // while one of them is there.

  const watchers = new Set()
  const runs = new Map() // watch key -> its pass in flight and the one queued
  let summary = null, watchKey = null, epoch = 0, unwatch = null
  let checkQueued = false, missed = false, ownDue = false, forceList = false, dismissGone = false
  let listOpen = 0, turns = 0
  const counts = new Map() // session -> its last count and totals, shown by a composer that is not focused

  const wantsPane = () => state.scope === 'session' && isVisible()

  function publish(next) {
    if (next?.text === summary?.text) {
      if (next) summary.sig = next.sig // the same list can come from newer edits
      return
    }
    summary = next
    if (next) {
      counts.delete(next.sid)
      counts.set(next.sid, { count: next.items.filter(item => !item.group).length, totals: next.totals })
      if (counts.size > 20) counts.delete(counts.keys().next().value)
    }
    for (const fn of [...watchers]) fn()
  }

  function check() {
    ownDue = true
    checkSpawned()
  }

  /** As check(), without reading the focused session's own transcript again. */
  function checkSpawned() {
    if (checkQueued || !(watchers.size || ui)) return
    checkQueued = true
    queueMicrotask(() => { checkQueued = false; void update() })
  }

  async function update() {
    const pane = wantsPane()
    if (ui && state.scope === 'session') stale = !pane // a hidden one refreshes when shown
    if (!watchers.size && !pane) return
    const f = focused()
    const key = [f.sid, f.stored, f.route?.connectionId, f.route?.profile].join('|')
    if (key !== watchKey) { // another session: never show the last one's files
      watchKey = key
      epoch++
      state.viewed.clear()
      if (state.picked) state.viewed.add(state.picked)
      for (const tree of trees.values()) tree.stale = tree.gitStale = true
      for (const [id, run] of runs) if (!run.busy && !run.force) runs.delete(id)
      publish(null)
      if (wantsPane()) { state.note = 'Loading…'; renderStatus() }
    }
    if (document.visibilityState === 'hidden') { missed = true; return }
    missed = false
    if (!f.route || !f.stored) {
      forceList = dismissGone = false // nothing to read again, so the next session's first read stays plain
      if (wantsPane()) fail(listSeq, f.route ? 'This session has no saved history yet.' : 'Cannot tell which machine this session runs on.')
      return
    }
    let run = runs.get(key)
    if (!run) runs.set(key, run = {})
    run.force ||= forceList
    run.dismiss ||= dismissGone
    run.own ||= ownDue
    forceList = dismissGone = ownDue = false
    await queued(run, async () => key === watchKey && pass(f, run)) // queued for a session since left: dropped
  }

  async function pass(f, run) {
    const started = epoch, turn = turns, force = Boolean(run.force), dismiss = Boolean(run.dismiss)
    run.force = run.dismiss = false
    // Still the shown session, in a window that is seen, with a button or pane to show it.
    const live = () => started === epoch && document.visibilityState !== 'hidden' && (watchers.size > 0 || wantsPane())
    try {
      const cwd = await focusedCwd(f)
      if (started !== epoch) return
      const kept = histories.get(`${hostKey(f.route)}|${f.stored}`)
      const own = run.own || !kept?.loaded
      run.own = false // a failed read is still owed
      const entry = own ? await sync(f.route, f.stored, cwd).catch(error => { run.own = true; throw error }) : kept
      if (started !== epoch) return
      const session = { h: hostKey(f.route), id: f.stored }
      link(session.h, [f.stored, ...entry.ledger.segments])
      const tree = treeFor(entry.comments || entry.key)
      const show = async (walked, last, listOnly) => {
        if (started !== epoch) return
        const model = modelOf(walked, cwd, tree, session, tree.gitCwd === cwd ? tree.home : cwd)
        if (watchers.size) publish({ sid: f.sid, cwd, session, sig: model.sig, items: model.items, problems: model.problems, totals: model.totals, text: JSON.stringify([f.sid, cwd, model.problems]) + model.text })
        // Moves with every git answer and every recorded write or run.
        const stamp = [tree.reads, ...walked.agents.map(a => a.entry.ledger.ran.size + a.entry.ledger.seen.size)]
        if (wantsPane() && !listOnly) await paint(f, cwd, entry, model, last, stamp)
        else if (last && ui && state.scope === 'session') stale = true // drawn when next shown
      }
      await show(await gather(tree, f, cwd, entry, { force, dismiss, turn, live, partial: (walked, listOnly) => void show(walked, false, listOnly) }), true)
    } catch (error) {
      if (error === STOPPED) { // asked again by the next look at this session
        run.force ||= force
        run.dismiss ||= dismiss
        if (started === epoch) missed = stale = true
        return
      }
      // Unreadable: the button keeps its last list and the next event tries again.
      if (started === epoch && wantsPane()) fail(listSeq, `Could not read the session: ${error?.message || error}`)
      else if (started === epoch && ui && state.scope === 'session') stale = true
    } finally {
      release() // the composer and pane may have gone while this ran
    }
  }

  /** With no composer button and no pane, nothing read is kept. A remount in the same tick keeps it. */
  function release() {
    queueMicrotask(() => {
      if (watchers.size || ui) return
      epoch++
      watchKey = null
      state.files = []
      state.sig = null // holds the last model, and with it the ledgers' entries
      for (const map of [trees, histories, boards, runs, revisions, counts]) map.clear()
    })
  }

  function subscribe(fn) {
    watchers.add(fn)
    if (watchers.size === 1) {
      const unbind = SESSION_ATOMS.map(name => host.state[name]?.listen?.(check))
      const onPage = () => { if (document.visibilityState !== 'hidden' && missed) check() }
      document.addEventListener('visibilitychange', onPage)
      unwatch = () => {
        for (const off of unbind) off?.()
        document.removeEventListener('visibilitychange', onPage)
      }
      check()
    }
    return () => {
      if (!watchers.delete(fn) || watchers.size) return
      unwatch()
      unwatch = null
      summary = null
      release()
    }
  }

  const concerns = sid => !sid || sid === read(host.state.focusedSessionId)

  let paneQueued = false
  /** Coalesce the several atoms one session switch moves into a single pane refresh. */
  function schedulePane() {
    if (state.scope === 'session') return check() // coalesces with the button's own
    if (paneQueued) return
    paneQueued = true
    queueMicrotask(() => { paneQueued = false; if (ui) void refresh() })
  }

  /** The list was opened: ask everything again, newest pages only. */
  function expand() {
    forceList = true
    check()
  }

  /** While the list is open its marks must be right; returns the close. */
  function listShown() {
    listOpen++
    return () => { listOpen-- }
  }

  /** A row of the composer list: show that file in the pane. */
  function reveal(item) {
    const { path, group } = item
    if (group) state.openGroups.add(group)
    unfold(state.closed, item)
    state.scope = 'session'
    state.viewed.add(path)
    if (state.open !== path) { state.open = path; state.whole = state.preview = false; resetDiff() }
    state.picked = path
    savePrefs()
    openPane()
    renderAll()
    schedulePane()
  }

  // ── Mount ──

  function mount(container) {
    const root = el('div', 'hd')
    tips(root)
    const style = el('style', '', CSS)
    const bar = el('div', 'hd-bar')
    const scopes = SCOPES.map(([id, label]) => [id, button(label, () => {
      state.scope = id
      savePrefs()
      renderAll()
      void refresh()
    })])
    const views = VIEWS.map(([split, label, shapes]) => [split, iconButton(label, shapes, () => {
      if (state.split === split) return
      state.split = split
      state.sel = null
      savePrefs()
      renderViews()
      renderDiff(true)
    })])
    const pair = el('div', 'hd-seg')
    pair.setAttribute('role', 'group')
    pair.setAttribute('aria-label', 'Diff view')
    pair.append(...views.map(v => v[1]))
    const wrap = iconButton('Wrap long lines', WRAP_ICON, () => {
      const top = diff.top() // the same line stays at the top
      state.wrap = !state.wrap
      savePrefs()
      renderViews()
      renderDiff(false)
      diff.scrollToRow(top)
    })
    const reload = iconButton('Refresh', REFRESH_ICON, () => {
      forceList = dismissGone = true
      // Session keeps its list while it reads, so say that it is reading. The next draw replaces this.
      if (state.scope === 'session') { state.note = 'Loading…'; renderStatus() }
      void refresh()
      check()
    })
    reload.classList.add('hd-refresh')
    const end = el('div', 'hd-end')
    end.append(wrap, pair, reload)
    bar.append(...scopes.map(s => s[1]), end)

    const status = el('div', 'hd-note')
    const mode = el('div', 'hd-mode')
    const modes = [['diff', 'Diff'], ['whole', 'Full file'], ['preview', 'Preview']].map(([id, label]) => [id, button(label, () => {
      if (modeOf() === id) return
      const whole = id !== 'diff'
      const turned = whole !== state.whole
      // Full file and Preview share one read, and a new file's diff serves all three.
      const file = state.files.find(entry => entry.path === state.open)
      const again = state.failed || (turned && !(file && (state.context.scope === 'session' ? file.isNew : isAdded(file))))
      state.whole = whole
      state.preview = id === 'preview'
      if (again) resetDiff()
      else {
        state.sel = null
        if (turned && state.diff) state.diff.plain = whole && !state.partial
      }
      renderMode()
      renderDiff(true)
      if (again) void loadDiff()
    })])
    mode.append(...modes.map(m => m[1]))
    mode.hidden = true
    const files = virtualList('hd-files')
    const all = el('div', 'hd-all')
    const seeAll = el('button', 'hd-see-all')
    seeAll.type = 'button'
    all.hidden = true
    all.append(seeAll)
    seeAll.addEventListener('click', () => {
      const c = state.context
      const listed = new Map(markable().map(file => [markPath(c, file.path), file]))
      toggleAll(c.session, [...listed.keys()], path => sigInPane(listed.get(path)))
    })
    const empty = el('div', 'hd-note')
    const diff = virtualList('hd-diff')
    const x = el('div', 'hd-x')
    x.append(el('div'))
    const box = el('div', 'hd-comments')
    const list = el('div')
    const editor = el('div', 'hd-editor')
    editor.hidden = true
    const hint = el('div', 'hd-note hd-hint', HINT)
    hint.hidden = true
    const editorLabel = el('div', 'hd-note')
    const input = el('textarea')
    input.rows = 2
    input.value = state.draft // the pane unmounts when minimised; keep a half-typed comment
    input.placeholder = 'Comment on the selected lines (Ctrl+Enter to add)'
    editor.append(editorLabel, input, button('Comment', addComment), button('Cancel', cancelComment))
    const sendButton = button('', () => void send())
    box.append(editor, list, sendButton)
    root.append(style, bar, status, mode, all, files.box, empty, diff.box, x, hint, box)
    container.append(root)

    const toggleGroup = name => {
      if (!state.openGroups.delete(name)) state.openGroups.add(name)
      renderAll()
    }
    const toggleFolder = key => {
      if (!state.closed.delete(key)) state.closed.add(key)
      renderAll()
    }
    /** Folds or unfolds the folder or group row; returns false for any other row. */
    const toggleRow = node => {
      const { group, folder } = node?.dataset ?? {}
      if (group) toggleGroup(group)
      else if (folder) toggleFolder(folder)
      else return false
      return true
    }
    files.box.addEventListener('click', event => {
      const see = event.target.closest('[data-see]')?.dataset.see
      if (see) return toggleSeen(state.context.session, markPath(state.context, see), sigInPane(state.files.find(file => file.path === see)))
      const row = event.target.closest('[data-path]')
      if (row) return void openFile(row.dataset.path)
      toggleRow(event.target.closest('[data-group],[data-folder]'))
    })
    files.box.addEventListener('keydown', event => {
      const node = event.target.closest('[data-group],[data-folder]')
      if (!node || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      toggleRow(node)
    })
    // The number cell of the line under the pointer: in the row, or in split the half. None on hunk
    // headers and empty halves.
    const lineOf = target => (target.closest('[data-half]') || target.closest('.hd-rows > .hd-row'))?.querySelector(':scope > [data-i]')
    // The ends of the browser's text selection, to tell one made by this press from one left earlier.
    const textSelection = () => {
      const s = document.getSelection()
      return s && !s.isCollapsed ? [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] : null
    }
    let textBefore = null
    // A drag across line text is left to the browser, for Ctrl+C. On release the lines it highlighted
    // get the comment box too, without focus.
    let press = null
    const commentText = event => {
      const { diff: at, side } = press
      stopPress()
      const text = textSelection()
      if (!text || text.every((end, k) => end === textBefore?.[k]) || state.diff !== at || (isSplit() && !side)) return
      // A half-typed comment keeps its lines: highlighting to copy must not move it.
      if (state.pending && input.value.trim()) return
      const s = document.getSelection(), range = s.getRangeAt(0)
      // A line counts if a character of it is highlighted; an empty one if the highlight runs past it.
      const covered = cell => {
        if (!range.intersectsNode(cell)) return false
        const part = document.createRange()
        part.selectNodeContents(cell)
        if (!cell.textContent) return range.compareBoundaryPoints(Range.START_TO_START, part) <= 0 && range.compareBoundaryPoints(Range.END_TO_END, part) >= 0
        if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset)
        if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset)
        return part.toString() !== ''
      }
      // Dragged upwards, the lines start from the lower one, for a later Shift-click.
      const up = s.anchorNode === range.endContainer && s.anchorOffset === range.endOffset
      // Released outside the diff, the highlight runs on into rows drawn but never seen: stop at the
      // view's edge on that end. The start may have scrolled away and stays. By position too, as a
      // browser may report the pressed row as the target of a release outside.
      const view = diff.box.getBoundingClientRect()
      const outside = !diff.box.contains(event.target) || event.clientY < view.top || event.clientY > view.bottom
      const unseen = outside ? diff.past(up ? -1 : 1) : () => false
      const picked = [...diff.box.querySelectorAll(`[data-i][data-side="${side || ''}"]`)]
        .filter(no => covered(no.parentElement.querySelector(':scope > span.hd-code')) && !unseen(no))
        .map(no => Number(no.dataset.i))
      if (!picked.length) return
      const a = Math.min(...picked), b = Math.max(...picked) // unified rows list each index twice
      state.sel = { a: up ? b : a, b: up ? a : b, side }
      propose(false)
    }
    const stopPress = () => {
      press = null
      document.removeEventListener('mouseup', commentText)
      document.removeEventListener('keydown', onPressKey, true)
    }
    // Esc with the button held: the release proposes nothing. Captured, as the comment box stops keys,
    // and marked handled, or the app takes it too and cancels the running turn.
    const onPressKey = event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      stopPress()
    }
    // Press in the gutter and drag to pick a range. Rows are redrawn as it grows and only exist
    // while on screen, so the drag holds line indexes and listens on the document until release.
    let drag = null, dragged = false
    const dragTo = target => {
      if (state.diff !== drag.diff) return endDrag() // another diff was loaded under the pointer
      const row = target.closest?.('.hd-rows > .hd-row')
      if (!row || !diff.box.contains(row)) return
      // By row, so the pointer may leave the gutter; in split, always the side it started on.
      const no = row.querySelector(`[data-i][data-side="${drag.side || ''}"]`)
      if (!no) return
      const i = Number(no.dataset.i)
      if (i === (drag.moved ? state.sel.b : drag.from)) return
      drag.moved = true
      state.sel = { a: drag.anchor, b: i, side: drag.side }
      diff.repaint()
    }
    const stopDrag = () => {
      drag = null
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.removeEventListener('keydown', onDragKey, true)
    }
    // The same Esc for a gutter drag, wherever the focus is: it cancels the comment.
    const onDragKey = event => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      cancelComment()
    }
    /** The comment was cancelled mid-drag: nothing is proposed, nor selected by the click after. */
    const dropDrag = () => {
      if (!drag) return
      stopDrag()
      dragged = true
    }
    const endDrag = () => {
      if (!drag) return
      const { moved, diff: at } = drag
      stopDrag()
      dragged = moved // the click that may follow must not collapse the range
      if (moved && state.diff === at) propose()
    }
    const onMove = event => {
      if (!(event.buttons & 1)) return endDrag() // released where no mouseup reached us
      dragTo(event.target)
    }
    const onUp = event => {
      if (event.button !== 0) return
      dragTo(event.target)
      endDrag()
    }
    diff.box.addEventListener('mousedown', event => {
      endDrag()
      stopPress()
      dragged = false
      if (event.button !== 0) return
      textBefore = textSelection()
      // The whole gutter drags lines: both number cells and the +/- sign.
      const no = event.target.closest('.hd-no, .hd-sign') ? lineOf(event.target) : null
      // In split the highlight stays on the side it starts on: the other one cannot be selected.
      const cell = isSplit() ? event.target.closest('.hd-row.hd-code') : null
      const pressed = cell ? (cell.previousElementSibling ? 'new' : 'old') : null
      diff.box.classList.remove('hd-only-old', 'hd-only-new')
      if (pressed) diff.box.classList.add(`hd-only-${pressed}`)
      // Line text is left to the browser, for selecting and copying, except with Shift.
      if (no || (event.shiftKey && lineOf(event.target))) event.preventDefault()
      if (!no) {
        if (event.shiftKey) return
        press = { diff: state.diff, side: pressed }
        document.addEventListener('mouseup', commentText)
        document.addEventListener('keydown', onPressKey, true)
        return
      }
      const from = Number(no.dataset.i), side = no.dataset.side || null
      drag = { from, side, anchor: anchorOf(from, side, event.shiftKey), diff: state.diff, moved: false }
      document.addEventListener('mousemove', onMove)
      document.addEventListener('mouseup', onUp)
      document.addEventListener('keydown', onDragKey, true)
    })
    diff.box.addEventListener('click', event => {
      const text = textSelection()
      // A drag (or double-click) that selected text was handled on release, without taking focus.
      const copying = text && !text.every((end, k) => end === textBefore?.[k])
      const no = !dragged && !copying && lineOf(event.target)
      dragged = false
      textBefore = null
      if (no) select(Number(no.dataset.i), no.dataset.side || null, event.shiftKey)
    })
    x.addEventListener('scroll', () => diff.box.style.setProperty('--hd-x', `${-x.scrollLeft}px`), { passive: true })
    diff.box.addEventListener('wheel', event => {
      const delta = event.shiftKey ? event.deltaY || event.deltaX : event.deltaX
      if (delta) x.scrollLeft += delta
    }, { passive: true })
    input.addEventListener('change', saveDraft) // fires on leaving the box, after typing
    window.addEventListener('pagehide', saveDraft)
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) addComment()
      else if (event.key === 'Escape') cancelComment()
      event.stopPropagation()
    })

    ui = { root, scopes, views, wrap, status, mode, modes, all, seeAll, files, empty, diff, x, comments: box, list, editor, editorLabel, input, send: sendButton, hint, dropDrag }

    const unbind = SESSION_ATOMS.map(name => host.state[name]?.listen?.(schedulePane))
    unbind.push($visible.listen(visible => visible && schedulePane()))
    const onPage = () => { if (document.visibilityState !== 'hidden' && stale) schedulePane() }
    document.addEventListener('visibilitychange', onPage)
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => { files.resize(); diff.resize() })
      : null
    observer?.observe(files.box)
    observer?.observe(diff.box)

    renderAll()
    void refresh()

    return () => {
      for (const off of unbind) off?.()
      document.removeEventListener('visibilitychange', onPage)
      window.removeEventListener('pagehide', saveDraft)
      stopDrag() // unmounting mid-drag: nothing left to propose
      stopPress()
      observer?.disconnect()
      hideTip()
      root.remove()
      if (ui?.input !== input) return // a newer mount owns the state
      listSeq++
      saveDraft()
      state.draft = input.value
      resetDiff() // a remount re-reads and redraws the open file
      renderDiff(false) // the list's row builder holds the lines until replaced
      ui = null
      renderPreview()
      if (state.context) state.context.ui = state.context.drawn = null
      release()
    }
  }

  // ── Gateway events (cheap: map writes unless something is on screen) ──

  ctx.onEvent('session.info', event => {
    const cwd = event.payload?.cwd
    if (!event.session_id || typeof cwd !== 'string' || !cwd) return
    const known = cwdBySession.get(event.session_id)
    rememberCwd(event.session_id, cwd)
    // A tile has no folder atom to listen to: a move of the focused one is only told here.
    if (known !== undefined && known !== cwd && event.session_id === read(host.state.focusedSessionId) && !focused().primary) check()
  })

  // Terminal and code runs are not here: what they write shows through git, read at turn end.
  const CHANGES = new Set(['write_file', 'patch'])
  const SPAWNS = new Set(['delegate_task', 'kanban_create'])
  const rescan = () => { for (const tree of trees.values()) tree.stale = true }

  ctx.onEvent('tool.complete', event => {
    if (!concerns(event.session_id)) return
    const name = event.payload?.name
    const names = name ? unwrapCall(name, event.payload.args).map(call => call.name) : []
    if (name && !names.some(n => CHANGES.has(n) || (settings.spawned && SPAWNS.has(n)))) return
    if (!name || names.some(n => SPAWNS.has(n))) rescan()
    check()
  })

  ctx.onEvent('message.complete', event => {
    if (!concerns(event.session_id)) return
    turns++
    rescan()
    if (ui && state.scope !== 'session') schedulePane()
    check()
  })

  // Live only: names each delegate child of a turn this window is connected to.
  for (const type of ['subagent.start', 'subagent.complete']) {
    ctx.onEvent(type, event => {
      const child = event.payload?.child_session_id
      if (!child || !event.session_id) return
      if (!hints.has(event.session_id)) hints.set(event.session_id, new Map())
      hints.get(event.session_id).set(child, String(event.payload.goal || 'task'))
      if (hints.size > 50) hints.delete(hints.keys().next().value)
      for (const tree of trees.values()) for (const agent of tree.agents.values()) if (agent.id === child) agent.dirty = true
      if (!settings.spawned || !concerns(event.session_id)) return
      if (type === 'subagent.complete') turns++ // that agent's turn ended
      rescan()
      check()
    })
  }

  // Subagent and worker writes: the gateway names the sessions that changed, for the profiles it
  // watches. The focused session has its own events above, but not for turns run from elsewhere.
  ctx.onEvent('sessions.changed', event => {
    const changes = event.payload?.changes || (event.payload?.full_refresh ? [{ full_refresh: true }] : [])
    const about = profile => changes.find(change => !change.profile || change.profile === profile)
    let hit = false
    const own = about(focused().route?.profile || 'default')?.session_ids?.includes(focused().stored)
    for (const tree of trees.values()) {
      for (const agent of tree.agents.values()) {
        const change = !agent.root && about(profileOf(agent.route))
        if (!change) continue
        const ids = idsOf(agent)
        if (change.full_refresh ? !agent.done : change.session_ids?.some(id => ids.has(id))) agent.dirty = hit = true
      }
      // A card of ours that may just have started: its worker's session is not known yet. A session
      // already looked into and not found to be one is not a reason to ask again.
      const looked = []
      for (const [key, card] of tree.cards) {
        const { status, assignee } = card.task
        const unstarted = card.claimed || (!CARD_DONE.has(status) && status !== 'blocked' && !card.workers.some(w => !w.ended))
        const change = unstarted && about(assignee || 'default')
        if (!change) continue
        const ids = change.session_ids || []
        if (change.full_refresh || card.claimed || ids.some(id => !tree.unrelated.has(id))) {
          tree.due.add(key)
          hit = true
        }
        looked.push(...ids)
      }
      if (tree.unrelated.size > 1000) tree.unrelated.clear()
      for (const id of looked) tree.unrelated.add(id)
    }
    if (hit && settings.spawned) own ? check() : checkSpawned() // off: only marked, for when it is on again
  })

  /** A settings change: saved, and every session is read again under it, at once if one is shown. */
  function configure(patch) {
    Object.assign(settings, patch)
    ctx.storage?.set('settings', settings)
    for (const tree of trees.values()) tree.stale = tree.gitStale = true
    // Repos found only through what is now left out are not read again. The next read forgets them:
    // one still running would put them back.
    if (patch.spawned === false || patch.temporary === false) for (const entry of histories.values()) entry.forget = true
    counts.clear() // other composers' last numbers were counted the old way
    check()
    return { ...settings }
  }

  // A composer that is not the focused one shows what it last had; the focused one, only what is read.
  const lastFor = sid => (sid === (read(host.state.focusedSessionId) ?? null) ? undefined : counts.get(sid))

  return { settings: () => ({ ...settings }), configure, mount, subscribe, expand, listShown, reveal, lastFor, summary: () => summary, watchPreview, preview: () => preview, viewed: path => state.viewed.has(path), seen, toggleSeen, seenAll, toggleAll }
}

/** Names of the host APIs this build lacks. Anything listed means: register nothing. */
function missing(ctx) {
  const host = SDK.host
  return [
    [['register', 'onEvent', 'onDispose'].every(name => typeof ctx?.[name] === 'function'), 'ctx.register/onEvent/onDispose'],
    [typeof host?.openWorkspace === 'function' && typeof host.revealPane === 'function', 'host.openWorkspace/revealPane'],
    [typeof host?.paneVisibility === 'function', 'host.paneVisibility'],
    [host?.state?.cwd?.listen && host.state.focusedSessionId?.listen && host.state.activeSessionId, 'host.state'],
    [typeof window.hermesDesktop?.api === 'function', 'window.hermesDesktop.api'],
    [typeof React.createElement === 'function' && typeof React.useEffect === 'function' && typeof React.useSyncExternalStore === 'function', 'react']
  ].filter(check => !check[0]).map(check => check[1])
}

export default {
  id: ID,
  name: ID,
  description: 'Diff viewer for the files a session changed, with line comments that go to the composer.',
  register(ctx) {
    const lacking = missing(ctx)
    if (lacking.length) {
      console.warn(`[${ID}] disabled, this Hermes Desktop build lacks: ${lacking.join(', ')}`)
      return
    }
    const host = SDK.host
    const controller = createController(ctx, host, openPane)
    let closePane = null

    function Pane() {
      const ref = React.useRef(null)
      React.useEffect(() => controller.mount(ref.current), [])
      const text = React.useSyncExternalStore(controller.watchPreview, controller.preview)
      const h = React.createElement
      return h('div', { style: { height: '100%', width: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' } },
        h('div', { ref, style: { flex: text === null ? '1 1 0' : '0 0 auto', minHeight: 0, display: 'flex' } }),
        // previewOnly and media: false load no images. Public web links stay clickable; the app blocks local ones.
        text === null ? null : h('div', { className: 'hd-preview', 'data-selectable-text': 'true', style: { flex: '1 1 0', minHeight: 0, overflow: 'auto', padding: '8px 12px', userSelect: 'text' } },
          h(SDK.MessageTextContent, { text, media: false, previewOnly: true })))
    }

    const $shown = host.paneVisibility(PANE)
    const onShown = changed => $shown.listen(changed)

    // Not ctx.register({ area: 'panes' }): X on a plugin's only registered pane disables the whole
    // plugin. A workspace pane brings its own closer, so X only closes it.
    function openPane() {
      if (closePane) return host.revealPane(PANE)
      closePane = host.openWorkspace(ID, {
        title: 'Viewer',
        // The app's one option that drops the zone's minimize chevron. The pane's own closer keeps X.
        uncloseable: true,
        dock: { pane: 'workspace', pos: 'right' },
        minWidth: '22rem',
        onClose: () => { closePane = null },
        render: () => React.createElement(Pane)
      })
    }
    /** The Viewer button: close the pane if it is on screen, else open it or bring it forward. */
    function togglePane() {
      if (closePane && $shown.get()) closePane()
      else openPane()
    }
    // The app does not tie a workspace pane to the plugin's lifetime; disable and reload must.
    ctx.onDispose(() => closePane?.())

    const top = SDK.COMPOSER_AREAS?.top
    if (top && typeof SDK.useComposerSession === 'function'
      && typeof React.useSyncExternalStore === 'function') {
      const h = React.createElement
      // One banner per composer (main chat and each tile); only the focused one's is drawn.
      function FilesList() {
        const { sessionId } = SDK.useComposerSession()
        const data = React.useSyncExternalStore(controller.subscribe, controller.summary)
        const shown = React.useSyncExternalStore(onShown, () => $shown.get())
        const [openFor, setOpenFor] = React.useState(null)
        const [openGroups, setOpenGroups] = React.useState(() => new Set())
        const [closed, setClosed] = React.useState(() => new Set())
        const flip = (set, value) => set(before => {
          const next = new Set(before)
          if (!next.delete(value)) next.add(value)
          return next
        })
        const sid = sessionId ?? null
        const mine = data && data.sid === sid ? data : null
        const key = sid ?? '' // a new chat has no session id yet
        const open = openFor === key && (!data || data.sid === sid) // not over another session's files
        React.useEffect(() => (open ? controller.listShown() : undefined), [open])
        React.useEffect(() => {
          if (!open) return
          // Capture and stop: Escape closes the list and does nothing else.
          const onKey = event => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            setOpenFor(null)
          }
          window.addEventListener('keydown', onKey, true)
          return () => window.removeEventListener('keydown', onKey, true)
        }, [open])
        const items = mine?.items || [], problems = mine?.problems || []
        const indent = (style, item) => ({ ...style, '--hd-depth': item.depth, paddingLeft: `${8 + item.depth * INDENT}px` })
        const row = item => {
          const cells = countCells(item).flatMap(([cls, text], i) => [i === 1 && ' ', h('span', { key: cls, className: cls }, text)])
          const viewed = controller.seen(mine.session, item.path)
          const label = seeLabel(viewed)
          const entry = h('button', {
            type: 'button', className: 'hd-entry hd-tree', 'data-path': item.path, style: indent(ENTRY_STYLE, item),
            title: `${item.path}\n${item.says}${item.since ? `\ngit, since ${item.since}` : ''}${item.why ? `\nNot counted: ${item.why}` : ''}`,
            onClick: () => { setOpenFor(null); controller.reveal(item) }
          },
          h('span', { className: 'hd-mark' }, item.mark),
          h('span', { className: 'hd-label' }, item.name),
          h('span', { className: 'hd-counts' }, (!item.group || controller.viewed(item.path)) && cells))
          return h('div', { key: item.path, className: `hd-line${viewed ? ' hd-seen' : ''}` }, entry, !item.path.endsWith('/') && h('button', {
            type: 'button', className: 'hd-see', 'aria-label': label, title: label, 'aria-pressed': viewed,
            onClick: () => controller.toggleSeen(mine.session, item.path, { ...mine.sig(item.path) })
          }))
        }
        const note = (text, key) => h('div', { key, className: 'hd-gap', style: { ...DIM, padding: '1px 8px' } }, text)
        const toggle = item => h('button', {
          key: `group:${item.toggle}`, type: 'button', className: 'hd-toggle hd-grouprow', 'data-group': item.toggle,
          style: { ...ENTRY_STYLE, gap: 0 }, 'aria-expanded': item.open,
          onClick: () => flip(setOpenGroups, item.toggle)
        }, h('span', { className: 'hd-label' }, groupName(item.toggle)))
        const folderRow = item => h('button', {
          key: `folder:${item.folder}`, type: 'button', className: `hd-folder hd-dirrow hd-tree${item.apart ? ' hd-apart' : ''}`,
          title: item.title, 'aria-expanded': item.open, style: indent(FOLDER_STYLE, item),
          onClick: () => flip(setClosed, item.folder)
        }, h('span', { className: 'hd-label' }, item.label), !item.open && !uncounted(item) && h('span', { className: 'hd-n' }, item.count))
        const heading = item => h('div', { key: `machine:${item.group ?? ''}:${item.header}`, className: 'hd-machine hd-tree', style: indent({ ...FOLDER_STYLE, ...CLIP, ...DIM, display: 'block', fontWeight: 400 }, item) }, item.header)
        const rows = open ? groupRows(items, openGroups, closed, mine?.cwd) : [] // no tree for a closed list
        const last = mine ? null : controller.lastFor(sid)
        const counted = mine ? items.filter(item => !item.group).length : last?.count || 0
        const totals = mine ? mine.totals : last?.totals
        const hidden = rows.slice(MAX_LIST_ROWS).filter(item => item.path).length
        const listed = open ? items.filter(item => !item.path.endsWith('/')).map(item => item.path) : []
        const header = () => {
          const { pressed, full } = controller.seenAll(mine.session, listed)
          const label = allLabel(full)
          return h('div', { className: 'hd-all' }, h('button', {
            type: 'button', className: 'hd-see-all', 'aria-label': label, title: label, 'aria-pressed': pressed,
            onClick: () => controller.toggleAll(mine.session, listed, path => ({ ...mine.sig(path) }))
          }))
        }
        return h('div', { className: 'hd-composer', ref: composerTips, style: WRAP_STYLE },
          h('style', null, BAR_CSS),
          listed.length > 0 && header(),
          open && h('div', { className: 'hd-files-list', style: { ...LIST_STYLE, '--hd-pad': '8px', ...columnWidths(items) } },
            rows.slice(0, MAX_LIST_ROWS).map(item => (item.toggle ? toggle(item) : item.folder ? folderRow(item)
              : item.header === undefined ? row(item) : heading(item))),
            hidden > 0 && note(`${hidden} more in the Viewer pane.`, 'more'),
            !items.length && note('No files edited or created.', 'none'),
            problems.map((text, i) => note(text, i))),
          h('div', { className: 'hd-composer-row' },
            h('button', {
              type: 'button', className: 'hd-changes', 'aria-expanded': open,
              onClick: () => {
                setOpenFor(open ? null : key)
                if (!open) controller.expand()
              }
            }, `Files ${counted}`, totals && h('span', { className: 'hd-totals', title: totals.why },
              h('span', { className: 'hd-plus' }, `+${totals.added}`), ' ', h('span', { className: 'hd-minus' }, `−${totals.removed}`), totals.why && ' ?')),
            h('button', { type: 'button', className: 'hd-show', title: 'Show or hide the Viewer pane', 'aria-pressed': shown, onClick: togglePane }, 'Viewer')))
      }
      ctx.register({ id: 'changes', area: top, render: () => h(FilesList) })
    } else console.warn(`[${ID}] no composer button: this Hermes Desktop build lacks composer.top support`)

    const { ListRow, ToggleRow, SegmentedControl } = SDK
    if (typeof ctx.registerSettingsPage === 'function' && ListRow && ToggleRow && SegmentedControl) {
      const h = React.createElement
      function Settings() {
        const [value, setValue] = React.useState(controller.settings)
        const change = patch => setValue(controller.configure(patch))
        return h(React.Fragment, null,
          h(ListRow, {
            title: 'Count changes from', description: FROM_HELP,
            action: h(SegmentedControl, { options: FROM, value: value.from, onChange: from => change({ from }) })
          }),
          TOGGLES.map(([key, label, description]) =>
            h(ToggleRow, { key, label, description, checked: value[key], onChange: on => change({ [key]: on }) })))
      }
      ctx.registerSettingsPage({ id: 'settings', title: ID, render: () => h(Settings) })
    }

    if (SDK.PALETTE_AREA) {
      ctx.register({
        id: 'show',
        area: SDK.PALETTE_AREA,
        data: { id: `${ID}:show`, label: 'Viewer: show pane', run: openPane }
      })
    }
  }
}
