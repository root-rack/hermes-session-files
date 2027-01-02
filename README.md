# hermes-session-files

A plugin for Hermes Desktop that shows the files a session changed, as a file list and a diff viewer.

Tested with Hermes Desktop v1.1.2.

## Screenshots

![File list above the composer, with a folder tree and added and removed line counts](docs/screenshots/file-list.png)

*The Files button and file list.*

![Viewer pane with a split diff and a comment being written on one line](docs/screenshots/viewer.png)

*The Viewer in split view, commenting on a line.*

![Composer holding a review comment with its file, line number and quoted code, not yet sent](docs/screenshots/composer.png)

*The comment added to the composer, ready to send.*

## Features

- A **Files** button above the composer lists every file the session edited or created, including those of its subagents and kanban workers, as a folder tree with added and removed line counts.
- A **Viewer** pane shows diffs, unified or split, with scopes Session, Uncommitted, Branch and Last commit. **Full file** shows a file without diff marks, and **Preview** renders Markdown.
- **Review and reply in one pass.** Comment on any line or range in the diff, across as many files as you like. Click **Add N comments** to drop them all into the composer, with their files, line numbers and quoted code, ready to send to your agent. Nothing is sent until you press send.
- Pick lines by clicking or dragging. Shift-click extends a range.
- **Viewed marks.** Tick a file's box (☐ becomes ☑) in the Files list or the Viewer to mark it viewed, and click again to mark it unread; the box above the column does the whole list. The mark clears when the plugin sees the file change again; [what it misses](docs/behavior.md#viewed-marks). Marks are per session and survive a restart.
- Comments not yet added to the composer are kept per session and survive a restart. A comment quotes a long line only as far as it is shown.
- A chat with no ID yet takes no comments or viewed marks until it has one.
- Read only: it cannot stage, revert, commit or push.

```mermaid
flowchart TD
    E["<b>Hermes Desktop events</b><br/>turns and tools finishing"] --> P

    subgraph B["Your Hermes backend (read only)"]
        T["Session and subagent transcripts"]
        K["Kanban cards and workers"]
        G["Git status and diffs"]
        F["Files on disk"]
    end

    T --> P
    K --> P
    G --> P
    F --> P

    P["<b>hermes-session-files</b><br/>finds the files this work changed"]
    P --> L["<b>Files button</b><br/>folder tree and line counts"]
    P --> V["<b>Viewer pane</b><br/>unified or split diffs"]
    V --> C["<b>Line comments</b><br/>your notes on the diff"]
    C -->|"one click adds them all to composer"| A["<b>Your agent</b><br/>gets them when you press send"]
```

[docs/behavior.md](docs/behavior.md) covers what is counted, what is missed, and the limits.

## Install

Run this on the computer that runs Hermes Desktop:

    hermes plugins install root-rack/hermes-session-files --enable

Then, in the app, open **Capabilities → Plugins**, choose **Reload local plugins** from its menu (or restart the app) and switch **hermes-session-files** on. The part that runs in the app starts off, even with `--enable`.

If your Plugins page belongs to an agent on another machine, restart the app instead of reloading local plugins, here and after an update or removal.

If the app is connected to a backend on another computer, installing the plugin on that computer does not add it to your app.

If you copied `plugin.js` into `~/.hermes/desktop-plugins/hermes-session-files/` by hand before, delete that folder first. Otherwise the app keeps your copy.

### Update

    hermes plugins update hermes-session-files

Then reload local plugins or restart the app.

### Uninstall

    hermes plugins remove hermes-session-files

Then reload local plugins or restart the app.

## Before you install

- **Internal routes.** The plugin SDK has no call for reading diffs, so the plugin reads them through `window.hermesDesktop.api` from the app's own backend routes. An app update can change those routes and break features.
- **Not in the plugin catalog.** Because of that call, it does not meet the catalog's desktop surface rule.
- **What it reads.** Session transcripts (including other profiles' sessions for kanban workers), your session list, kanban boards, git status and diffs, folder listings, and the contents and metadata of files on the backend. It only makes GET requests, and only to your own Hermes backend.
- **What it stores.** Its settings and view choices, and per session your viewed marks (file paths, change times, line counts, diff fingerprints) and unsent comments (with their file paths and quoted code), in the app's local plugin storage on this computer, unencrypted. [Limits](docs/behavior.md#what-is-saved).
- **No LLM calls.** It never calls a model.

## Settings

Under **Settings → Plugins → hermes-session-files**: what to count from, whether to include subagents and kanban workers, and whether to include temporary files.

## Tests

The tests run the plugin in jsdom. They need Node.js 20.19 or newer. From the repository root, first set `DIR` to the absolute path of a folder outside the repository:

    npm install --prefix "$DIR" jsdom@29.1.1 react react-dom
    JSDOM_DIR="$DIR/node_modules" node --test tests/plugin.test.mjs

## License

[MIT](LICENSE)
