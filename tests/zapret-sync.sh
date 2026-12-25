#!/bin/sh
# The installer runs before /usr/libexec exists. Embed the package functions verbatim.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sync() {
  source=luci-app-doxfie/root/usr/libexec/$1
  case "$3" in block) pattern="/^$2() {\$/,/^}\$/" ;; line) pattern="/^$2() { .* }\$/" ;; esac
  sed -n "$pattern p" "$source" >"$tmp/function"
  sed -n "$pattern p" install.sh >"$tmp/current"
  [ -s "$tmp/function" ] && [ -s "$tmp/current" ] || { echo "$2 not found" >&2; exit 1; }
  if cmp -s "$tmp/function" "$tmp/current"; then return; fi
  if [ "$write" != --write ]; then
    echo "$2 differs. Run sh tests/zapret-sync.sh --write" >&2
    exit 1
  fi
  sed -e "/^$2() {/r $tmp/function" -e "$pattern d" install.sh >"$tmp/install"
  sh -n "$tmp/install"
  cat "$tmp/install" >install.sh
}
write=${1:-}
sync doxfie-zapret ensure_zapret_exclusions block
sync doxfie-components install_lock block
sync doxfie-components install_unlock line
