#!/bin/sh
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
	printf '%s\n' "Usage: $0 /path/to/OpenWrt-SDK/staging_dir/host/bin/apk [output-directory]" >&2
	exit 2
fi
apk=$(realpath "$1")
project=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
source="$project/luci-app-doxfie"
output=$(realpath -m "${2:-$project/dist}")
stage=$(mktemp -d)
trap 'find "$stage" -depth -delete' EXIT
mkdir -p "$output" "$stage/package"
cp -R "$source/root/." "$stage/package/"
if [ -n "${DOXFIE_COMPONENT_LOCK:-}" ]; then
	[ -s "$DOXFIE_COMPONENT_LOCK" ] || exit 1
	cp "$DOXFIE_COMPONENT_LOCK" "$stage/package/usr/share/doxfie/components.lock"
fi
mkdir -p "$stage/package/www"
cp -R "$source/htdocs/." "$stage/package/www/"
find "$stage/package" -type d -exec chmod 755 {} +
find "$stage/package" -type f -exec chmod 644 {} +
chmod 755 "$stage/package/usr/libexec/"doxfie-* "$stage/package/etc/uci-defaults/91-doxfie"
chmod 755 "$stage/package/etc/init.d/doxfie-support" "$stage/package/etc/init.d/doxfie-schedule" "$stage/package/etc/init.d/doxfie-components"

version=$(sed -n 's/^PKG_VERSION:=//p' "$source/Makefile" | tr -d '\r')
release=$(sed -n 's/^PKG_RELEASE:=//p' "$source/Makefile" | tr -d '\r')
deps=$(sed -n 's/^LUCI_DEPENDS:=//p' "$source/Makefile" | tr -d '+\r')
name=luci-app-doxfie
bundle="$name-$version-r$release.apk"
cat >"$stage/post-install" <<'POST'
#!/bin/sh
if [ -z "${IPKG_INSTROOT:-}" ]; then
	[ ! -s /etc/uci-defaults/91-doxfie ] || {
		/etc/uci-defaults/91-doxfie || exit 1
		rm -f /etc/uci-defaults/91-doxfie
	}
	rm -f /tmp/luci-indexcache.*.json
fi
exit 0
POST
cat >"$stage/post-upgrade" <<'POST'
#!/bin/sh
[ -z "${IPKG_INSTROOT:-}" ] || exit 0
# Upgrades keep the existing baseline, other cron entries and PassWall2 menu preference.
rm -f /etc/uci-defaults/91-doxfie /tmp/luci-indexcache.*.json
[ -s /www/luci-static/resources/view/doxfie/dashboard.js ] || exit 1
/usr/bin/ucode /usr/libexec/doxfie-worker --upgrade || exit 1
/usr/libexec/doxfie-cron --install || exit 1
/etc/init.d/rpcd reload || exit 1
if /etc/init.d/doxfie-support enabled; then
	/etc/init.d/doxfie-support restart
fi
POST
cat >"$stage/pre-deinstall" <<'PRE'
#!/bin/sh
[ -z "${IPKG_INSTROOT:-}" ] || exit 0
/usr/libexec/doxfie-cron --remove
# Nothing checks the country without the package. Open Claude and remove the bot token.
nft flush set inet fw4 doxfie_guard_on 2>/dev/null
rm -f /etc/doxfie-guard.json
exit 0
PRE
if [ -n "${DOXFIE_APK_SIGNING_KEY:-}" ]; then
	set -- --sign-key "$DOXFIE_APK_SIGNING_KEY"
else
	set --
fi
set -- "$apk" mkpkg --info "name:$name" --info "version:$version-r$release" \
	--info 'arch:noarch' --info "depends:$deps" --info 'description:Doxfie for OpenWrt' \
	--script "post-upgrade:$stage/post-upgrade" --script "post-install:$stage/post-install" \
	--script "pre-deinstall:$stage/pre-deinstall" --files "$stage/package" --output "$output/$bundle" "$@"
if [ "$(id -u)" = 0 ]; then
	chown -R 0:0 "$stage/package"
	"$@"
else
	fakeroot="$(dirname "$apk")/fakeroot"
	[ -x "$fakeroot" ] || { printf '%s\n' 'OpenWrt SDK fakeroot is missing' >&2; exit 2; }
	STAGING_DIR_HOST="$(dirname "$(dirname "$apk")")" "$fakeroot" sh -ec 'tree=$1; shift; chown -R 0:0 "$tree"; exec "$@"' _ "$stage/package" "$@"
fi
(cd "$output" && sha256sum "$bundle" >"$bundle.sha256")
printf '%s\n' "$output/$bundle"
