# Zscaler ZPA recovery and health check helpers.
# Fixes two Zscaler 4.8.0.311 issues seen on macOS:
#   1. Clicking RETRY near REGISTER restarts ZSATunnel mid-registration, so it drops
#      the incoming signed cert ("return from update config as tunnel has not started yet").
#   2. Repeated REGISTER clicks or stale auth state can wedge ZSATray with ERROR 42046
#      ("zpa auth already being processed"), requiring a Tray kickstart before registering.

_vpn_fix_newest_log() {
	local dir=$1 pattern=$2
	local -a files=()
	files=("$dir"/${~pattern}(N.om))
	(( $#files )) && print -r -- "${files[1]}"
}

_vpn_fix_tunnel_log() {
	local sys_dir=${VPN_FIX_ZSCALER_SYS_DIR:-/Library/Application Support/Zscaler}
	local -a files=()
	files=("$sys_dir"/log-*/ZSATunnel_*.log(N.om))
	(( $#files )) && print -r -- "${files[1]}"
}

_vpn_fix_tray_log() {
	local tray_dir=${VPN_FIX_ZSCALER_TRAY_DIR:-$HOME/Library/Application Support/com.zscaler.zscaler}
	_vpn_fix_newest_log "$tray_dir" 'ZSATray_*.log'
}

_vpn_fix_tunnel_state() {
	local tlog=$1
	[[ -r $tlog ]] || return 1
	command tail -n 500 -- "$tlog" 2>/dev/null | command awk '
		/authstate =/ { gsub(/[^0-9]/, "", $NF); auth = $NF }
		/zpn =/ { gsub(/[^0-9]/, "", $NF); zpn = $NF }
		/brokerip =/ {
			val = $0
			sub(/.*brokerip = "/, "", val)
			sub(/".*/, "", val)
			broker = val
		}
		/zpnTunProto =/ {
			val = $0
			sub(/.*zpnTunProto = /, "", val)
			sub(/;.*/, "", val)
			proto = val
		}
		END {
			printf "%s|%s|%s|%s\n", auth, zpn, broker, proto
		}
	'
}

_vpn_fix_awdl_up() {
	local out
	out=$(command ifconfig awdl0 2>/dev/null) || return 1
	[[ $out == *'<'(UP|RUNNING)(','|'>')* || $out == *','(UP|RUNNING)(','|'>')* ]]
}

_vpn_fix_probe() {
	local probe_url=${VPN_FIX_PROBE_URL:-https://ai-model-router-api.eu.foundations.prod.int.hellofresh.io}
	local code
	code=$(command curl -sI --max-time 4 -o /dev/null -w '%{http_code}' -- "$probe_url" 2>/dev/null) || code=000
	[[ $code != 000 && -n $code ]]
}

_vpn_fix_wait_tunnel_ready() {
	local timeout=${1:-20}
	local poll=${VPN_FIX_POLL_INTERVAL:-1}
	local tlog pid line
	local -i elapsed=0
	while (( elapsed < timeout )); do
		pid=$(command pgrep -x ZscalerTunnel 2>/dev/null | command head -n 1)
		tlog=$(_vpn_fix_tunnel_log)
		if [[ -n $pid && -r $tlog ]]; then
			if command grep -q 'Ztunnel Started!!\|isZTunnelStartCompleted' -- "$tlog" 2>/dev/null; then
				return 0
			fi
		fi
		command sleep "$poll"
		(( elapsed += 1 ))
	done
	return 1
}

_vpn_fix_kickstart_tray() {
	local wait_timeout=${1:-20}
	local poll=${VPN_FIX_POLL_INTERVAL:-1}
	local label=${VPN_FIX_TRAY_SERVICE:-gui/$UID/com.zscaler.tray}
	command launchctl kickstart -k "$label" >/dev/null 2>&1 || {
		command pkill -x Zscaler >/dev/null 2>&1 || true
		command sleep "$poll"
		command open -a Zscaler >/dev/null 2>&1 || return 1
	}
	local -i elapsed=0
	while (( elapsed < wait_timeout )); do
		if command pgrep -x Zscaler >/dev/null 2>&1; then
			break
		fi
		command sleep "$poll"
		(( elapsed += 1 ))
	done
	_vpn_fix_wait_tunnel_ready "$wait_timeout"
}

_vpn_fix_dismiss_alert() {
	command osascript -e '
		tell application "System Events"
			if not (exists process "Zscaler") then return "no-process"
			tell process "Zscaler"
				if (count of windows) is 0 then return "no-window"
				try
					if exists sheet 1 of window 1 then
						if exists button "OK" of sheet 1 of window 1 then
							click button "OK" of sheet 1 of window 1
							return "dismissed-ok"
						else if exists button 1 of sheet 1 of window 1 then
							click button 1 of sheet 1 of window 1
							return "dismissed-sheet"
						end if
					end if
				end try
				try
					if exists button "OK" of window 1 then
						click button "OK" of window 1
						return "dismissed-win-ok"
					end if
				end try
			end tell
		end tell
		return "none"
	' >/dev/null 2>&1 || true
}

_vpn_fix_click_register() {
	command osascript -e '
		tell application "System Events"
			if not (exists process "Zscaler") then return "no-process"
			tell process "Zscaler"
				if (count of windows) is 0 then return "no-window"
				try
					if exists button "REGISTER" of scroll area 1 of window 1 then
						click button "REGISTER" of scroll area 1 of window 1
						return "clicked"
					end if
				end try
				try
					if exists button "Reauthenticate" of scroll area 1 of window 1 then
						click button "Reauthenticate" of scroll area 1 of window 1
						return "clicked-reauth"
					end if
				end try
			end tell
		end tell
		return "no-button"
	' 2>/dev/null
}

vpn-fix() {
	emulate -L zsh
	setopt nounset pipefail

	local mode=fix
	local -i force=0 restart=0
	local arg
	for arg in "$@"; do
		case $arg in
		-h|--help)
			cat <<-'EOF'
			Usage: vpn-fix [--status | --restart | --force | --help]

			Recover Zscaler ZPA when auth expires or ZSATray/ZSATunnel gets wedged.
			  --status, -s   Show read-only awdl0, ZSATunnel, and ZPA probe status
			  --restart, -r  Restart Zscaler Tray, wait for ZSATunnel readiness, then register
			  --force, -f    Run registration even if ZPA already reports connected
			  --help, -h     Show this help
			EOF
			return 0
			;;
		-s|--status) mode=status ;;
		-r|--restart) restart=1 ;;
		-f|--force) force=1 ;;
		*)
			print -u2 -r -- "vpn-fix: unknown option: $arg"
			return 2
			;;
		esac
	done

	local tlog traylog state authstate zpn broker proto
	local -i awdl_up=0 probe_ok=0 tun_up=0
	local poll=${VPN_FIX_POLL_INTERVAL:-1}
	local settle_wait=${VPN_FIX_SETTLE_WAIT:-2}
	local auth_timeout=${VPN_FIX_AUTH_TIMEOUT:-35}
	local tunnel_timeout=${VPN_FIX_TUNNEL_TIMEOUT:-20}

	tlog=$(_vpn_fix_tunnel_log)
	traylog=$(_vpn_fix_tray_log)
	if [[ -n $tlog ]]; then
		state=$(_vpn_fix_tunnel_state "$tlog")
	else
		state='|||'
	fi
	authstate=${state%%|*}
	state=${state#*|}
	zpn=${state%%|*}
	state=${state#*|}
	broker=${state%%|*}
	proto=${state#*|}

	_vpn_fix_awdl_up && awdl_up=1
	command pgrep -x ZscalerTunnel >/dev/null 2>&1 && tun_up=1
	_vpn_fix_probe && probe_ok=1

	if [[ $mode == status ]]; then
		print -r -- "awdl0: $( (( awdl_up )) && print -r UP || print -r down )"
		print -r -- "ZscalerTunnel: $( (( tun_up )) && print -r running || print -r stopped )"
		print -r -- "ZPA state: authstate=${authstate:-?} zpn=${zpn:-?} broker=${broker:-none} proto=${proto:-?}"
		print -r -- "ZPA probe: $( (( probe_ok )) && print -r ok || print -r failed )"
		if (( awdl_up == 0 && tun_up == 1 && probe_ok == 1 )) && [[ $authstate == 0 && $zpn == 4 ]]; then
			return 0
		fi
		return 1
	fi

	if (( awdl_up )); then
		print -r -- 'awdl0 is up; taking it down...'
		if ! command sudo ifconfig awdl0 down; then
			print -u2 -- 'Warning: could not bring awdl0 down; continuing with Zscaler recovery.'
		fi
	fi

	if (( ! restart && ! force && tun_up && probe_ok )) && [[ $authstate == 0 && $zpn == 4 ]]; then
		print -r -- "Zscaler ZPA is already healthy (broker=${broker:-?}, proto=${proto:-?})."
		return 0
	fi

	if (( restart )) || ! command pgrep -x Zscaler >/dev/null 2>&1 || (( ! tun_up )); then
		print -r -- 'Ensuring Zscaler Tray and ZSATunnel are cleanly started...'
		_vpn_fix_kickstart_tray "$tunnel_timeout" || {
			print -u2 -- 'Error: Zscaler failed to start.'
			return 1
		}
		tlog=$(_vpn_fix_tunnel_log)
		traylog=$(_vpn_fix_tray_log)
		if (( ! force )); then
			state=$(_vpn_fix_tunnel_state "$tlog")
			authstate=${state%%|*}
			state=${state#*|}
			zpn=${state%%|*}
			state=${state#*|}
			broker=${state%%|*}
			proto=${state#*|}
			if [[ $authstate == 0 && $zpn == 4 ]] && _vpn_fix_probe; then
				print -r -- "Zscaler ZPA connected (broker=${broker:-?}, proto=${proto:-?})."
				return 0
			fi
		fi
	fi

	local -i attempt=1 restarted_on_wedge=$restart
	local -i offset=0 elapsed=0 triggered=0 wedged=0
	local new_lines click_res
	while (( attempt <= 2 )); do
		traylog=$(_vpn_fix_tray_log)
		offset=0
		if [[ -r $traylog ]]; then
			offset=$(command wc -l < "$traylog" 2>/dev/null) || offset=0
			offset=${offset// /}
		fi

		_vpn_fix_dismiss_alert
		print -r -- "Triggering Zscaler ZPA registration (attempt $attempt, without RETRY)..."
		command open -a Zscaler >/dev/null 2>&1 || true
		command sleep "$settle_wait"

		triggered=0
		if [[ -r $traylog ]]; then
			new_lines=$(command tail -n "+$(( offset + 1 ))" -- "$traylog" 2>/dev/null) || new_lines=''
			if [[ $new_lines == *(processZPACookieRedirect|apiRegisterWithZPA|autoreauthTriggeredT)* ]]; then
				triggered=1
			fi
		fi
		if (( ! triggered )); then
			click_res=$(_vpn_fix_click_register)
			if [[ $click_res == no-button ]]; then
				_vpn_fix_dismiss_alert
				click_res=$(_vpn_fix_click_register)
			fi
		fi

		elapsed=0
		wedged=0
		while (( elapsed < auth_timeout )); do
			tlog=$(_vpn_fix_tunnel_log)
			if [[ -r $tlog ]]; then
				state=$(_vpn_fix_tunnel_state "$tlog")
				authstate=${state%%|*}
				state=${state#*|}
				zpn=${state%%|*}
				state=${state#*|}
				broker=${state%%|*}
				proto=${state#*|}
				if [[ $authstate == 0 && $zpn == 4 ]]; then
					if _vpn_fix_probe; then
						print -r -- "Zscaler ZPA is up (broker=${broker:-?}, proto=${proto:-?})."
						return 0
					fi
				fi
			fi
			if [[ -r $traylog ]]; then
				new_lines=$(command tail -n "+$(( offset + 1 ))" -- "$traylog" 2>/dev/null) || new_lines=''
				if [[ $new_lines == *('ERROR = 42046'|'zpa auth already being processed'|'Recieved empty signed certificate')* ]]; then
					wedged=1
					break
				fi
			fi
			command sleep "$poll"
			(( elapsed += 1 ))
		done

		if (( ! restarted_on_wedge && attempt == 1 )); then
			if (( wedged )); then
				print -r -- 'Zscaler auth wedged (42046 / stale state); restarting Tray cleanly...'
			else
				print -r -- 'Zscaler registration timed out; restarting Tray cleanly and retrying once...'
			fi
			_vpn_fix_kickstart_tray "$tunnel_timeout" || {
				print -u2 -- 'Error: Zscaler Tray restart failed.'
				return 1
			}
			restarted_on_wedge=1
			(( attempt += 1 ))
			continue
		fi
		break
	done

	print -u2 -- 'Error: Zscaler ZPA did not reach authenticated forwarding state. Check Brave for an Okta login prompt.'
	return 1
}
