# Dotfiles Glossary

Vocabulary for this repo and the setup it manages. Precedence per the Ubiquitous Language rule in the global AGENTS.md: repo glossary first, then the shared org glossary (`~/projects/hellofresh/docs/glossary.md`), then generic usage. The glossary centralizes terms from existing docs; it does not invent new ones. When a term is missing or ambiguous, propose an entry. Canonical after review.

## stow package

A top-level directory in this repo that mirrors the home directory layout. GNU Stow symlinks it into `$HOME` with `stow <package>`, so files land at their target paths. Each package is one config area, for example `pi`, `zsh`, or `git`. `docs/` and `node_modules/` are not packages.

Source: `~/dotfiles/AGENTS.md`, Structure section.

## live file vs snapshot

The pattern for files an app rewrites at runtime (for example `~/.pi/agent/settings.json` and `~/.pi/agent/mcp-adapter.json`). The file in `$HOME` is the live file and the source of truth; it is NOT stowed, because the app's runtime rewrite would clobber a symlink. The dotfiles copy is a snapshot, refreshed with `cp` after editing the live file.

Source: `pi/.pi/agent/AGENTS.md`, Dotfiles section.

## stow-local-ignore

A per-package ignore file that lists files GNU Stow must not symlink into `$HOME`. It guards the live files of the live file vs snapshot pattern: `pi/.pi/agent/settings.json` and `pi/.pi/agent/mcp-adapter.json` (`pi/.stow-local-ignore`).

Source: `pi/.stow-local-ignore` and `pi/.pi/agent/AGENTS.md`, Dotfiles section.

## worktree

A linked git working tree checked out alongside the main repo. In this setup, worktree lifecycle is owned by [worktrunk](https://worktrunk.dev) (`wt`, config at `worktrunk/.config/worktrunk/config.toml`): agents create or switch worktrees with `WORKTRUNK_AGENT=1 wt switch --create <branch> --no-cd --yes --format json`. Raw `git worktree add` is never used; it skips the venv, copy-ignored, and registry hooks.

Source: `pi/.pi/agent/AGENTS.md`, Worktrees section.

## publication

Preservation of approved commits on the intended remote branch, verified against fresh remote history. Local commits and cached remote refs alone do not prove publication. Personal work publishes to the remote default branch; HelloFresh work uses ticket branches and draft PRs.

Source: `docs/dev-setup-overview.md`.

## live deployment

Updating the intended live checkout and verifying its files and running behavior. Publication and live deployment are separate. Dirty live checkouts defer deployment until their changes are reconciled.

Source: `docs/dev-setup-overview.md`.

## reported closing safety

The agent's latest settled report about whether its Pi session can close without forgotten session-owned work or an unresolved decision. Explicit preserved deferrals and handoffs can be safe. This snapshot is not task completion, continuously verified state, or permission to publish, deploy, or remove a worktree. `/close-status` shows the report and its source.

Source: `pi-extensions` (`extensions/close-status/index.ts`, `extensions/reply-card/index.ts`, `docs/extensions.md`), and https://github.com/luiul/dotfiles/issues/104.

## compact tool calls

The `zen` extension's compact view of tool calls in pi's transcript. Successful and failed calls stay visible as one line with a status suffix. Click or `ctrl+o` expands tool output. Zen uses the public `pi.registerToolRenderer` API and delegates to native renderers when expanded or turned off. Thinking uses pi's native `hideThinkingBlock` setting. This view replaces the retired split extension and zen v1's transcript filter.

Source: `pi-extensions` (`extensions/zen.ts`, `docs/extensions.md`), and https://github.com/luiul/dotfiles/issues/67.

## Session set

The cumulative collection of files tracked by filechanges since session start or Clear. A new prompt never hides it. The Panel shows a compact view; `/filechanges` opens the complete List. Counts compare against each file's Original while that Original remains available.

Source: `docs/filechanges-design.md`.

## Prompt activity

Display metadata for files changed during the current or most recently completed user-initiated run. A new run resets these markers without clearing or filtering the Session set. Counts remain cumulative. Prompt activity is not Round history or a per-round diff.

Source: `docs/filechanges-design.md`.

## Round

One user-initiated Pi run and its work. Internal tool turns, retries, steering, and queued continuations stay in that run. Each new idle user prompt starts another Round. Numbers count read-only runs too, but those runs have no history group.

Source: `docs/filechanges-design.md`.

## Round history

File paths observed changing in each Round, newest Round first. A file appears once per Round and can appear in several Rounds. Later Revert does not erase earlier history. Kinds, counts, and Repo state stay in the separate current Session set. Clear forgets both histories and restarts numbering.

Source: `docs/filechanges-design.md`.

## zen toggle

The switch for compact tool calls: `/zen [on|off]` or `ctrl+alt+t`. The state persists in `~/.pi/agent/zen.json` (default on). `--zen` and `--no-zen` force it for one session without saving. The toggle changes existing tool blocks as well as new ones. Native `ctrl+t` controls thinking independently.

Source: `pi-extensions` (`extensions/zen.ts`).

## orphan process

A process whose original owner has exited. Parent PID 1 alone does not prove abandonment, because launchd jobs and managed services can have that parent. The watchdog checks the executable, user, start time, and expected role before signaling it.

Source: `macos/.local/bin/reap-strays.mjs` and `docs/pi-resource-safety.md`.

## resource budget

A limit on an agent's work or a tool's execution time. Pi's agent limits apply per session. An execution timeout bounds foreground work. Background work also needs an owner and an explicit shutdown step.

Source: `pi/.pi/agent/subagents.json`, `pi-extensions` (`extensions/setup/resource-budget.ts`), and `docs/pi-resource-safety.md`.

## harvest

The local Business Impact database for Jira tickets and GitHub PRs: DuckDB + Apache Iceberg stored under `~/.harvest/` (repo: `~/projects/personal/harvest`, CLI: `harvest`). Harvest is the source of truth for all six impact fields; the Jira ticket and the GitHub PR are projections. Jira and GitHub are the sources of truth for lifecycle, which `harvest sync` ingests.

Source: `~/projects/hellofresh/AGENTS.md`, Canonical record: harvest, and the harvest README (https://github.com/luiul/harvest).
