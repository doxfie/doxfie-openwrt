#!/bin/sh
# Run on OpenWrt. Use synthetic apk events, without modifying installed packages.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d /tmp/dx-progress.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
sed '/^# The installer also runs/,$d' install.sh >"$tmp/display"
. "$tmp/display"
trap 'stop_spinner; rm -rf "$tmp"' EXIT
cat >"$tmp/apk" <<'EOF'
#!/bin/sh
query="--network=no query --from repositories --fields version,file-size"
case "$*" in
  "$query demo"|"$query long-package-name-test") ;;
  *) exit 1 ;;
esac
printf 'Version: 1.0\nFile-Size: 1048576\n'
EOF
chmod +x "$tmp/apk"
PATH="$tmp:$PATH"

transaction() {
  [ "$1" = --progress-fd ] && [ "$2" = 5 ] || return 7
  echo '( 1/12) Installing demo (1.0)'
  echo '524288/4000000 install' >&5
  sleep 1
  echo '1048576/4000000 install' >&5
  echo '( 2/12) Installing long-package-name-test (1.0)'
  echo '1114112/4000000 install' >&5
  echo '1376256/4000000 install' >&5
  sleep 1
  echo '1638400/4000000 install' >&5
  sleep 1
  echo 'ERROR: long-package-name-test-1.0: Connection aborted' >&2
  echo '( 3/12) Installing other (1.0)'
  return 17
}

interactive=1
green=
for n in 1 2 3 4 5 6 7 8 9 10; do
  busy test >/dev/null 3>/dev/null
  stop_spinner 3>/dev/null
done
[ ! -e "$tmp/render" ]
rc=0
packages transaction >"$tmp/log" 3>"$tmp/ui" || rc=$?
[ "$rc" = 17 ] && [ -z "$spinner" ] || exit 1
grep -q 'Connection aborted' "$tmp/log"
grep -q 'Ошибка установки пакета long-package-name-test' "$tmp/ui"
! grep -q '4000000 install' "$tmp/log" || exit 1
grep -Fq 'demo               [⣶⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀]   512 КБ /   1.0 МБ' "$tmp/ui"
grep -Fq 'long-package-name… [⣿⣷⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀]   256 КБ /   1.0 МБ' "$tmp/ui"
grep -Eq '[1-9][0-9]* КБ/с' "$tmp/ui"

# Component archives use the byte sizes from the pinned release.
mkdir "$tmp/components"
echo 'xray-core 1 1 index hash 2048 4000 identity' >"$tmp/components/plan"
dd if=/dev/zero of="$tmp/components/xray-core-1.apk" bs=1024 count=1 2>/dev/null
green=$(printf '\033[32m')
busy test components 3>"$tmp/color" >/dev/null
sleep 1
stop_spinner 3>/dev/null
grep -Fq "$(printf 'xray-core          [\033[32m⣿⣿⣿⣿⣿⣿⣿⣿⣿⠀⠀⠀⠀⠀⠀⠀⠀⠀\033[0m]     1 КБ /     2 КБ')" "$tmp/color"
interactive=0
packages echo quiet >"$tmp/log" 3>"$tmp/plain"
[ ! -s "$tmp/plain" ]
grep -qx quiet "$tmp/log"
echo 'ok install progress'
