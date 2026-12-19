#!/bin/sh
# The installer runs before /usr/libexec exists. Embed the package function verbatim.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
pattern='/^ensure_zapret_exclusions() {$/,/^}$/'
sed -n "$pattern p" luci-app-doxfie/root/usr/libexec/doxfie-zapret > "$tmp/function"
test -s "$tmp/function"
grep -qx '}' "$tmp/function"
sed -n "$pattern p" install.sh > "$tmp/current"
test -s "$tmp/current"
if cmp -s "$tmp/function" "$tmp/current"; then exit 0; fi
if [ "${1:-}" != --write ]; then
  echo 'Zapret exclusions differ. Run sh tests/zapret-sync.sh --write' >&2
  exit 1
fi
sed -e "/^ensure_zapret_exclusions() {$/r $tmp/function" -e "$pattern d" install.sh > "$tmp/install"
sh -n "$tmp/install"
cat "$tmp/install" > install.sh
