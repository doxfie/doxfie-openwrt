#!/bin/sh
# Run with sh on a disposable OpenWrt VM with DoxfieVPN, PassWall2 and Xray. No network.
# It damages the installed packages on purpose and restores them from the snapshot.
set -eu
umask 077
cd "$(dirname "$0")/.."
src=$PWD/luci-app-doxfie/root/usr/libexec
[ ! -e /etc/doxfie-components/state ] || exit 1
. "$src/doxfie-components"
component_work=$(mktemp -d /tmp/dx-components-test.XXXXXX)
trap 'rm -rf /tmp/dx-components-test.*' EXIT

geo=/usr/share/v2ray/geosite.dat
printf 'telegram\nYouTube\n' >"$component_work/codes"
echo no-such-category >"$component_work/extra"
lua "$src/doxfie-geo-slim" "$geo" "$component_work/slim" "$component_work/codes" "$component_work/extra"
lua "$src/doxfie-geo-slim" "$component_work/slim" "$component_work/again" "$component_work/codes" "$component_work/extra"
cmp "$component_work/slim" "$component_work/again"
[ "$(wc -c <"$component_work/slim")" -lt "$(wc -c <"$geo")" ]
echo 'ok selected categories'
if lua "$src/doxfie-geo-slim" "$geo" "$component_work/again" "$component_work/extra" /dev/null 2>/dev/null; then exit 1; fi
head -c "$(($(wc -c <"$component_work/slim") - 1))" "$component_work/slim" >"$component_work/cut"
if lua "$src/doxfie-geo-slim" "$component_work/cut" "$component_work/again" "$component_work/codes" /dev/null 2>/dev/null; then exit 1; fi
echo 'ok missing category and truncated file'

sums() {
	{ find /usr/share/passwall2 /usr/lib/lua/luci /etc/config /lib/apk/db -type f ! -name lock
	  echo /usr/bin/xray; echo /etc/apk/world; } | sort | xargs sha256sum
}
# The package lists come from the installed set, plus one file of a "new" package.
apk() {
	case "$*" in
		*' manifest '*) echo 'sha256:0 usr/share/passwall2/dx-new-file' ;;
		*) command apk "$@" ;;
	esac
}
printf 'xray-core 1 x\nluci-app-passwall2 1 x\n' >"$component_work/plan"
sums >"$component_work/before"
component_snapshot 0
echo damaged >/usr/bin/xray.new && mv /usr/bin/xray.new /usr/bin/xray
echo new >/usr/share/passwall2/dx-new-file
echo partial >/usr/bin/.apk.0123456789
echo partial >/lib/apk/db/scripts.tar.gz.tmp.355
echo damaged >/usr/share/passwall2/app.sh
rm /usr/share/passwall2/utils.sh
echo damaged >/etc/config/passwall2
: >/lib/apk/db/installed
: >/etc/apk/world
component_restore
sums >"$component_work/after"
cmp "$component_work/before" "$component_work/after"
[ ! -e /lib/apk/db/scripts.tar.gz.tmp.355 ] && [ ! -e /usr/bin/.apk.0123456789 ] && [ -x /usr/bin/xray ] && [ -x /usr/share/passwall2/app.sh ]
echo 'ok restore'
# The interrupted restore starts over, and a damaged snapshot is refused.
component_intact
component_restore
sums | cmp "$component_work/before" -
echo x >>"$component_prev/world"
if component_intact; then exit 1; fi
sums | cmp "$component_work/before" -
component_forget
[ ! -e /etc/doxfie-components/state ] && [ ! -e /etc/doxfie-components/prev ]
echo 'ok repeated restore and damaged snapshot'
