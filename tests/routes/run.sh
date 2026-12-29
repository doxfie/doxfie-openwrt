#!/bin/sh
# Run on a disposable OpenWrt x86_64 VM with the package under test installed.
# Never copy /etc/config or mount host filesystems inside the test root.
set -eu
umask 077
here=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
root=$(mktemp -d /tmp/doxfie-test.XXXXXX)
trap 'rm -rf "$root"' EXIT
cd "$root"
mkdir -p etc/config etc/init.d etc/nftables.d bin dev tmp/.uci usr/share/doxfie \
	usr/share/ucode/luci usr/lib/ucode usr/libexec usr/bin var/run var/lock lib
cp -a /lib/ld-musl* /lib/libc.so /lib/libuci* /lib/libubox* /lib/libblobmsg* /lib/libgcc* lib/
cp -a /usr/lib/libucode* /usr/lib/libjson-c* usr/lib/
cp /usr/lib/ucode/fs.so /usr/lib/ucode/uci.so /usr/lib/ucode/socket.so usr/lib/ucode/
cp /usr/bin/ucode usr/bin/
cp /bin/busybox bin/
for cmd in sh chmod mv mkdir cat rm rmdir sleep touch; do ln -s busybox "bin/$cmd"; done
ln -s ../../bin/busybox usr/bin/sha256sum
cp -R /usr/share/ucode/doxfie usr/share/ucode/
cp /usr/share/ucode/luci/zoneinfo.uc usr/share/ucode/luci/
cp /usr/share/doxfie/presets.json usr/share/doxfie/
cp "$here/passwall2.fixture" etc/config/passwall2
touch dev/null .doxfie-route-test

# Simulate a failed restart followed by a successful rollback.
cat >etc/init.d/passwall2 <<'EOF'
#!/bin/sh
if [ ! -f /tmp/restarted ]; then
	echo 1 >/tmp/restarted
	exit 1
fi
exit 0
EOF
# Report a full flash while /tmp/full exists.
cat >bin/df <<'EOF'
#!/bin/sh
free=100000
[ ! -f /tmp/full ] || free=200
printf 'Filesystem 1024-blocks Used Available Capacity Mounted\nflash 100000 0 %s 0%% /\n' "$free"
EOF
chmod +x etc/init.d/passwall2 bin/df

# Exercise private worker functions without invoking the job dispatcher.
worker=/usr/libexec/doxfie-worker
grep -q '^const data = read_json(job' "$worker"
sed '/^const data = read_json(job/,$d' "$worker" >tests.uc
cat "$here/cases.uc" >>tests.uc
chroot "$root" /usr/bin/ucode /tests.uc
