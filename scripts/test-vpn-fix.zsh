#!/bin/zsh -f
# Isolated tests for vpn-fix in zsh/.zsh_config/funcs_vpn.zsh.
# Uses temp directories and stub binaries; never touches real Zscaler or opens apps.
emulate -L zsh
setopt errexit nounset pipefail

repo=${0:A:h:h}
source "$repo/zsh/.zsh_config/funcs_vpn.zsh"

fixture=$(mktemp -d "${TMPDIR:-/tmp}/test-vpn-fix.XXXXXX")
trap 'command rm -rf -- "$fixture"' EXIT
trap 'exit 130' INT TERM
fixture=${fixture:A}

mkdir -p "$fixture/bin" "$fixture/sys/log-test" "$fixture/tray"
export PATH="$fixture/bin:$PATH"
export VPN_FIX_ZSCALER_SYS_DIR="$fixture/sys"
export VPN_FIX_ZSCALER_TRAY_DIR="$fixture/tray"
export VPN_FIX_PROBE_URL="https://internal.example.test/health"
export VPN_FIX_POLL_INTERVAL=0
export VPN_FIX_SETTLE_WAIT=0
export VPN_FIX_AUTH_TIMEOUT=3
export VPN_FIX_TUNNEL_TIMEOUT=3
export VPN_FIX_CALL_LOG="$fixture/calls"

cat > "$fixture/bin/ifconfig" <<'EOF'
#!/bin/zsh -f
if [[ ${VPN_FIX_AWDL_UP:-0} == 1 ]]; then
	print -r -- 'awdl0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500'
else
	print -r -- 'awdl0: flags=8822<BROADCAST,SMART,SIMPLEX,MULTICAST> mtu 1500'
fi
EOF

cat > "$fixture/bin/sudo" <<'EOF'
#!/bin/zsh -f
print -r -- "sudo:$*" >> "$VPN_FIX_CALL_LOG"
if [[ "$*" == "ifconfig awdl0 down" ]]; then
	export VPN_FIX_AWDL_UP=0
fi
exit 0
EOF

cat > "$fixture/bin/pgrep" <<'EOF'
#!/bin/zsh -f
if [[ $2 == ZscalerTunnel && ${VPN_FIX_TUN_RUNNING:-1} == 1 ]]; then
	print -r -- '8228'
	exit 0
fi
if [[ $2 == Zscaler && ${VPN_FIX_TRAY_RUNNING:-1} == 1 ]]; then
	print -r -- '1671'
	exit 0
fi
exit 1
EOF

cat > "$fixture/bin/curl" <<'EOF'
#!/bin/zsh -f
print -n -- "${VPN_FIX_PROBE_CODE:-200}"
exit 0
EOF

cat > "$fixture/bin/launchctl" <<'EOF'
#!/bin/zsh -f
print -r -- "launchctl:$*" >> "$VPN_FIX_CALL_LOG"
if [[ ${VPN_FIX_ON_KICKSTART:-} == recover ]]; then
	cat > "$VPN_FIX_ZSCALER_SYS_DIR/log-test/ZSATunnel_2026.log" <<'LOG'
INF Ztunnel Started!!
    authstate = 0;
    brokerip = "147.161.137.242";
    zpn = 4;
    zpnTunProto = TLS;
LOG
fi
exit 0
EOF

cat > "$fixture/bin/open" <<'EOF'
#!/bin/zsh -f
print -r -- "open:$*" >> "$VPN_FIX_CALL_LOG"
if [[ ${VPN_FIX_ON_OPEN:-} == autoreauth_ok ]]; then
	print -r -- 'INF handleURLEvent processZPACookieRedirect' >> "$VPN_FIX_ZSCALER_TRAY_DIR/ZSATray_2026.log"
	cat > "$VPN_FIX_ZSCALER_SYS_DIR/log-test/ZSATunnel_2026.log" <<'LOG'
INF Ztunnel Started!!
    authstate = 0;
    brokerip = "147.161.137.242";
    zpn = 4;
    zpnTunProto = TLS;
LOG
elif [[ ${VPN_FIX_ON_OPEN:-} == wedge_42046 ]]; then
	print -r -- 'ERROR = 42046;' >> "$VPN_FIX_ZSCALER_TRAY_DIR/ZSATray_2026.log"
	# After kickstart recovers, next open succeeds
	export VPN_FIX_ON_OPEN=autoreauth_ok
fi
exit 0
EOF

