#!/bin/sh
# Run with sh on a disposable OpenWrt VM from the repository. No network or live UCI writes.
set -eu
umask 077
cd "$(dirname "$0")/.."
src=$PWD/luci-app-doxfie/root/usr/libexec
root=$(mktemp -d /tmp/dx-geo-test.XXXXXX)
trap 'rm -rf "$root"' EXIT
sed -n '/^# Только новая установка/,/^uci set passwall2.@global_rules\[0\].geosite_update/p' install.sh >"$root/schedule"
cp "$src/../share/ucode/doxfie/updates.uc" "$root/updates.uc"
cd "$root"
mkdir backup assets changes
uci() { /sbin/uci -c "$root" -P "$root/changes" "$@"; }
echo 'config global_rules' >passwall2
version=1.1.24-r1
. ./schedule
[ "$(uci get passwall2.@global_rules[0].update_week_mode)" = 7 ]
version=1.1.25-r1
. ./schedule
! uci -q get passwall2.@global_rules[0].update_week_mode || exit 1
[ "$(uci get passwall2.doxfie_updates.geo_time)" = 05:00 ]
[ "$(uci get passwall2.doxfie_updates.geo_enabled)" = 1 ]
ucode -e '
import { entries } from "./updates.uc";
const opts = { geo_enabled: "1", geo_time: "05:00" };
const ctx = { get_all: () => opts, get: () => null };
for (let managed in [true, false]) {
    const items = entries(ctx, { managed });
    assert(items.geo.enabled && !items.geo.native && items.geo.scheduled == "05:00");
    assert(items.presets_sync.enabled == managed && items.subscription_refresh.enabled == managed);
}
opts.presets_sync_enabled = "0";
assert(!entries(ctx, { managed: true }).presets_sync.enabled);
'

# The first 19 bytes alone are also a well-formed protobuf list.
printf '\012\021abcdefghijklmnopq\012\003xyz' >assets/geosite.dat
printf '\012\003abc' >assets/geoip.dat
(cd assets && sha256sum geoip.dat >../ip && sha256sum geosite.dat >../site)
touch backup/geoip.dat backup/geosite.dat backup/other
sed -e "s|/tmp/bak_v2ray|$root/backup|g;s|/tmp/doxfie-geo-pending|$root/pending|g" \
    -e "s|api.LOCK_PREFIX|\"$root/test\"|g" "$src/doxfie-geo-update" >cleanup
cat >run.lua <<'EOF'
local api = require("luci.passwall2.api")
local mode = os.getenv("MODE")
local run = api.exec_call
api.uci_get_c = function(_, key)
    if key == "v2ray_location_asset" then return "assets" end
    if mode == "http" then return "http://example.org/bad" end
end
api.exec_call = function(cmd, ...)
    if not cmd:match("^curl ") then return run(cmd, ...) end
    if mode == "missing" then return 22, "" end
    if mode == "invalid" then return 0, "<html>" end
    if mode == "wrong" and cmd:find("geosite.dat",1,true) then return 0, string.rep("0",64) end
    return run("cat " .. (cmd:find("geoip.dat",1,true) and "ip" or "site"))
end
local calls = 0
api.sys.exec = function()
    calls = calls + 1
    if mode == "down" or (mode == "restart" and calls > 1) then return "" end
    return "123"
end
local open = io.open
io.open = function(path, ...)
    if path == "/proc/123/cmdline" then return open("cmd") end
    if path == "/proc/123/stat" then return open("stat") end
    return open(path, ...)
end
local lstat = api.fs.lstat
api.fs.lstat = function(path, ...)
    local st = lstat(path, ...)
    if path:match("^assets/") and st then st.ctime = 1 end
    if mode == "stale" and path:match("/pending$") then st.ctime = 1 end
    return st
end
arg = {"--cleanup"}
dofile("cleanup")
EOF
printf 'xray\0run\0-c\0/tmp/etc/passwall2/acl/acl_default.json\0' >cmd
awk 'BEGIN { for(i=1;i<=22;i++) printf "1 " }' >stat
check() {
    rc=0
    MODE="$1" lua run.lua || rc=$?
    [ "$rc" = "$2" ] || { echo "$1: exit $rc, expected $2"; exit 1; }
    if [ "$rc" = 0 ]; then
        [ ! -e backup/geoip.dat ] && [ ! -e backup/geosite.dat ] || exit 1
    else
        [ -f backup/geoip.dat ] && [ -f backup/geosite.dat ] || exit 1
    fi
    [ -f backup/other ]
    echo "ok $1"
}
check missing 1
check invalid 1
check wrong 1
check http 1
check down 2
check restart 2
lua -e '
local n = require("nixio")
local f = assert(n.open("test_sub_rule.lock", "w+"))
assert(f:lock("tlock"))
assert(os.execute("MODE=valid lua run.lua; test $? = 2") == 0)
f:close()
'
[ -f backup/geoip.dat ] && [ -f backup/geosite.dat ] || exit 1
echo "ok lock"
mv assets/geosite.dat full
head -c 19 full >assets/geosite.dat
check boundary 1
mv full assets/geosite.dat
mkdir pending
check pending 1
check stale 0
[ ! -d pending ]
touch backup/geoip.dat backup/geosite.dat
check valid 0

# Test the scheduler's actual backoff without dispatching other jobs.
sed -n '/^status=\$?/,$p' "$src/doxfie-cron" | sed \
    -e "s|/tmp/bak_v2ray|$root/backup|g;s|/tmp/doxfie-geo-retry|$root/retry|g" \
    -e 's|/usr/libexec/doxfie-geo-update|run.lua|' >tick
touch backup/geoip.dat backup/geosite.dat
MODE=missing sh tick
awk 'NR==FNR { now=int($1); next } $1 >= now+3595 { ok=1 } END { exit !ok }' /proc/uptime retry
MODE=valid sh tick
[ -f backup/geosite.dat ]
echo 0 >retry
MODE=valid sh tick
[ ! -e backup/geosite.dat ] && [ ! -e retry ] || exit 1
echo "ok retry"
