#!/bin/sh
# Run with sh on a disposable OpenWrt VM or container. No network, PassWall2 is not touched.
set -eu
umask 077
cd "$(dirname "$0")/.."
src=$PWD/luci-app-doxfie/root/usr/libexec/doxfie-components
lock=/tmp/doxfie-install.lock
[ ! -e "$lock" ] && [ ! -e /etc/doxfie-components/state ] || exit 1
tmp=$(mktemp -d /tmp/dx-lock-test.XXXXXX)
trap 'rm -rf "$tmp" "$lock"' EXIT

cat >"$tmp/holder" <<EOF
. $src
install_lock || exit 1
trap install_unlock EXIT
trap 'exit 1' HUP INT TERM
: >$tmp/held
sleep 2
EOF
take() { sh -c ". $src; install_lock"; }

for signal in HUP TERM INT KILL; do
	rm -f "$tmp/held"
	sh "$tmp/holder" &
	pid=$!
	n=0
	while [ ! -e "$tmp/held" ] && [ "$n" -lt 5 ]; do sleep 1; n=$((n + 1)); done
	! take || { echo "$signal: a held lock was taken"; exit 1; }
	kill -"$signal" "$pid"
	wait "$pid" 2>/dev/null || true
	if [ "$signal" = KILL ]; then
		[ -d "$lock" ] || exit 1
		take
		rm -f "$lock/owner"
		rmdir "$lock"
	else
		[ ! -d "$lock" ] || { echo "$signal: the lock was left"; exit 1; }
	fi
	echo "ok lock after $signal"
done

# Another process with the same pid is not the owner.
mkdir "$lock"
echo "$$ 1" >"$lock/owner"
take
rm -rf "$lock"
# Versions before 1.1.29 leave no owner. Such a lock may still be in use.
mkdir "$lock"
! take || exit 1
touch -d "$(date -d "@$(($(date +%s) - 3600))" '+%Y-%m-%d %H:%M:%S')" "$lock"
take
rm -rf "$lock"
echo 'ok stale locks'

# A damaged snapshot must not stop the VPN, and an unfinished rollback must bring it back.
sed "s|/etc/init.d/passwall2 stop >/dev/null 2>&1|echo stop >>$tmp/log|" "$src" >"$tmp/components"
cat >"$tmp/rollback" <<EOF
. $tmp/components
component_prev=$tmp/prev
component_state=$tmp/state
component_forget() { rm -f $tmp/state; }
component_restart() { echo restart >>$tmp/log; }
component_rollback 2>$tmp/message
EOF
mkdir "$tmp/prev"
echo data >"$tmp/prev/world"
echo damaged >"$tmp/prev/sums"
: >"$tmp/state"
! sh "$tmp/rollback" || exit 1
[ ! -e "$tmp/log" ] && [ ! -e "$tmp/state" ] && grep -q 'повреждена' "$tmp/message" || exit 1
echo 'ok damaged snapshot'
(cd "$tmp/prev" && sha256sum world >sums)
: >"$tmp/state"
! sh "$tmp/rollback" || exit 1
[ "$(tr '\n' ' ' <"$tmp/log")" = 'stop restart ' ] && [ -e "$tmp/state" ] || exit 1
echo 'ok failed rollback'