cat > "$fixture/bin/osascript" <<'EOF'
#!/bin/zsh -f
print -r -- "osascript" >> "$VPN_FIX_CALL_LOG"
if [[ $* == *'button "REGISTER"'* ]]; then
	print -r -- 'clicked'
	if [[ ${VPN_FIX_ON_CLICK:-} == register_ok ]]; then
		cat > "$VPN_FIX_ZSCALER_SYS_DIR/log-test/ZSATunnel_2026.log" <<'LOG'
INF Ztunnel Started!!
    authstate = 0;
    brokerip = "147.161.137.242";
    zpn = 4;
    zpnTunProto = TLS;
LOG
	fi
else
	print -r -- 'none'
fi
exit 0
EOF

chmod +x "$fixture/bin/"*

count=0
assert_case() {
	local label=$1 expected_rc=$2 expected_out=$3
	shift 3
	: > "$VPN_FIX_CALL_LOG"
	local out rc=0
	out=$(vpn-fix "$@" 2>&1) || rc=$?
	if (( rc != expected_rc )); then
		print -u2 -r -- "FAIL: $label (expected rc=$expected_rc got $rc) out=$out"
		exit 1
	fi
	if [[ -n $expected_out && $out != *"$expected_out"* ]]; then
		print -u2 -r -- "FAIL: $label (missing '$expected_out') out=$out"
		exit 1
	fi
	(( ++count ))
	print -r -- "PASS: $label"
}

write_healthy() {
	cat > "$fixture/sys/log-test/ZSATunnel_2026.log" <<'LOG'
INF Ztunnel Started!!
    authstate = 0;
    brokerip = "147.161.137.242";
    zpn = 4;
    zpnTunProto = TLS;
LOG
	: > "$fixture/tray/ZSATray_2026.log"
}

write_broken() {
	cat > "$fixture/sys/log-test/ZSATunnel_2026.log" <<'LOG'
INF Ztunnel Started!!
    authstate = 1;
    brokerip = "";
    zpn = 60;
    zpnTunProto = UNKNOWN;
LOG
	: > "$fixture/tray/ZSATray_2026.log"
}

# 1. Help & unknown option
assert_case 'help prints usage' 0 'Usage: vpn-fix' --help
assert_case 'unknown option returns 2' 2 'unknown option' --bogus

# 2. Healthy status check
write_healthy
export VPN_FIX_AWDL_UP=0 VPN_FIX_PROBE_CODE=405
assert_case 'status healthy returns 0' 0 'ZPA probe: ok' --status

# 3. Broken status check returns 1
write_broken
export VPN_FIX_PROBE_CODE=000
assert_case 'status broken returns 1' 1 'authstate=1 zpn=60' --status

# 4. Already healthy fast-path does not restart or click
write_healthy
export VPN_FIX_PROBE_CODE=405
assert_case 'fast-path skips restart when healthy' 0 'already healthy'
[[ ! -s $VPN_FIX_CALL_LOG ]] || { print -u2 'FAIL: fast-path unexpectedly invoked external commands'; exit 1; }

# 5. Broken auth recovers on REGISTER click without launchctl kickstart
write_broken
export VPN_FIX_PROBE_CODE=405 VPN_FIX_ON_OPEN=none VPN_FIX_ON_CLICK=register_ok
assert_case 'broken auth recovers via REGISTER' 0 'Zscaler ZPA is up'
calls=$(<"$VPN_FIX_CALL_LOG")
[[ $calls != *launchctl* && $calls == *open:-a\ Zscaler* ]] || { print -u2 -r -- "FAIL: unexpected calls: $calls"; exit 1; }

# 6. Wedged 42046 triggers clean Tray kickstart and recovers on attempt 2
write_broken
export VPN_FIX_ON_OPEN=wedge_42046 VPN_FIX_ON_CLICK=none VPN_FIX_ON_KICKSTART=recover
assert_case '42046 wedge triggers kickstart and recovers' 0 'Zscaler ZPA'
calls=$(<"$VPN_FIX_CALL_LOG")
[[ $calls == *launchctl:kickstart* ]] || { print -u2 -r -- "FAIL: expected kickstart on 42046: $calls"; exit 1; }

# 7. awdl0 UP is brought down before recovery
write_healthy
export VPN_FIX_AWDL_UP=1 VPN_FIX_ON_OPEN=none VPN_FIX_ON_CLICK=none VPN_FIX_ON_KICKSTART=none
assert_case 'awdl0 up triggers sudo ifconfig down' 0 'taking it down'
calls=$(<"$VPN_FIX_CALL_LOG")
[[ $calls == *'sudo:ifconfig awdl0 down'* ]] || { print -u2 -r -- "FAIL: expected sudo ifconfig awdl0 down: $calls"; exit 1; }

print -r -- "$count vpn-fix tests passed."
