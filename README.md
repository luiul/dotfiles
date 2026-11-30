# My Dotfiles

This repository contains my dotfiles managed with [GNU Stow](https://www.gnu.org/software/stow/). Clone to `~/dotfiles`.

## Quick Start

```sh
./setup.sh
```

The script is idempotent and prompts before each step. It will:

1. Install Homebrew and Brewfile packages
2. Install global npm packages listed in the Brewfile
3. Install `znap` (zsh plugin manager)
4. Stow all dotfile packages into `$HOME` (skips export-only packages and non-package dirs, see below)
5. Generate an ed25519 SSH key (if missing) and add it to the macOS Keychain
6. Clean stale `.zwc` files, configure git hooks, and create `.env` from `example.env`

## Project homes and worktrees

Use [Home](https://github.com/luiul/home) at `~/projects/home` for new project navigation, investigation, and coordination. It has separate domain catalogs, routing instructions, and private recovery records. Use named sessions per workstream and keep implementation in each target repo's worktree.

Review Home's local settings and accept project trust through the normal interactive flow before entering work content. The live checkout passed trusted startup with no Hermes tools and Blackhole memory off. These settings are ignored local files, so a clone or package update needs its own verification. Ordinary history, Context Mode, recall, and same-account access remain. This is not a security or no-storage boundary.

The old `~/projects/personal/personal-home` and `~/projects/hellofresh/hf-home` checkouts remain recovery locations. Existing streams keep their original registry as authority until individually migrated and verified. Their transcripts and private artifacts are not deleted by consolidation.

| Need | Start here |
| --- | --- |
| Investigate or locate code or config | Ask Pi in Home. For an existing ticket, `jira-worktree <key>` offers `investigate`, which copies a prompt for Home without creating a worktree. |
| Plan or coordinate work across repos | Stay in Home, even if you know which repos are involved. Use plain chat by default. Use [`/orca <task>`](orca/README.md#coordinate-a-task-with-orca) when you need separate workers that report back to this Pi session. |
| Create a HelloFresh Jira ticket | Start a fresh Pi session at `~/projects/hellofresh`. Use `/skill:create-hellofresh-ticket`, not Home. |
| Manually open a target repo | From your interactive shell, `cop orca <repo> -b <branch>` sets up or reuses the checkout and selects Pi in Orca. Use the required ticket branch for HelloFresh work. |
| Delegate without moving focus | The coordinator uses `wt` or `cop new`, verifies setup, then launches or assigns work through Orca in the exact existing workspace. Background workers must be visible without selecting them. |

**Which rules apply.** [Global Pi instructions](pi/.pi/agent/AGENTS.md) set defaults. Home's root instructions stay generic. For HelloFresh work, even through a personal tool, the coordinator explicitly reads `~/projects/hellofresh/AGENTS.md` and its glossary before access or delegation. The target repo's instructions add local rules without relaxing work approval or privacy rules. [`/orca`](pi/.pi/agent/prompts/orca.md) adds coordination steps, not authority.

**Which tool owns what.** [Coppice](https://github.com/luiul/coppice) calls [Worktrunk](https://worktrunk.dev) for worktree setup. `cop orca` also opens Pi in Orca. `cop new` does not. Worktrunk owns worktree creation and removal. [Orca](orca/README.md) opens and tracks workspaces and workers, but does not create or remove Worktrunk worktrees. Pi reads instructions and does the work. See [worktree setup and inherited instructions](docs/dev-setup-overview.md#setup-hooks) for how linked checkouts work.

## Stow Packages

Each top-level directory is a stow package that mirrors `$HOME`:

`aws`, `borders`, `brew`, `canopy`, `datagrip`, `ghostty`, `git`, `hellofresh`, `hunk`, `karabiner`, `macos`, `pi`, `pip`, `rectangle`, `rex`, `rtk`, `ruff`, `snapzy`, `snowflake`, `sqlfluff`, `ssh`, `stow`, `streamlit`, `sublime`, `vscode`, `worktrunk`, `zsh`

Four packages are tracked but **not stowed** (export-only, see below): `karabiner`, `rectangle`, `datagrip`, and `snapzy`.

One package is stowed only in part: `macos` stows `Library/LaunchAgents/` normally but excludes
`Library/LaunchDaemons/` (system-wide, no per-user path stow can target correctly) — see
`macos/README.md` for manual install of the LaunchDaemon.

### Apply or Update All

Run `./setup.sh` to apply or update all stow packages.
Its Stow step owns the package exclusions and directory setup.

### Stow a Single Package

```sh
stow <package>
```

### Remove Symlinks

```sh
stow -D */        # all packages
stow -D <package> # single package
```

### Handling Conflicts

If Stow warns a file already exists and is not a symlink:

```sh
# Option 1: adopt existing files into the repo
stow --adopt */

# Option 2: back up and re-stow
mv ~/.config/<path>/<file> ~/.config/<path>/<file>.backup
stow <package>
```

## SSH

The `ssh` package stows only `~/.ssh/config` (private keys never leave `~/.ssh/`). The config enables `UseKeychain yes` + `AddKeysToAgent yes` so the passphrase is cached in the macOS login Keychain — entered once, reused across reboots via the system launchd `ssh-agent`. `setup.sh` handles fresh-machine bootstrap (keygen + `ssh-add --apple-use-keychain`).

## Rectangle

Rectangle stores its config in macOS defaults, not in a home-directory file, so the `rectangle` package is not stowable. `RectangleConfig.json` is an exported snapshot — restore via Rectangle → Preferences → Import. See `rectangle/README.md`.

## macOS system tweaks

The `macos` package holds per-user LaunchAgents (stowed) and system-wide LaunchDaemons (not
stowable, manual install). Currently includes a LaunchDaemon that keeps AWDL (AirDrop/AirPlay/
Sidecar radio) disabled, fixing a Zscaler ZPA tunnel-drop issue caused by AWDL's periodic Wi-Fi
channel hops. See `macos/README.md`.

## Karabiner

Karabiner-Elements rewrites `~/.config/karabiner/karabiner.json` in place whenever its settings change, which silently replaces a stow symlink with a real file. The `karabiner` package is therefore not stowable — `karabiner.json` is kept as a versioned export and `setup.sh` skips it. Restore by copying it into `~/.config/karabiner/`. See `karabiner/README.md`.

## DataGrip

JetBrains IDEs rewrite config files with atomic saves (write temp + rename), which would replace a stow symlink with a real file on the first edit in the UI. The `datagrip` package is therefore a tracked snapshot, not stowed: the four data sources (Snowflake, the Databricks query engine, and the two global-ops Databricks connections) plus their introspection scopes. Passwords and OAuth tokens live in the macOS keychain, never in the XML. Restore or refresh the snapshot with the `cp` commands in `datagrip/README.md`.

## Snapzy

Snapzy rewrites `~/.config/snapzy/config.toml` with atomic saves (write temp + rename, `atomically: true` in `SnapzyConfigurationService.swift`), which would replace a stow symlink with a real file on every settings sync. The `snapzy` package is therefore a tracked snapshot, not stowed. Restore or refresh the snapshot with the `cp` commands in `snapzy/README.md`.

## AWS

The `aws` package stows `~/.aws/config` for shared AWS CLI and SSO use. `awslogin` defaults to `sso-bi` when `AWS_PROFILE` is unset. The real `aws/.aws/config` is gitignored because it contains an AWS account ID and the corporate SSO portal URL; only `aws/.aws/config.example` (placeholders) is tracked. On a fresh machine, copy the example to `aws/.aws/config`, fill in real values, then stow. See `aws/README.md`.

## VS Code

The `vscode` package stows `settings.json`, `keybindings.json`, and `extensions.json` (recommendations) into `~/Library/Application Support/Code/User/`. Installed extensions are tracked as `vscode` entries in the Brewfile. Refresh the installed-state snapshot explicitly, then review its diff; ordinary commits never regenerate it. Extensions removed in the 2026-08-31 performance prune (with reinstall commands) and the performance-tuned settings are documented in `vscode/README.md`. The convention for sharing draw.io diagrams in GitHub READMEs (single-file `.drawio.svg` under `docs/diagrams/`, editable in VS Code) is documented in `docs/diagrams.md`.

## Rex

`rex/.config/rex/init.lua` keeps Command+C working in fullscreen Pi, while other programs use Rex's normal selection copy. Run `node scripts/test-rex-copy.mjs` to check the routing and Pi selection with a private Rex server. The test uses a mock clipboard and does not check the desktop shortcut.

## Pi Memory (Hermes)

`pi-hermes-memory` uses direct review calls through `ai-model-router/GLM 5.3 Flash`, with `ai-model-router/GPT-6 Luna` as its fallback. Thinking stays off for background maintenance. The config lives at `pi/.pi/agent/hermes-memory-config.json`, stowed to `~/.pi/agent/hermes-memory-config.json`. Model references use current router IDs, not retired technical IDs.

Review transport and fallback settings do not change the main session model or its prompt cache. The separate [memory hardening setup](docs/pi-memory-hardening.md) preserves user and tool evidence and limits background review batches. Its activation has separate checks; these model settings do not apply that patch.

## Pi Subagents

`pi/.pi/agent/agents/Explore.md` overrides the built-in Explore helper from [pi-subagents](https://github.com/tintinweb/pi-subagents). It uses `ai-model-router/GPT-6 Luna` with low thinking for narrow read-only file and symbol searches. General-purpose and Plan inherit the main session model, now `GPT-6.1 Sol` with medium thinking. Delegate independent lookups, not the main decision or duplicate work. A manual model override is available for difficult tasks.

The helper excludes `canopy-status`, since SDK subagents share their parent's process ID and must not publish its dashboard status. The [Canopy extension](https://github.com/luiul/canopy/blob/main/extensions/canopy-status.ts) also accepts only interactive sessions. Apply the helper with `stow --no-folding pi`.

## Pi Model Picker

The global picker opens with seven scoped favorites. New sessions start on router Sol 6.1 medium. The apartment project inherits the same scope but keeps Argon high as its visual-task default. Resumed sessions retain their saved model.

Roles are short display names on existing model records. Pi shows each role and purpose beside the canonical model ID. They add no provider, extension, request, duplicate ID, or ranking system. Open `/model` or press `Ctrl+L`, then type a model or role. Tab switches between scoped favorites and all authenticated models. `/thinking` or `Shift+Tab` changes effort without changing model.

| Model | Role | Use | Startup effort |
| --- | --- | --- | --- |
| Router GPT-6.1 Terra | Daily | Coding and admin | High |
| Router Kimi K3.1 Pro | Code | Hard coding and debugging | High |
| Router GPT-6.1 Sol | Think | Hard problems and advice | Medium |
| Router GLM 5.3 | Budget | Lower-cost coding | High |
| Router GPT-6 Luna | Quick | Lookups and simple tasks | Low |
| Vertex Gemini 4 Hydrogen | Vision | Images, scans and floorplans | High |
| Router GLM 5.3 Flash | Helper | Summaries and memory checks | Off |

Sol 6.1 medium is the startup model and Think favorite. Terra high remains the Daily alternative. GLM remains the measured budget alternative, and Luna is for bounded work. Helper is not a deep code reviewer. Other specialists remain under Tab → all. Use exact provider/model IDs to select a specific route. If editor autocomplete expands a filter before submission, press Escape before Enter.

Grove owns router display names through its `overlay.json`. Native Vertex names use `modelOverrides` entries. Keep canonical IDs in settings and worker config. Direct Bedrock setup, region helpers, and SSO auto-refresh are retired. Stock Pi can still recognize its built-in Bedrock catalog through ambient AWS credentials; this setup does not suppress upstream providers. See [model value checks](docs/pi-model-value.md) for historical matched costs, acceptance checks, and limits.

## Pi Web Search

`pi/.pi/agent/web-search.json` keeps the normal workflow at `none`, so search adds no automatic summary model call. Provider selection and fallback stay automatic. Explicit summary workflows use `GLM 5.3 Flash:off`; curator query rewriting uses `GPT-6 Luna:low`. Preserve source prices, dates, versions, and URLs. Do not send private project details to public search.

Config discovery checks `PI_CODING_AGENT_DIR` first. Otherwise, when `XDG_CONFIG_HOME` is set, `$XDG_CONFIG_HOME/pi/web-search.json` can shadow the maintained agent config. Without that variable, `~/.pi/agent/web-search.json` takes priority over the legacy `~/.pi/web-search.json`. Run `node scripts/test-retired-bedrock.mjs --live` in the intended shell after deployment to check the effective model selectors without printing credentials. Merge only reviewed model keys into private config, and preserve other values.

A configured summary failure uses the package's deterministic fallback. Search evidence and final task decisions remain with the main agent.

## Agent Commands

Custom slash commands live in `pi/.pi/agent/prompts/`. These Pi prompt templates are symlinked to `~/.pi/agent/prompts/` and load in the next Pi session.

- `/proofread <message> [--context <text>] [--scratch] [--no-copy]` (pi only): proofreads and polishes a message in ASD-STE100 style and copies the final version to the clipboard. `--context`/`-c` marks everything after it as context only (e.g. a pasted Slack thread), never rewritten. `--no-copy`/`-n` skips the clipboard step. `--scratch`/`-s` also saves the full review to `~/scratch/`. Flags combine freely and work as trailing tokens: `/proofread lgtm, ship it --context <thread> -s`.
- `/scratch <what to write>`: writes text output to `~/scratch/<descriptive-name>.md`, prints the absolute path, and shows the content in chat. Example: `/scratch write a short summary of the incident timeline`.
- `/orca <task, context, or ticket URL>`: makes the current Pi session coordinate Orca workers for discovery, planning, review, or approved implementation. It preserves project approval and tracker rules. See the [Orca command workflow](orca/README.md#coordinate-a-task-with-orca).

Run `/reload` after changing prompt templates in an active session. These commands expand instructions for the agent; they do not enforce a security boundary.

Scratch files are opt-in everywhere (see the "Scratch Files" section in `pi/.pi/agent/AGENTS.md`): no tool writes to `~/scratch/` unless a command flag above says so, or the prompt contains the `scratch:` trigger.

## Snowflake CLI

The `snowflake` package stows `~/.snowflake/config.toml` with three connections (`default`, `staging`, `dev`) using browser SSO auth. All connection settings live in `config.toml`. The package is stowed with `--no-folding` so that Snowflake CLI runtime files (logs, cache) stay out of the repo.

## Brewfile

The Brewfile serves as a single source of truth for packages needed on a fresh machine.
Refresh it explicitly when package changes are in scope, then review the diff.
The pre-commit hook validates only and never rewrites or stages snapshots.

`brew bundle` natively handles these directives:

| Directive | What it installs                     |
| --------- | ------------------------------------ |
| `tap`     | Homebrew taps                        |
| `brew`    | Formulae                             |
| `cask`    | GUI apps                             |
| `vscode`  | VS Code extensions                   |
| `uv`      | Python tools (via `uv tool install`) |

Homebrew's installed version determines which additional directives `brew bundle dump` emits.
Review npm, uv, and VS Code entries rather than assuming an automatic commit refresh captured them.
`setup.sh` also supports existing `npm` entries through `npm install -g`.

To manually update the Brewfile:

```sh
brew bundle dump --file=brew/Brewfile --force
```

To restore packages from the Brewfile:

```sh
brew bundle --file=brew/Brewfile
grep '^npm ' brew/Brewfile | sed 's/^npm "\(.*\)"/\1/' | xargs -I{} npm install -g {}
```

## Commit safety and verification evidence

The pre-commit hook does not generate `example.env` or the Brewfile.
It validates the staged files and runs Gitleaks; a missing scanner or scan failure stops the commit.
Use a narrow reviewed exception for a real false positive, not a blanket `--no-verify` bypass.
Refresh `example.env` only when environment keys change, retaining key names and blank values without exposing real values.
Review both snapshots as ordinary changes.

After commit approval, normal commits can use explicit reviewed paths.
Before publication, check the actual commit against the approved path set:

```sh
git commit --only -m 'docs: clarify setup' -- README.md
node scripts/check-commit-scope.mjs HEAD README.md
```

The scope check is read-only and requires an exact path set.
It does not approve commit or publication, and it rejects merge commits, which need their own integration review.
Use an isolated source worktree and one publication owner to avoid concurrent index edits.
A local check is not server-side branch protection.
The scope checker validates paths, not whether every changed line was approved; inspect the full commit diff too.
The dotenv filename gate also blocks deletion of an already tracked secret file.
Treat removal of such a file as a separately reviewed incident action, not a routine hook bypass.

Run the safety tests from this repository root:

```sh
node scripts/test-commit-safety.mjs
node scripts/test-worktree-policy.mjs
```

Tests use disposable Git repositories and fake snapshot commands, never the live `.env` or Homebrew state.
The [contract and evidence template](docs/contract-and-evidence-template.md) provides a concise ticket/PR checklist for high-risk changes.
Do not place confidential data or spend estimates in public evidence.

## `upgrade-tools`

The `upgrade-tools` shell function (defined in `zsh/.zsh_config/funcs.zsh`) upgrades everything in one go: Homebrew, `uv` tools, and npm globals. Missing tools are skipped rather than failing. Pass `--check` (or `-c`) for a dry-run preview of what is outdated.

## Pre-commit Hook

The pre-commit hook validates staged names and requires [Gitleaks](https://github.com/gitleaks/gitleaks) (`gitleaks protect --staged`) to scan for secrets.
It never reads real dotenv values, refreshes snapshots, or stages extra files.
Real `.env` and `.env.*` filenames are blocked; `.env.example` and `.env.sample` remain subject to scanning.
A missing scanner or a scan error blocks the commit.
Review false positives and use a narrow documented scanner exception rather than bypassing all checks.

Pi agent activity is shown in Orca and Canopy. Pi desktop notifications and Claude Code configs are no longer part of this setup.

Verification from the repository root:

```sh
bun scripts/test-retired-claude-config.ts
```
