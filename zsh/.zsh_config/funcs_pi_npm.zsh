# `npm audit fix` for pi's own npm project.
#
# `pi update --extensions` manages packages (pi-mcp-adapter, context-mode,
# pi-hermes-memory, etc.) in a private npm project at ~/.pi/agent/npm --
# it has its own package.json/package-lock.json, separate from both the
# system global npm prefix (`npm -g`, which `npm audit` explicitly refuses
# to test -- EAUDITGLOBAL) and whatever directory you happen to be in.
#
# Running `npm audit fix` from a random cwd after `pi update --extensions`
# fails with ENOLOCK (no lockfile there) unless that cwd happens to be an
# unrelated npm project of its own. These functions target the right
# directory regardless of cwd.

typeset -g PI_NPM_DIR="${PI_NPM_DIR:-$HOME/.pi/agent/npm}"

_pi_npm_dir_check() {
	if [[ ! -f "$PI_NPM_DIR/package-lock.json" ]]; then
		print -P "%F{red}✗%f $PI_NPM_DIR/package-lock.json not found. Run: pi update --extensions"
		return 1
	fi
	return 0
}

# Show the audit report for pi's extensions, without fixing anything.
# Usage: pi-extensions-audit
pi-extensions-audit() {
	emulate -L zsh
	_pi_npm_dir_check || return 1
	(cd "$PI_NPM_DIR" && npm audit)
}

# Fix vulnerabilities in pi's extensions dependency tree.
# Usage: pi-extensions-audit-fix [--force]
pi-extensions-audit-fix() {
	emulate -L zsh
	_pi_npm_dir_check || return 1
	print -P "%F{blue}==>%f npm audit fix in $PI_NPM_DIR"
	local operation_exit=0 patch_exit=0
	(cd "$PI_NPM_DIR" && npm audit fix "$@") || operation_exit=$?
	# npm can replace package files before reporting unresolved vulnerabilities.
	pi-resources-patch || patch_exit=$?
	if (( operation_exit != 0 )); then
		(( patch_exit == 0 )) || print -u2 -- "Resource patch recovery also failed ($patch_exit). ctx tools remain blocked."
		return "$operation_exit"
	fi
	return "$patch_exit"
}

# Reapply and verify the version-checked patch after any reinstall attempt.
pi-resources-patch() {
	emulate -L zsh
	local patcher="$HOME/dotfiles/scripts/patch-context-mode.mjs"
	command node "$patcher" --apply --package-dir "$PI_NPM_DIR/node_modules/context-mode" || return
	command node "$patcher" --check --package-dir "$PI_NPM_DIR/node_modules/context-mode"
}

# Update pi's extensions, then immediately audit-fix the result -- the
# single command for the `pi update --extensions` -> vulnerabilities ->
# fix loop that previously required knowing to cd into ~/.pi/agent/npm.
# Usage: pi-extensions-upgrade
pi-extensions-upgrade() {
	emulate -L zsh
	command -v pi &>/dev/null || { print -P "%F{red}✗%f pi not found"; return 1 }
	local update_exit=0 patch_exit=0
	pi update --extensions || update_exit=$?
	if (( update_exit != 0 )); then
		# A partial update can replace the patch even when another package fails.
		pi-resources-patch || patch_exit=$?
		(( patch_exit == 0 )) || print -u2 -- "Resource patch recovery also failed ($patch_exit). ctx tools remain blocked."
		return "$update_exit"
	fi
	pi-extensions-audit-fix
}

# Update Pi-Bolt, keep the context-mode patch applied, and recompile extensions.
# Usage: pi-bolt-upgrade [pi-bolt update args...]
pi-bolt-upgrade() {
	emulate -L zsh
	command -v pi-bolt &>/dev/null || { print -P "%F{red}✗%f pi-bolt not found"; return 1 }
	if (( ${@[(Ie)--help]} || ${@[(Ie)-h]} )); then
		pi-bolt update "$@"
		return
	fi
	if (( $# == 1 )) && [[ "$1" == --models ]]; then
		pi-bolt update --models
		return
	fi
	local update_exit=0 patch_exit=0
	pi-bolt update "$@" || update_exit=$?
	# A partial --all or --extensions update can replace context-mode before failing.
	pi-resources-patch || patch_exit=$?
	if (( update_exit != 0 )); then
		(( patch_exit == 0 )) || print -u2 -- "Resource patch recovery also failed ($patch_exit). ctx tools remain blocked."
		return "$update_exit"
	fi
	(( patch_exit == 0 )) || return "$patch_exit"
	pi-bolt compile || return
	print -P "%F{yellow}!%f Restart running Pi-Bolt sessions to use the updated build."
}
