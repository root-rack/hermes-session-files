# How hermes-session-files behaves

The full detail: what is counted, how files are read, and what is missed.

## The pane
- A pane with scopes Session (default), Uncommitted, Branch and Last commit. All but Session are for the focused session's repo.
- File list and diff, unified or split (side by side), with line numbers.
- Every file list (all four scopes and the Files list above the composer) is the same indented tree of real folders, folders before files, each file by name. It is rooted at the folder the shown files have in common, so a repo inside another folder sits under it. A folder holding only one folder is one row (`a/b`). Folders are open until you fold them (click, or Enter/Space); a folded one says how many files it holds. `/` and home folders are never a shared root: what is under them gets separate trees, each labelled with its path (`~/projects/dev`, `/etc`). `~` stands only for the home holding the session folder; other homes, `/root` and other machines show full paths. Other machines sit under their own heading. Hovering a file gives its full path.
- A vertical guide per level runs through both lists, in the theme's stroke colour. A folder is a chevron, a folder icon and a bold name; a file's git status letter (`A` added, `M` modified, `D` deleted, or another git gives, such as `R`; the same in both lists, with the word in the row's tooltip) sits under the icon, so names at one level line up. Counts are a right-aligned column, and a folded folder's count is at the right.
- Added and removed lines, unified and split, have a tint of the theme's green or red, a `+`/`-` sign in that colour and a 3px edge bar.
- At the right end of the top bar: a wrap icon, a unified/split icon pair (the active view is highlighted), then a refresh icon. The view and wrap choices are saved.
- Wrap is off by default. On, long lines wrap anywhere in unified and split, there is no horizontal scrollbar, line numbers and `+`/`-` stay in their columns and the two split halves of a row share its height. Row heights are estimated from the text for the whole diff and measured only for the rows drawn, so the vertical scrollbar can shift a little for wide characters. A resized pane is estimated again, keeping the top line.
- Comment on lines: click anywhere on one (number, sign or text), or press in the gutter (either line number or the +/- sign) and drag to select a range (Shift-click extends a selection). In split view a range stays on the side it started on. The comment box opens, with the cursor in it, when the button is released, also outside the pane; scroll with the wheel while dragging to reach lines off screen. Dragging across the line text highlights it as usual (Ctrl+C copies exactly that) and opens the comment box for the highlighted lines, but leaves the cursor out of it so the highlight stays; click the box to type. A drag released outside the diff stops the comment at the last (or, upwards, first) line in view. While the box holds typed text, highlighting leaves the comment on its lines (copying still works); clicking a line or number, or dragging in the gutter, still moves it, as does the first click of a double-click. A gutter drag does not highlight text to copy; drag across the code for that. Esc during a gutter drag cancels the comment and ends the drag. Esc during a text drag keeps the release from opening the box. Neither Esc also cancels the running turn. Selected lines are tinted and outlined in the theme's yellow (in split, on their side), and highlighted text uses the system's highlight colours. In split view the highlight stays on the side it started on. The highlighted rows stay drawn while you scroll, up to 1000 rows from the view; further away the highlight can be lost. A double-click on a word highlights it; its first click has already opened the box. The line under the pointer lights up (in split, that side), and the pane says "Click a line, or drag over line numbers, to comment" while a diff with lines is shown and no comment box is open. Collect comments across files.
- "Add N comments" appends file, line range, quoted lines and note to the chat composer (host.composer.insertText). Never sends. If another session has been focused since the review on screen was read, nothing is inserted and the comments are kept.
- A quoted line is what the viewer showed: a line cut there is cut in the quote, with `…`. The rest of it is not saved.
- Read only: no stage, revert, commit or push.

## Full file and Preview
- **Diff**, **Full file** and **Preview** sit above the file list for the open file. Diff is the default each time a file is opened.
- **Full file** shows the file as plain lines, with no diff tint or `+` signs, always in one column. A new file uses what its diff already read. A changed file is read from disk. Switching between Full file and Preview, or between any of the three for a new file, asks the backend nothing. In Last commit only new files have it, since a changed file on disk may differ from the commit. Deleted files have none.
- **Preview** (`.md`, `.markdown`, `.mdx`) draws the same content as rendered Markdown with the app's own renderer. Images show as their alt text. Public web links open on click; local, private-host and file links do not. YAML front matter shows as a code block. A new file that cannot be read now shows what the session recorded, as a diff with its note, not a preview. Switch back to Diff or Full file to comment. It is hidden on an app build without that renderer.

## Viewed marks
Every file row in the Files list and the Viewer (all four scopes) has a square box; ticked means viewed, and clicking it again marks the file unread. Its click target is 28px wide and as high as the row (18px); clicking it does not open the file. A viewed name is dimmed and italic and stays in place. Marking asks the backend nothing.

The box above the column (28×24px target) marks every file in that list viewed, and when all are, marks them all unread. That covers files in folded folders, under Other changes (folded or not) and past the Files list's row limit. It shows a dash when only some are viewed. A session keeps 500 marks: in a longer list the first 500 files are marked, the box keeps the dash, and the next click unmarks them.

A mark clears when something the plugin reads anyway says the file changed:
- a newer recorded `write_file` or `patch`, including by subagents and workers;
- git's added or removed line counts for it moved, or git started listing it (this is how terminal edits are seen, when git is next read: at the end of a turn, or on opening the list or Refresh);
- it was found deleted, also when that takes it off the list (an answer other than "not found" clears nothing);
- a diff shown for it differs from the one shown when it was marked, or first shown since. This is checked when the diff is read, so such a change keeps its mark until you open the file.

A mark made in Uncommitted or Branch is also checked against that scope's line counts when the scope is read, and one made in Last commit against the commit's. Other marks take Uncommitted's and Branch's counts when first read there, never the last commit's.

Missed, so the mark stays:
- a terminal or script edit that leaves git's counts as they were (one line replaced by another in an already changed file), unless the diff is opened as above;
- the same for new files git gives no counts for (inside a new folder, binary, over 1 MB);
- terminal or script rewrites outside git, of ignored files, or in repos that are not read. Only their deletion is noticed;
- a git-only file that is reverted, drops off the list and comes back with the same counts;
- in Uncommitted, Branch and Last commit, a changed file marked while in Full file or Preview: the mark keeps no diff, only the counts, until a diff of it is read again.

## Comments kept
A comment is saved when you press Comment, and removed when it is added to the composer or deleted. Half-typed text in the box is saved when you click elsewhere, the pane closes or the app closes, not as you type; Session and each repository's git scopes keep their own. Comments belong to the session they were made in, also in the git scopes. A comment keeps its file, line numbers and quoted code as written: it marks a line only while number and text both match, and otherwise is listed as `[not in this diff]` while its file is open (hover for the quote). A half-typed comment is shown only under the connection and profile it was typed in.

A chat with no ID yet (before it is saved) has nowhere to keep them: comments and viewed marks are off, and the pane says so, until it has one. The connection `local` and no connection count as the same machine.

## What is saved
In the app's local plugin storage, read when first needed and written only when a mark or comment changes: at most 30 sessions and about 500,000 characters, 500 marks per session, and 300,000 characters of unsent comments per session (past that a new comment is refused). Over the session or size limit the least recently written go first, sessions holding only marks before any with unsent comments. Deleting a session does not delete its record; it ages out.

## Session
Every file edited or created by the focused session and by all the work it spawned, anywhere on disk, in or out of git, as a folder tree (temporary files aside, see Settings). Git is read only inside the session folder. By default the files in the session folder are counted. The lists do not say who wrote a file.

One group, **Other changes**, sits below the files, collapsed by default. Its files are left out of the Files count and the pane's file total, show no `+`/`−` counts until opened, and open like any other. It holds:
- **Outside the session folder** (its repo, if it is in one; not with `Anywhere`): recorded edits only. Files on another machine stay counted.
- **Temporary** (only with "Include temporary files" on; otherwise not listed at all): `/tmp`, `/var/tmp`, `/var/folders`, `/dev/shm` and Windows' Temp; `cache`, `scratch` and `tmp` under a `~/.hermes` home or its profiles; kanban `workspaces`. A project's own `scratch/` or `cache/` is not temporary. A session whose own folder is in one of these keeps that folder's files counted.
- Files only git reports, with no recorded edit, that are in a Hermes `skills` or `memories` folder, or are tracked files that remove lines and were last modified before the session's first message. An edit an agent recorded with `write_file` or `patch` is never put here for these two reasons.

Files deleted outside git. A recorded file that git does not report is looked for on disk (`GET /api/fs/stat`, one per file, up to 500, six at a time). If it is gone:
- **Created in this session** (its first recorded edit made it): it is left out of the list, the count and the line totals. This also goes for one the session deleted with `patch`.
- **There before, or not known** (a `write_file` with no stored diff, so every kanban worker's write): it stays, marked `D`.

A created file that exists stays `A`, and one that comes back is listed again. The look happens when the list is opened, on Refresh, when the pane first shows a session and when a turn or subagent finishes after something was written or run, so a count that nobody opened can still include such a file until then. Not looked for: files on another machine, files the list leaves out, relative paths, and files in a repo git could not be read in or past the 12-repo limit. An answer other than "not found" changes nothing.

Spawned work is followed recursively, and only along links that a record states:
- `delegate_task` subagents: each goal is searched for (`GET /api/sessions/search`, `sources=subagent`) and a hit counts only if its `parent_session_id` is the delegating session. While the app is connected, `subagent.*` events name children directly.
- Kanban workers, in any profile and on any board: cards whose `session_id` is one of these sessions, plus their child cards. A worker's transcript is the session its run was given (`owner_admitted` event, else `worker_session_id` in the run metadata), read with `?profile=`.

Files and diffs:
- A chat that is not the primary one has its folder looked up in the session list (up to 500 rows).
- Transcripts come from `GET /api/sessions/{id}/messages`, including history from before each compaction. The first read is the whole history, 500 messages a page. Later reads take only the newest page (20, then 100 a page) back to what was already read. Long tool output is asked for cut (`tool_preview_chars=1`), except on pages older than 500 or more rows of one turn: the host scans to the turn's end for each row it cuts, so those are read whole until a user message is near again. The 3 sessions looked at last are kept in memory (with their subagents, workers and cards); older ones are released and read whole again. Everything is released when the composer button and the pane are both gone. Per-file requests go six at a time; no further six start once the session is switched away, the window is hidden or nothing shows it, and the rest are asked when it is shown again.
- A new file (marked `A`) shows its current content from disk. If it cannot be read, is on another machine (`device`), is binary or is over 1 MB, a short note says so. If unreadable or remote, the recorded edits follow.
- An edited file shows each recorded edit in time order. Comments say which edit, since line numbers are those of that edit. "Full file" shows the whole current file instead (see Full file and Preview).
- `patch` keeps the whole diff. `write_file` keeps at most Hermes's preview, cut at 80 lines, and kanban workers' rows keep none. Where git reports the file, the mark is `A`, `M` or `D` and git's diff comes first. Otherwise no record says whether the file existed: the mark is `M`, the tooltip says it may be new, and the written content is shown.
- The host calls every committed path "modified". So while the list or the pane is open, a file that removes no lines is checked against the start commit (`rev-parse {base}:{path}`, once per commit; absent there means new), and one that adds no lines is checked on disk (`GET /api/fs/stat`; missing means deleted). Up to 500 such files per repo. With both closed these two checks are not made, since only the count shows.
- Git: for the session folder's repo and the repos inside that folder that any of these sessions wrote or ran in (card workspace, terminal `workdir`, `cd` or `git -C` in a command), up to 12, the working tree is compared with HEAD as of the focused session's first message (`rev-parse HEAD@{time}`), so commits since then are included. Files only git reports sit in the same tree; hovering one says which commit the comparison starts from. A recorded file that git also reports shows git's diff too, labelled. When the session folder is not known (a tile the session list gives none for), git is not looked for at all: recorded edits are listed, the pane says "Git information is unavailable", and there are no line totals.

What it misses or cannot tell (the list shows what applies):
- Terminal and script changes in repos outside the session folder.
- A repo that was read and whose folder is then gone (deleted, moved or renamed) is named: "Folder not found: `<name>`. Its changes are not shown." It stays until the pane's refresh button or the folder's return; meanwhile the line totals leave it out and are followed by ` ?`. A renamed repo is read again once a command or edit touches the new path. Restarting Hermes forgets it.
- Terminal and `execute_code` writes outside git, ignored files, and paths built from variables inside a command. Inside git they show. The pane counts the terminal and code runs.
- `skill_manage` edits, and files made by other tools (images, downloads, browser).
- A delegated task that search does not find, a delegation run by another backend or profile, and a kanban run with no recorded session. These are named, not guessed.
- Cards created outside these sessions and not linked under one of their cards. Child cards are followed even if someone else created them.
- Git rows can include work from before the session, or by you or other agents. Untracked files, and changes that only add lines, stay counted whatever their age.
- A Hermes home not named `.hermes` is not recognised, so its scratch files stay counted. A copy that keeps an old modification time over a tracked file is listed under Other changes. Commits are not listed one by one. New folders are listed from disk, which can include ignored files. `.worktrees/` folders are not listed.
- The start commit comes from that checkout's reflog. In a clone or worktree newer than the session it is the oldest entry, so earlier commits are not shown.
- Turns you undid (rewound) are left out when the history is read again, though their writes may still be on disk.
- A changed file without a final newline can show a joined line, which is how Hermes writes that diff.
- Limits: 100 agents, 12 repos, 40 new folders, 1,000 rows in the composer list.

## Settings
Under Settings > Plugins > hermes-session-files. They apply to every session, are saved, and take effect at once. An app without plugin settings pages runs on the defaults.

| Setting | Default | Effect |
|---|---|---|
| Count changes from | Session folder | **Session folder**: every file under the session folder is counted. Git-only files that are older than the session or in a Hermes store stay under Other changes. **Anywhere**: also every recorded edit outside the session folder. Git is read only inside the session folder in both, and repos inside it are read only when written or run in, so `Anywhere` covers recorded edits only. |
| Include subagents and kanban workers | On | Off lists this session's own edits (and git), and makes no search, board, card or worker transcript requests. |
| Include temporary files | Off | On lists them under Other changes, in every `Count changes from` mode. Off asks nothing about them. |

The Files and Viewer buttons, unified/split and wrap have no setting on this page.

Requests in one test scenario (a session folder with a repo and two inside it, one subagent, one worker): first read / turn with no change / writing turn / opening the list.

| Settings | Requests |
|---|---|
| Defaults or Anywhere | 21 / 2 / 12 / 19 |
| Subagents and workers off | 13 / 1 / 9 / 14 |
| Temporary files on | 21 / 2 / 13 / 20 (more when git reports temporary files) |

The writing turn and the opening include one look on disk per recorded file git does not report (6 here; 4 with subagents off; 7 with temporary files on).

Changing a setting reads git again once.

## Last commit
- The last commit against the one before it (`HEAD~1..HEAD`). The working tree is not part of it: uncommitted edits and untracked files are left out.
- Files added by the commit are marked `A` and show their whole content as committed. A renamed file with no removed lines is marked `A` too.
- A merge commit is compared with its first parent, so it shows what the merge brought in.
- A commit with no parent here (the first one, or the tip of a depth-1 clone) shows every file as `A`.
- New files are found with one `GET /api/git/review/rev-parse` per file that removes no lines, up to 500 such files. Answers are kept per commit, so a refresh asks again only for HEAD.
- A new commit shows on the refresh button, on a session or folder change, or when a turn finishes.

## Line totals
- Next to the count in "Files N" and after the pane's "N files." line: lines added (theme green) and removed (theme red), summed over the files that are counted, as the pane's own per-file numbers, which are coloured the same way. They add up each recorded edit, so a line changed twice counts twice; it is not the net diff.
- They cost no requests: every number comes from what the file list has already read.
- Hidden with no counted files, until git has answered, and when anything could not be read (the pane's note says what). A folder that is gone does not hide them.
- A repo folder that is gone is left out of the sum, which is followed by ` ?`.
- When some counted file cannot be counted in full, the sum of what is known is followed by ` ?`; its tooltip says how many files. Such a file's row shows `?` for its counts, or the counted part followed by `?`:
  - `write_file` over an existing file where Hermes cut the diff at 80 lines, and any kanban worker's `write_file` (no diff is kept). A write that the stored diff shows created the file is counted from the written content.
  - A `patch` with no stored diff.
  - A file only git knows, new and reported with 0 lines: binary, empty, over 1 MB, or inside a new folder.

## Opening and closing
- The Viewer pane opens from the Viewer button above the composer, an entry in the Files list or the "Viewer: show pane" palette command, not by itself at startup. A list entry or the command brings an open pane to the front.
- The Viewer button closes the pane if it is on screen. If it is behind another tab, or its zone or side is collapsed, the button brings it forward instead. It is pressed while the pane is on screen.
- X closes only the pane and the plugin stays enabled. Reopening keeps your comments.
- The tab has no minimize chevron. The app draws that per zone and its one switch for it is `uncloseable`, which the pane sets. So the tab's right-click menu has no Close row (X, middle-click and Ctrl/Cmd+W close it), and a zone that Viewer shares with other tabs cannot be minimized either.
- It uses `host.openWorkspace`. A pane registered the usual way would disable the whole plugin on X, because it is the plugin's only pane.
- Disabling or reloading the plugin closes the pane.

## Files and Viewer buttons
- "Files N" and, right of it, "Viewer" are always above the composer. N counts every file Session lists outside the Other changes group, git-only files included. It is 0 with nothing edited or created, in a new chat and while the first read runs; the list then says no files yet. Drawing the 0 asks nothing. A composer that is not the focused one shows the count it last had, or 0 if it has not been focused.
- "Viewer" shows or closes the pane, also after it was closed with X.
- Click expands the list in place: the folder tree with each file's status, name, and added and removed lines. Status letters and counts are the pane's own (from one mapping and the same numbers, coloured the same way), so a count that is not known shows as it does there: `?` for a new file git did not count, or the part that could be counted followed by `?` for a cut or missing diff (see Line totals). A second click or Esc collapses it. The list scrolls.
- Click an entry: the pane opens on Session with that file, the diff for an edited file and the whole content for a new one.
- Updates, with no timers or polling: on session change; when a write, patch, delegate or card tool or a turn finishes; on `subagent.start` and `subagent.complete`; and on `sessions.changed`, which re-reads only the named subagent or worker sessions. The button and the pane share one read, and each finished read is shown even while more events arrive. A turn that changed nothing does not re-read the open file, so outside edits show on Refresh or after the next recorded write or run. There is no kanban event, and `sessions.changed` covers only profiles this gateway watches, so **expanding the list also refreshes**: newest page of each unfinished transcript, boards and git. Asks nothing while the window is hidden.
- Git is read on first look and session change, when the working folder changes, on expand or refresh, and when a turn or a subagent finishes after something was written or run. **Terminal and code runs do not read it**, with the pane open or closed, so files they make appear at the end of the turn. A kanban worker's shell-made files appear at the next such turn or expand.
- New folders are listed whenever git is read, because the count includes the files in them. Each git-only tracked file that removes lines (up to 500, not counting files with a recorded edit) is also asked its modification time (`GET /api/fs/stat`), because the count depends on it; one found newer than the session is not asked again, and one found older is asked again only when git's line counts for it change, on Refresh or on opening the list. A rewrite with the same counts stays uncounted until then.
- Boards are read only once a session in the tree has a `kanban_create` call, and then only when their card counts move or on a refresh. A card added from the CLI alone is not found. A card that has not started is re-checked once for each session not seen before in its assignee's profile.
- Only GET is used.

## Reading new files (Uncommitted, Branch, Last commit)
- Untracked files show their whole content, including files in new folders. Lines over 20,000 characters are cut.
- Short note instead of content for binary files, new files over 1 MB and diffs over 50,000 changed lines. In Last commit the 1 MB limit applies to the diff after it arrives, since the host gives no size for a committed file.
- The host's folder listing leaves out credential files and folders with names such as `build`, `dist`, `target` or `venv`, so those cannot be listed inside a new folder. The host also refuses to diff credential files.
