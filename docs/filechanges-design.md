# Filechanges: design and vocabulary

## Purpose

Filechanges keeps Pi replies readable with one summary row above the Editor.
`/filechanges` shows files grouped by Round and a separate cumulative Session set.
Zen keeps tool calls compact.
VS Code remains the place to review diffs through the existing Cmd+E workflow.

Current change: [compact Panel and round history](https://github.com/luiul/dotfiles/issues/122).

## Screen regions

| Pi region | Filechanges behavior |
| --- | --- |
| Transcript | Zen renders compact tool calls. Filechanges adds no automatic messages. |
| Widget, placement `aboveEditor` | The persistent Panel uses one width-safe summary row. |
| Editor | `/filechanges` opens the complete List. Escape closes it and returns to the Editor. |
| Footer | Not used by filechanges. |
| Custom overlay | The requested List is a bordered overlay anchored above the Editor. It shows Round history and current cumulative paths, counts, and Repo state. It owns paging keys. |

## Vocabulary

| Term | Meaning |
| --- | --- |
| Original | File content at first touch since session start or Clear. The reference for counts and revert detection. |
| Change | A file whose current content differs from its Original. |
| Kind | `created`, `modified`, or `deleted`. |
| Counts | Added and removed text lines against the Original, or `(binary)`. Never per-round counts. |
| Session set | All Changes tracked since session start or Clear. A new prompt never filters this set. |
| Round | One user-initiated run and its work. Internal tool turns, retries, steering, and queued continuations stay in that run. |
| Round history | File paths actually observed changing in each Round, newest Round first. A file appears once per Round, and can appear in several Rounds. |
| Prompt activity | Existing markers on current Changes for the current or most recently completed user-initiated run. Not historical diffs. |
| Repo state | `untracked`, `staged`, `unstaged`, `conflicted`, or `committed`. Not persisted. |
| Revert | A file returns to its Original. Its Change and Original are forgotten, but Round history remains. |
| Panel | The one-line persistent widget above the Editor. |
| List | The complete scrollable view opened by `/filechanges`. |
| Clear | Forget the Session set, Originals, Prompt activity, Round history, and numbering without changing files. |
| Persist | Save metadata as custom session entries outside the model context. File contents are not persisted. |

The old Round and Mode filters remain retired.
Round history does not filter the Session set.
Older session entries still load without invented historical groups.
Their saved Mode is ignored; their legacy Round paths can restore Prompt activity only.

## Panel

```text
│ Changes: 7 files · +120/-34 · 2 new 4 mod 1 del · Round 4: 2 files · /filechanges
```

- One physical row at most, regardless of the number of files.
- The Changes count is the current Session set size. `+added/-removed` are cumulative against each Original and exclude binary files. Hidden when both are zero.
- `new`, `mod` and `del` count `created`, `modified` and `deleted` Changes. A Kind with no files is omitted.
- The Round count is paths touched in the current or latest run, including reverts. Round numbers count all user-initiated runs. Read-only Rounds show zero in the Panel but have no history group.
- Narrow terminals drop parts in this order: Kind counts, then Round, then `+added/-removed`. The title and `/filechanges` hint stay, then the row truncates.
- No Panel when both the Session set and Round history are empty. History remains accessible when all current Changes have reverted.
- The dim left gutter remains. No background, top border, animation, or automatic notification.
- Theme roles: accent for the `Changes: N files` label and count, `toolDiffAdded` and `toolDiffRemoved` for the totals, the Kind color for each Kind count, muted for Round detail, dim for the gutter, separators and the command hint.
- Totals and Kind counts are computed when the Session set changes, not on each render.

## List

```text
╭─ /filechanges · Session set: 2 files  +3/-0 ─────────────────╮
│ Round 3: 1 file touched                                      │
│   src/example.ts                                             │
│                                                              │
│ Round 1: 2 files touched                                     │
│   src/example.ts                                             │
│   scripts/test-example.ts                                    │
│                                                              │
│ Session set (cumulative)                                     │
│ modified src/example.ts +2/-0 unstaged                       │
│ created  scripts/test-example.ts +1/-0 untracked             │
╰─ 1–11/11 lines · ↑↓ PgUp/PgDn Home/End · Escape closes ──────╯
```

- A thin rounded frame in `borderMuted`. The top border holds `/filechanges` and the Session set counts. The body repeats no total header.
- The bottom border holds the numeric line range and key help. Narrow widths shorten it to the range plus `Escape closes`, then to `Escape closes`. A narrow top border drops the command name before the counts.
- Sections are separated by blank rows. Round history comes first, newest Round first, with paths only. The cumulative rows follow.
- Anchor `bottom-center`, width `100%`, margins top 1, left and right 1, bottom 5 (room for the Editor and footer). The component and overlay share one height budget, up to 70% of the terminal rows. Margins shrink on short terminals to leave space for the frame and at least one body row.
- Pi reads the overlay options on every render, so the List follows terminal resizes.
- Below 8 columns the List drops the frame and shows the counts, body rows and a close hint.

Historical groups show paths only.
They do not show current kinds, Repo state, or cumulative counts beside old Rounds.
A later Revert leaves earlier history intact.
If the Session set is empty but Round history exists, the List says that no session changes remain.
If both are empty, the TUI List still opens and says `No files changed this session.`
It stays open until Escape or Ctrl+C, and it does not touch the Editor draft.
RPC and print modes print plain, unframed text for the same state and never open an overlay.
Legacy sessions without Round history show their complete cumulative rows directly.

Current Changes sort by the last observed content change, newest first, with a stable path tie-breaker.
An unchanged settlement does not reorder them.
Full paths wrap in the List rather than losing filename characters.
Kind and counts use semantic Pi colors. Repo state remains quiet metadata, with conflicts shown in the error color.
The top border uses `Session set` in accent. Round headings use accent for `Round N` and muted for the file count. The `Session set (cumulative)` heading uses accent.
Historical paths use the neutral text role, with no current kind, count or Repo state colors.
The empty message uses muted. The List never sets a background.
In fullscreen mode, select text with the mouse, then use the configured copy key (Cmd+C in Rex).
The List copies that selection through Pi's clipboard path and stays open. With no selection it copies nothing.
Copy-on-select stays controlled by the existing Pi setting. A selection spanning borders copies those visible characters too.

## Commands

| Command | Effect |
| --- | --- |
| `/filechanges` | Open the List, also when nothing changed. Arrow keys, Page Up, Page Down, Home, and End scroll. Escape or Ctrl+C closes it. |
| `/filechanges-clear` | Clear tracking and start fresh. Files remain untouched. |

Both commands take no arguments. Only these two plural names exist, with no singular alias.
`/filechanges round` and `/filechanges all` show usage instead of filtering.
`/filechanges-mode` is not registered.
The List has no file cutoff and does not submit a prompt or clear an Editor draft.
The Panel stays hidden for the entire List interaction.
Closing or failing to open the List restores the Panel from current tracking state.
A bounded overlay avoids the Editor slot's height limit and Pi's Transcript paging shortcuts.
RPC uses plain notification output on request; print mode has no Panel.

## Tracking and lifecycle

- `edit` and `write` capture content before a call and compare it afterward.
- Bash uses before/after Git status for the cwd repo and content snapshots of plausible command paths elsewhere.
- Actual mutations enter Round history before Revert can remove a cumulative Change.
- A new user-initiated run increments the Round number and resets Prompt activity, not the Session set.
- Internal custom starts, retries, steering, and queued follow-ups do not start another Round. A new idle user prompt does.
- Settlement reconciles tracked files, refreshes Repo state, and persists dirty state, including partial work after an abort.
- Revert forgets both the Change and Original, so later external edits to that reconciled file are not pulled into this session.
- Clear starts a new reference point. The next edit captures a fresh Original.
- Restore follows the active session branch. Branches are alternative histories, not one combined file list.
- Shutdown releases subscriptions, pending snapshots, caches, Round history, and session registry entries.

## Performance

Rendering reads cached immutable state only.
It never launches Git or reads file content.
The Panel caches one row by state, width, and theme colors.
It computes cumulative totals and Kind counts only when the item snapshot changes.
The List reuses framed body rows across scrolling and returns the same frame when its viewport is unchanged.
Opening the List wraps and frames all current rows once. It holds one framed copy until the List closes.
Unrelated Pi invalidations reuse the cached Panel row.
The tracker caches sorted display snapshots and avoids recalculating a diff for unchanged content.
Last-observed SHA-256 signatures retain only a digest and byte length, not a second copy of every file.
Round history stores paths only, with no additional file-content snapshots or diff commands.
History metadata grows with the number of changed Rounds and their distinct paths.
Each new Round/path pair is saved once as a custom entry, rather than copying the full history into each cumulative snapshot.
Read-only runs save only constant-size Round metadata. Clear releases the in-memory history and starts a new history in the session log.
Prompt activity and Round boundaries do not scan Git or read content.
Repo refreshes reuse existing Bash status snapshots where possible.
Git subprocesses are bounded.
No polling, file watchers, new dependencies, or model calls are added.

Benchmark from `~/projects/personal/pi-extensions` with Pi's Node runtime and a saved published baseline containing both extension source files:

```sh
FILECHANGES_BENCH_BASELINE=/path/to/saved/baseline node scripts/bench-filechanges.ts --variants=bare,baseline,candidate --trials=7 --iterations=5000
FC_LIVE_BENCH_ONLY=1 FC_LIVE_REPEATS=7 FC_LIVE_BASELINE=/path/to/saved/baseline FC_LIVE_REPORT=/absolute/path/performance.json node scripts/test-filechanges-live.mjs
```

The microbenchmark measures Panel updates, cached rendering, List rendering and scrolling, and tracker hooks.
Its bare arm is an empty component and hook dispatcher, not a full Pi process.
The live benchmark compares bare Pi, Zen only, filechanges only, both, and the published filechanges with Zen.
Every arm uses the same local provider fixture, cwd and saved input. It uses rotated fresh processes, a discarded warmup, and seven measured samples.
Live timings run without ANSI write logging. Use `FC_LIVE_BENCH_WRITES=1` in a separate diagnostic run to measure idle writes, not startup speed.
Report paired medians and variation. Terminal captures cannot resolve small timing differences below about 100 ms.
CPU samples cover Pi only, not Git or Rex. Idle CPU uses 10 ms resolution, so zero means below that resolution.
Restoring tracked files and refreshing Repo state launch Git even when rendering is cheap. Measure that cost separately; lightweight rendering is not proof of bare-Pi performance.

## Scope and accuracy limits

The Session set is not the repository's dirty-file list.
Unrelated working-tree changes should not appear merely because they existed before the session.
Counts measure changes against an Original, not Git HEAD, while that Original remains in memory.
Round history is an observation log, not proof of authorship or a saved diff.
A parallel session changing a candidate path during a tool call can enter this history. Later Revert does not remove that observation.
Idle extension-triggered custom runs keep the previous Round, or use Round 1 when no user run exists.
A file touched several times in one Round appears once, even if its final content returns to the Original.
Read-only Rounds have no group, so Round numbers can have gaps.

Bash detection is best effort.
Constructed paths, globs outside the cwd repo, and directory contents are not fully covered.
Candidate snapshots are capped at 40 paths and 10 MB per regular file.
Git status alone does not prove authorship when another process edits concurrently.
Existing snapshot read failures can look like missing files.
A Git diff failure or timeout produces zero counts rather than exact counts.

Restore does not persist file contents.
For files in the cwd repo, Originals are rebuilt from Git HEAD.
Exact first-touch counts are therefore not guaranteed after reload when the original file was already dirty.
Outside that repo, saved counts remain as recorded until a new touch captures an Original.
Round history does not change that baseline rule.

Repo state refreshes on settlement, Bash results, restore, and explicit `/filechanges`, not on every prompt or idle time.
External staging may remain stale until the next refresh.
An index change counts as `staged`, including `MM`; there is no separate partially staged state.
Ignored or unknown files have no Repo state.

Defaults ignore lockfiles, `.env*`, generated directories, Git internals, and editor temporary files.
`filechanges.ignore` in project `.pi/settings.json` overrides global settings.
OS temporary directories remain excluded at all tracking entry points and restore.
Restored saved paths keep their original ignore decisions; changing ignore settings does not remove saved Changes or history.
Binary files use NUL-byte detection and show `(binary)` rather than line counts.

## Verification

```sh
bun scripts/test-filechanges-extension.ts
bun scripts/test-filechanges-components.ts
bun scripts/test-filechanges-tracker.ts
node scripts/test-filechanges-live.mjs
```

Tests cover the bordered List geometry with real private Rex Pi hosts, responsive Panel priorities, the empty overlay, plural-only command names, semantic theme roles, no backgrounds, plain RPC and print output, one-row rendering, cumulative visibility, repeated paths across Rounds, read-only runs, Clear, Revert history, branch restore, legacy entries, binary and ignored files, Repo state, Unicode paths, narrow widths, resizing, themes, complete List scrolling, draft preservation, and shutdown.
Zen regressions remain part of verification.
