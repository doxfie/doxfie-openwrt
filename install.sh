#!/bin/sh
# DoxfieVPN для OpenWrt 25.12+ (apk)
# https://github.com/doxfie/doxfie-openwrt

set -e

DOH_PRIMARY="https://cloudflare-dns.com/dns-query"
DOH_SECONDARY="https://1.1.1.1/dns-query"
DOH_BOOTSTRAP="1.1.1.1,1.0.0.1,2606:4700:4700::1111,2606:4700:4700::1001"
DOH_SYS_ADDR="127.0.0.53"
DNS_FALLBACK="94.140.14.14"
FEED_BASE="https://master.dl.sourceforge.net/project/openwrt-passwall-build"
SHUNT="rulenode"

# Keep user messages separate from package output and command substitutions.
exec 3>&1
logfile=/tmp/doxfie-install.log
divider='============================================================'
logging=0 spinner= interactive=0 failure= stage=
bold= green= yellow= red= reset=
if [ -t 3 ] && [ "${TERM:-dumb}" != dumb ]; then
  interactive=1
  if [ -z "${NO_COLOR:-}" ]; then
    bold=$(printf '\033[1m')
    green=$(printf '\033[32m')
    yellow=$(printf '\033[33m')
    red=$(printf '\033[31m')
    reset=$(printf '\033[0m')
  fi
fi

stop_spinner() {
  [ -n "$spinner" ] || return 0
  # A signal sent before ash has finished starting ucode can be lost.
  # Keep the stop request visible even if the renderer has not started yet.
  rm -f "$tmp/render"
  wait "$spinner" 2>/dev/null || true
  spinner=
  printf '\r\033[K' >&3
}

busy() {
  stop_spinner
  echo "$1"
  [ "$interactive" = 1 ] || return 0
  : >"$tmp/render"
  # Rendering is independent of the downloader. A display error cannot stop apk.
  ucode -e '
    import { stdout, access, stat, open, popen, readfile } from "fs";
    const parent = ARGV[0], label = ARGV[1], work = ARGV[2], mode = ARGV[3], color = ARGV[4];
    const frames = ["⠋","⠙","⠹","⠸","⠼","⠴","⠦","⠧","⠇","⠏"];
    const folder = work + "/components/";
    const events = mode == "apk" ? open(work + "/transaction", "r") : null;
    const plan = mode == "components" ? split(trim(readfile(folder + "plan") || ""), "\n") : [];
    let name = "", current = 1, count = 1, total = 0, bytes = 0, base = 0, localFile = false;
    let samples = [], itemVersion = "";

    function size(n) {
      return n >= 1048576 ? sprintf("%5.1f МБ", n / 1048576.0) : sprintf("%5.0f КБ", n / 1024.0);
    }

    // Scale the batch to a fixed width, giving each package an equal share.
    const levels = ["⠀","⡀","⣀","⣄","⣤","⣦","⣶","⣷","⣿"];
    function bar() {
      const width = 18;
      const fraction = total > 0 ? min(1.0, bytes * 1.0 / total) : 0;
      const filled = int(width * 8 * (current - 1 + fraction) / max(1, count));
      let cells = "";
      for (let n = 0; n < width; n++)
        cells += levels[max(0, min(8, filled - n * 8))];
      return "[" + color + cells + (color ? "\033[0m" : "") + "]";
    }

    function speed() {
      const t = clock(true);
      const now = t[0] + t[1] / 1000000000.0;
      if (length(samples) && bytes < samples[-1][1]) samples = [];
      push(samples, [now, bytes]);
      while (length(samples) > 2 && now - samples[1][0] >= 1)
        shift(samples);
      const elapsed = now - samples[0][0];
      return elapsed < 0.12 ? "" : "  " + size((bytes - samples[0][1]) / elapsed) + "/с";
    }

    function updateBundle() {
      name = "DoxfieVPN";
      bytes = stat(ARGV[5])?.size || 0;
      // Only the final response describes the file, not preceding redirects.
      const headers = split(lc(readfile(work + "/headers") || ""), "http/")[-1];
      const len = match(headers, /\ncontent-length: *([0-9]+)/);
      total = len ? int(len[1]) : 0;
    }

    function packageSize(pkg, version) {
      // Only a validated package name enters the command. Read cached indexes offline.
      if (!match(pkg, /^[a-zA-Z0-9][a-zA-Z0-9._+-]*$/))
        return 0;
      const q = popen("apk --network=no query --from repositories --fields version,file-size " + pkg, "r");
      if (!q) return 0;
      const result = match(q.read("all") || "", /Version: ([^\n]+)\nFile-Size: ([0-9]+)/);
      q.close();
      return result && result[1] == version ? int(result[2]) : 0;
    }

    function updatePackage() {
      // Read the package header and its byte counters in the order apk writes them.
      events.seek(0, 1);
      for (let line; (line = events.read("line")); ) {
        const item = match(line, /^\( *([0-9]+)\/([0-9]+)\) [A-Za-z]+ ([^ ]+) \(([^)]+)\)/);
        if (item) {
          name = item[3];
          itemVersion = item[4];
          current = int(item[1]);
          count = int(item[2]);
          localFile = access(folder + name + "-" + item[4] + ".apk");
          total = 0;
          samples = [];
          bytes = 0;
          // apk emits the new base after each header except the initial zero.
          base = item[1] == "1" ? 0 : null;
          continue;
        }
        const tick = match(line, /^([0-9]+)\/[0-9]+ install/);
        if (!tick || !name) continue;
        const offset = int(tick[1]);
        if (base == null) base = offset;
        bytes = offset - base;
      }
      if (name && !localFile && !total)
        total = packageSize(name, itemVersion) || -1;
    }

    function updateComponent() {
      current = 1;
      count = length(plan);
      for (let row in plan) {
        const fields = split(row, " ");
        const path = folder + fields[0] + "-" + fields[1] + ".apk";
        const received = stat(path)?.size || 0;
        if (received >= int(fields[5])) { current++; continue; }
        if (name != fields[0]) samples = [];
        name = fields[0];
        bytes = received;
        total = int(fields[5]);
        return;
      }
      name = "";
    }

    for (let i = 0; access(parent) && access(work + "/render"); i++) {
      if (events) updatePackage();
      else if (length(plan)) updateComponent();
      else if (mode == "bundle") updateBundle();
      let text = frames[i % length(frames)] + " " + label;
      if (name) {
        const title = length(name) > 18 ? substr(name, 0, 17) + "…" : sprintf("%-18s", name);
        const frame = frames[i % length(frames)];
        text = title + " " + bar() + " ";
        if (localFile || (events && total > 0 && bytes >= total))
          text += frame + " Установка";
        else if (!bytes)
          text += frame + " Загрузка";
        else {
          text += size(bytes) + (total > 0 ? " / " + size(total) : "           ") + speed();
          if (length(samples) > 3 && samples[0][1] == bytes && bytes != total)
            text += " " + frame;
        }
      }
      print("\r\033[K  ", text);
      stdout.flush();
      sleep(120);
    }
  ' "/proc/$$" "$1" "$tmp" "${2:-}" "$green" "${bundle:-}" >&3 &
  spinner=$!
}

# The shared component installer forwards extra arguments to apk add.
packages() {
  local rc=0 failed_pkg
  if [ "$interactive" != 1 ]; then "$@"; return $?; fi
  : >"$tmp/transaction"
  busy "Установка пакетов" apk
  "$@" --progress-fd 5 >"$tmp/transaction" 2>&1 5>&1 || rc=$?
  stop_spinner
  sed '/^[0-9]*\/[0-9]* install$/d' "$tmp/transaction"
  if [ "$rc" != 0 ]; then
    # apk may continue installing other packages after a failed download.
    failed_pkg=$(awk '
      /^\( *[0-9]+\/[0-9]+\) Installing / {
        pkg = $(NF-1)
        if (pkg !~ /^[A-Za-z0-9][A-Za-z0-9+._-]*$/) pkg = ""
      }
      pkg && index($0, "ERROR: " pkg "-") == 1 { print pkg; exit }
    ' "$tmp/transaction")
    if [ -n "$failed_pkg" ]; then warn "Ошибка установки пакета $failed_pkg"; fi
  fi
  rm -f "$tmp/transaction"
  return "$rc"
}

message() {
  stop_spinner
  printf '%s%s%s\n' "$1" "$2" "$reset" >&3
  if [ "$logging" = 1 ]; then printf '%s\n' "$2"; fi
}
step() {
  stage=$2
  message "$bold" "
[$1/$steps] $stage"
}
ok() { message "$green" "  ✓ $1"; }
warn() { message "$yellow" "  ! $1"; }
die() {
  failure=$*
  if [ "$logging" = 0 ]; then message "$red" "  ✗ $failure"; fi
  exit 1
}
cleanup() {
  local rc=$1
  set +e
  stop_spinner
  if [ "$rc" != 0 ] && [ "$logging" = 1 ]; then
    message "$red" "  ✗ ${failure:-Не удалось завершить этап «$stage»}"
    message "" "  Подробности в $logfile"
  fi
  rm -rf "$tmp"
  install_unlock
  exit "$rc"
}

# The installer also runs before the panel's download helper is installed.
github_fetch() {
  local attempt=1 code
  while :; do
    curl --disable -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 5 "$@" && return 0
    code=$?
    case "$code" in
      5|6|7|16|18|28|35|52|55|56|92|95|96|97) ;;
      *) break ;;
    esac
    [ "$attempt" -lt 3 ] || break
    sleep 2
    attempt=$((attempt + 1))
  done
  logger -t doxfie -p daemon.err "Скачивание с GitHub: curl $code" || true
  return "$code"
}

case "${1:-}" in --doxfie|'') ;; *) die "неизвестный параметр" ;; esac
cache=/etc/doxfie-packages
installed_version() {
  apk --repositories-file /dev/null list --installed "$1" | sed -n "s/^$1-\\([^ ]*\\) .*/\\1/p"
}
panel_version() { installed_version luci-app-doxfie; }
finish_panel() {
  lan=$(uci -q get network.lan.ipaddr | awk '{print $1}' || true)
  [ -n "$lan" ] || lan=192.168.1.1
  url="http://${lan%%/*}/cgi-bin/luci/admin/doxfie"
  message "" "
$divider"
  message "$bold$green" "  DoxfieVPN $version успешно установлен!"
  message "" "$divider
"
  message "$bold" "  Панель управления"
  message "" "  $url
"
  if [ "$existing" = 1 ]; then
    message "" "  Войдите в LuCI. Если откроется мастер, добавьте подписку."
  else
    message "" "  Войдите в LuCI и добавьте подписку."
  fi
  message "" ""
}
# Standalone copies from doxfie-components and doxfie-zapret. Sync with tests/zapret-sync.sh --write.
install_lock() {
  local lock=/tmp/doxfie-install.lock owner
  if ! mkdir "$lock" 2>/dev/null; then
    owner=$(cat "$lock/owner" 2>/dev/null) || owner=
    if [ -n "$owner" ]; then
      [ "$(awk '{print $1, $22}' "/proc/${owner%% *}/stat" 2>/dev/null)" != "$owner" ] || return 1
    else
      # Versions before 1.1.29 leave no owner.
      [ -n "$(find "$lock" -maxdepth 0 -mmin +30 2>/dev/null)" ] || return 1
    fi
    rm -f "$lock/owner"
    rmdir "$lock" 2>/dev/null && mkdir "$lock" 2>/dev/null || return 1
  fi
  awk '{print $1, $22}' "/proc/$$/stat" >"$lock/owner"
}
install_unlock() { rm -f /tmp/doxfie-install.lock/owner; rmdir /tmp/doxfie-install.lock; }
ensure_zapret_exclusions() {
  local file=/opt/zapret/ipset/zapret-hosts-user-exclude.txt domain changed=0
  [ -f "$file" ] || cp "$file.default" "$file"
  chmod 644 "$file"
  set -- doxfie.net doxfie.top
  for domain in "$@"; do
    if ! grep -qxF "$domain" "$file"; then
      # Keep the last user entry separate even when its newline is missing.
      if [ "$changed" = 0 ] && [ -n "$(tail -c 1 "$file")" ]; then
        printf '\n' >> "$file"
      fi
      printf '%s\n' "$domain" >> "$file"
      changed=1
    fi
  done
  [ "$changed" = 0 ] || (umask 022; /etc/init.d/zapret restart) || return 1
  for domain in "$@"; do
    grep -qxF "$domain" "$file" || return 1
  done
}
exclude_vpn_domains() {
  if [ -x /etc/init.d/zapret ] && [ -d /opt/zapret/ipset ]; then
    ensure_zapret_exclusions
    ok "Домены Doxfie добавлены в исключения Zapret"
  fi
}
install_panel_dependencies() {
  set --
  for pkg in luci-base tcping coreutils-timeout jsonfilter curl ucode-mod-uci ucode-mod-socket rpcd-mod-ucode; do
    apk info -e "$pkg" >/dev/null 2>&1 || set -- "$@" "$pkg"
  done
  if [ "$#" -gt 0 ]; then
    packages apk add "$@" || die "не удалось установить зависимости DoxfieVPN"
  fi
}
install_panel() {
  mkdir -p "$cache"
  if [ "$(panel_version)" != "$version" ]; then
    apk --network=no add --allow-untrusted "$bundle" || die "не установился APK DoxfieVPN"
  fi
  # The panel needs this copy to update itself and to roll back.
  if ! cp "$bundle" "$cache/.$version.tmp" || ! mv "$cache/.$version.tmp" "$cache/$version.apk" ||
    ! (cd "$cache" && printf '%s  %s\n' "$hash" "$version.apk" > "$version.sha256"); then
    rm -f "$cache/.$version.tmp"
    die "не хватило места для копии пакета DoxfieVPN, освободите память и запустите установку еще раз"
  fi
  if [ "$old" != "$version" ] || ! ubus list luci.doxfie | grep -qx luci.doxfie; then /etc/init.d/rpcd reload; fi
  for attempt in 1 2 3 4 5; do
    if ubus list luci.doxfie | grep -qx luci.doxfie; then
      ok "DoxfieVPN $version"
      return 0
    fi
    sleep 1
  done
  die "Панель DoxfieVPN не запустилась. Проверьте службу rpcd."
}
# --- 0. Проверки -------------------------------------------------------------

[ "$(id -u)" = 0 ] || die "нужен root"
command -v apk >/dev/null 2>&1 || die "нет apk — скрипт только для OpenWrt 25.12+"
[ -f /etc/openwrt_release ] || die "это не OpenWrt"

. /etc/openwrt_release
BRANCH=$(echo "$DISTRIB_RELEASE" | cut -d. -f1,2)
[ "$(apk version -t "$DISTRIB_RELEASE" 25.12)" != '<' ] || die "нужен OpenWrt 25.12 или новее"
mountpoint=/overlay
[ -d "$mountpoint" ] || mountpoint=/
free_kb=$(df -Pk "$mountpoint" | awk 'NR==2 {print $4}')
FREE=$((free_kb / 1024))
existing=0
# This mark means that a fresh installation was interrupted. All its steps can be repeated.
unfinished=/etc/doxfie-install-unfinished
if [ ! -f "$unfinished" ] && apk info -e luci-app-passwall2 >/dev/null 2>&1; then existing=1; fi
for pkg in luci-app-passwall luci-app-openclash podkop luci-app-podkop luci-app-ssr-plus; do
  if apk info -e "$pkg" >/dev/null 2>&1; then
    case "$pkg" in
      podkop|luci-app-podkop)
        echo "Остановите Podkop, чтобы он восстановил DNS dnsmasq: /etc/init.d/podkop stop" >&2
        remove=
        for component in luci-app-podkop podkop sing-box; do
          if apk info -e "$component" >/dev/null 2>&1; then remove="$remove $component"; fi
        done
        printf 'Удалите установленные пакеты Podkop и sing-box: apk del%s\n' "$remove" >&2
        ;;
    esac
    die "установлен конфликтующий пакет $pkg"
  fi
done
if [ -f "$unfinished" ]; then
  warn "Прошлая установка прервалась, продолжаем"
elif [ "$existing" = 1 ] || [ -s /etc/config/passwall2 ]; then
  [ "$existing" = 1 ] && [ "$(uci -q get passwall2.rulenode)" = nodes ] &&
    [ "$(uci -q get passwall2.rulenode.protocol)" = _shunt ] ||
    die "нужен чистый роутер или PassWall2, установленный по нашему гайду"
fi
for conf in passwall2 dhcp network system https-dns-proxy; do
  [ -z "$(uci -q changes "$conf")" ] || die "сначала сохраните изменения $conf в LuCI"
done
if [ "$existing" = 1 ]; then
  NEED=5
elif apk info -e luci-app-passwall2 >/dev/null 2>&1; then
  # The largest packages are already in place.
  NEED=8
else
  # WR3000S used ~24 MiB on compressed flash after setup. Allow for package
  # growth. On OpenWrt 25.12.4 x86/64, the same packages use ~65 MiB on ext4.
  case "$(awk -v path="$mountpoint" '$2 == path { print $3; exit }' /proc/mounts)" in
    ubifs|jffs2) NEED=35 ;;
    *) NEED=72 ;;
  esac
fi
[ "$FREE" -ge "$NEED" ] || die "в $mountpoint свободно $FREE МиБ, требуется $NEED МиБ"
# APK indexes, the downloaded panel and DNS backup live on tmpfs.
tmp_kb=$(df -Pk /tmp | awk 'NR==2 {print $4}')
[ "${tmp_kb:-0}" -ge 8192 ] || die "в /tmp требуется не менее 8 МиБ свободного места"
oldmask=$(umask)
umask 077
tmp=$(mktemp -d /tmp/doxfie-install.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
install_lock || die "установка уже запущена"
trap 'cleanup $?' EXIT
trap 'die "Установка прервана"' HUP INT TERM
# Replace the log atomically without following an existing symlink in /tmp.
exec 4>"$tmp/log"
mv -fT "$tmp/log" "$logfile" || die "Не удалось создать журнал установки"
exec 1>&4 2>&1 4>&-
logging=1
steps=6
if [ "$existing" = 1 ]; then steps=2; fi
message "$bold" "$divider
  DoxfieVPN для OpenWrt
$divider"
message "" "
  OpenWrt $DISTRIB_RELEASE ($DISTRIB_ARCH)
  Свободно $FREE МиБ"
step 1 "Подготовка к установке"
ok "Проверка совместимости"
# Only the installed database is needed. Repository indexes in /tmp may be empty after boot.
apk --repositories-file /dev/null info >"$tmp/packages-before.txt" ||
  die "Не удалось получить список установленных пакетов"
if ! command -v curl >/dev/null 2>&1; then
  busy "Обновление списка пакетов"
  apk update || die "Не удалось обновить список пакетов. Проверьте подключение к интернету."
  packages apk add curl || die "Не удалось установить curl для загрузки пакета"
fi
busy "Проверка версии DoxfieVPN"
manifest=https://raw.githubusercontent.com/doxfie/doxfie-openwrt/refs/heads/main/releases/latest.json
github_fetch --max-time 15 --max-filesize 32768 -o "$tmp/latest" "$manifest" ||
  die "Не удалось получить сведения о версии DoxfieVPN. Проверьте подключение к интернету и повторите установку."
get() { jsonfilter -i "$tmp/latest" -e "@.$1"; }
version=$(get version)
echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+-r[0-9]+$' || die "неверная версия"
min=$(get min_openwrt)
echo "$min" | grep -Eq '^[0-9]+\.[0-9]+(\.[0-9]+)?$' && [ "$(apk version -t "$DISTRIB_RELEASE" "$min")" != '<' ] || die "версия OpenWrt не поддерживается"
bundle="$tmp/luci-app-doxfie-$version.apk"
url=$(get url)
release="https://github.com/doxfie/doxfie-openwrt/releases/download/v$version/${bundle##*/}"
legacy_release="https://github.com/doxfie-guides/doxfievpn-openwrt/releases/download/v$version/${bundle##*/}"
[ "$url" = "$release" ] || [ "$url" = "$legacy_release" ] || die "неверный URL пакета"
# Raw GitHub works on some connections where the Release endpoint times out.
mirror_host=https://raw.githubusercontent.com/doxfie/doxfie-openwrt/refs/heads/main
mirror="$mirror_host/releases/v$version/${bundle##*/}"
busy "Загрузка DoxfieVPN" bundle
github_fetch --max-time 15 --max-filesize 2097152 -D "$tmp/headers" -o "$bundle" "$mirror" ||
  github_fetch --max-time 30 --max-filesize 2097152 -D "$tmp/headers" -o "$bundle" "$release" ||
  die "Не удалось скачать DoxfieVPN. Проверьте подключение к интернету и повторите установку."
hash=$(get sha256)
[ "$(sha256sum "$bundle" | cut -d' ' -f1)" = "$hash" ] || die "SHA256 не совпадает"
old=$(panel_version)
[ -z "$old" ] || [ "$(apk version -t "$old" "$version")" != '>' ] || die "уже установлена более новая панель"
backup=$(mktemp -d "/root/doxfie-preinstall-$(date +%Y%m%d-%H%M%S)-XXXXXX")
echo "Копия конфигурации: $backup"
cp "$tmp/packages-before.txt" "$backup/packages-before.txt"
if [ -x /etc/init.d/https-dns-proxy ] && /etc/init.d/https-dns-proxy enabled; then touch "$backup/doh-enabled"; fi
for conf in passwall2 dhcp network system https-dns-proxy; do
  if [ -f "/etc/config/$conf" ]; then cp -p "/etc/config/$conf" "$backup/$conf"; fi
done
umask "$oldmask"
ok "Создание резервной копии"
step 2 "Установка компонентов"
if [ "$existing" = 1 ]; then
  busy "Установка DoxfieVPN"
  install_panel_dependencies
  install_panel
  exclude_vpn_domains
  finish_panel
  exit 0
fi

# --- 1. Репозиторий ----------------------------------------------------------

busy "Подключение репозитория PassWall2"
wget -O "$tmp/passwall.pub" "$FEED_BASE/apk.pub" || die "Не удалось скачать ключ PassWall2. Проверьте подключение к интернету."
[ "$(sha256sum "$tmp/passwall.pub" | cut -d' ' -f1)" = '52802b143489214e13b78f96599a147a638205cc22d9dd6d71229504e38ddc00' ] ||
  die "ключ репозитория PassWall изменился"
cp "$tmp/passwall.pub" /etc/apk/keys/passwall.pub
FEEDS=/etc/apk/repositories.d/customfeeds.list
touch "$FEEDS"
for f in passwall_packages passwall_luci passwall2; do
  URL="$FEED_BASE/releases/packages-$BRANCH/$DISTRIB_ARCH/$f/packages.adb"
  grep -qxF "$URL" "$FEEDS" || echo "$URL" >> "$FEEDS"
done
apk update || die "Не удалось обновить список пакетов. Проверьте подключение к интернету."

# --- 2. Пакеты ---------------------------------------------------------------

busy "Загрузка и установка Xray и PassWall2"
: >"$unfinished"
install_panel_dependencies
# Prefer the builds pinned in the release. Other platforms get the current feed.
component_ready=0
mkdir "$tmp/panel" "$tmp/components"
apk --network=no extract --allow-untrusted --destination "$tmp/panel" "$bundle" || die "не удалось прочитать пакет DoxfieVPN"
if [ -s "$tmp/panel/usr/share/doxfie/components.lock" ]; then
  . "$tmp/panel/usr/libexec/doxfie-components"
  component_work="$tmp/components"
  component_lock="$tmp/panel/usr/share/doxfie/components.lock"
  if component_plan fresh; then
    # An interrupted installation may have installed these builds already.
    if ! component_match; then
      busy "Загрузка компонентов" components
      component_stage || die "Не удалось загрузить или проверить Xray и PassWall2. Проверьте подключение к интернету и повторите установку."
      packages component_apk fresh || die "Не удалось установить Xray и PassWall2"
    fi
    component_release_pins
    component_ready=1
  fi
fi
if [ "$component_ready" = 0 ]; then
  packages apk add luci-app-passwall2 xray-core tcping || die "Не удалось установить Xray и PassWall2"
  if ! packages apk --timeout 10 add luci-i18n-passwall2-ru; then
    warn "Перевод PassWall2 недоступен. Панель DoxfieVPN останется на русском."
  fi
fi
ok "Xray $(installed_version xray-core)"
ok "PassWall2 $(installed_version luci-app-passwall2)"
packages apk add kmod-nft-socket kmod-nft-tproxy kmod-nft-nat || die "Не удалось установить сетевые модули"

if [ ! -e /etc/doxfie-baseline.conf ]; then
  cp /etc/config/passwall2 /etc/doxfie-baseline.conf && chmod 600 /etc/doxfie-baseline.conf
fi
if dnsmasq --version 2>/dev/null | grep -q no-nftset; then
  echo "  штатный dnsmasq собран без nftset — ставим dnsmasq-full"
  # apk кладёт свой /etc/config/dhcp, поэтому текущий сохраняем и возвращаем.
  # Между удалением и установкой роутер остается без DNS: обрыв SSH не должен попасть сюда
  trap '' HUP
  cp /etc/config/dhcp /tmp/dhcp.keep 2>/dev/null || true
  apk del dnsmasq || die "не удалось заменить dnsmasq"
  if ! packages apk add dnsmasq-full; then
    apk add dnsmasq || true
    [ ! -f /tmp/dhcp.keep ] || cp /tmp/dhcp.keep /etc/config/dhcp
    /etc/init.d/dnsmasq restart || true
    die "не установился dnsmasq-full"
  fi
  [ -f /tmp/dhcp.keep ] && mv /tmp/dhcp.keep /etc/config/dhcp
  /etc/init.d/dnsmasq restart >/dev/null 2>&1 || true
  trap 'die "Установка прервана"' HUP
fi
/etc/init.d/rpcd restart >/dev/null 2>&1 || true

# --- 3. DoH-резолвер ---------------------------------------------------------

ok "Сетевые модули"
step 3 "Настройка DNS"
packages apk add https-dns-proxy luci-app-https-dns-proxy || die "Не удалось установить DNS-over-HTTPS"
ok "Установка DNS-over-HTTPS"
busy "Настройка DNS-серверов"

uci set https-dns-proxy.config.dnsmasq_config_update='0'
uci set https-dns-proxy.config.force_dns='0'

# [0] и [1] обслуживают прямой резолв PassWall2. Порты строго дефолтные:
# PassWall2 сам вписывает 127.0.0.1#5053 / #5054 в dns_default_direct.conf,
# и если увести прокси на другие порты, прямой резолв тихо сломается.
uci set https-dns-proxy.@https-dns-proxy[0].resolver_url="$DOH_PRIMARY"
uci set https-dns-proxy.@https-dns-proxy[0].bootstrap_dns="$DOH_BOOTSTRAP"
uci set https-dns-proxy.@https-dns-proxy[0].listen_addr='127.0.0.1'
uci set https-dns-proxy.@https-dns-proxy[0].listen_port='5053'
uci set https-dns-proxy.@https-dns-proxy[1].resolver_url="$DOH_SECONDARY"
uci set https-dns-proxy.@https-dns-proxy[1].bootstrap_dns="$DOH_BOOTSTRAP"
uci set https-dns-proxy.@https-dns-proxy[1].listen_addr='127.0.0.1'
uci set https-dns-proxy.@https-dns-proxy[1].listen_port='5054'

# [2] — системный резолвер роутера, на обычном порту
IDX=$(uci show https-dns-proxy 2>/dev/null | sed -n "s/.*@https-dns-proxy\[\([0-9]*\)\]\.listen_addr='$DOH_SYS_ADDR'/\1/p" | head -1)
if [ -z "$IDX" ]; then
  uci add https-dns-proxy https-dns-proxy >/dev/null
  IDX=$(uci show https-dns-proxy | grep -c '@https-dns-proxy\[[0-9]*\]=')
  IDX=$((IDX - 1))
fi
uci set https-dns-proxy.@https-dns-proxy[$IDX].resolver_url="$DOH_PRIMARY"
uci set https-dns-proxy.@https-dns-proxy[$IDX].bootstrap_dns="$DOH_BOOTSTRAP"
uci set https-dns-proxy.@https-dns-proxy[$IDX].listen_addr="$DOH_SYS_ADDR"
uci set https-dns-proxy.@https-dns-proxy[$IDX].listen_port='53'

# [gdns] — Google DoH под домены, которые Cloudflare не резолвит.
# Зону gi.nalog.ru («Мой налог», lknpd/lkfl2) NS ФНС не отдают резолверам
# Cloudflare: SERVFAIL. Google и AdGuard резолвят её нормально.
uci set https-dns-proxy.gdns=https-dns-proxy
uci set https-dns-proxy.gdns.resolver_url='https://dns.google/dns-query'
uci set https-dns-proxy.gdns.bootstrap_dns="$DOH_BOOTSTRAP"
uci set https-dns-proxy.gdns.listen_addr='127.0.0.1'
uci set https-dns-proxy.gdns.listen_port='5055'

uci commit https-dns-proxy
/etc/init.d/https-dns-proxy enable >/dev/null 2>&1 || true
/etc/init.d/https-dns-proxy restart
sleep 4

# split-DNS: эти зоны dnsmasq спрашивает у Google; PassWall2 переносит правила к себе
for z in nalog.ru nalog.gov.ru; do
  uci -q get dhcp.@dnsmasq[0].server 2>/dev/null | grep -qF "/$z/127.0.0.1#5055" \
    || uci add_list dhcp.@dnsmasq[0].server="/$z/127.0.0.1#5055"
done
uci commit dhcp
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true

for a in "127.0.0.1:5053" "127.0.0.1:5054" "127.0.0.1:5055" "$DOH_SYS_ADDR:53"; do
  netstat -lnup 2>/dev/null | grep -q "$a" || die "https-dns-proxy не слушает $a (смотрите: logread -e https-dns-proxy)"
done
echo "  слушает 127.0.0.1:5053, 127.0.0.1:5054, 127.0.0.1:5055, $DOH_SYS_ADDR:53"

# --- 4. WAN DNS --------------------------------------------------------------

WAN=$(uci show network 2>/dev/null | sed -n "s/^network\.\([a-z0-9_]*\)\.proto='pppoe'/\1/p" | head -1)
[ -n "$WAN" ] || WAN=$(uci show network 2>/dev/null | sed -n "s/^network\.\([a-z0-9_]*\)\.proto='dhcp'/\1/p" | grep -v '^lan$' | head -1)
[ -n "$WAN" ] || WAN=wan
uci set network.$WAN.peerdns='0'
# "|| true" обязателен: uci delete на несуществующей опции возвращает 1,
# а с set -e это молча обрывает скрипт (на WAN по DHCP опции dns обычно нет)
uci -q delete network.$WAN.dns || true
uci add_list network.$WAN.dns="$DOH_SYS_ADDR"
uci add_list network.$WAN.dns="$DNS_FALLBACK"
uci commit network
# без ifup: реконнект WAN оборвал бы связь, поэтому resolv.conf правится напрямую,
# а uci-значение вступит в силу само при следующем подъёме интерфейса
mkdir -p /tmp/resolv.conf.d
printf '# Interface %s\nnameserver %s\nnameserver %s\n' "$WAN" "$DOH_SYS_ADDR" "$DNS_FALLBACK" \
  > /tmp/resolv.conf.d/resolv.conf.auto
echo "  $WAN -> $DOH_SYS_ADDR, запасной $DNS_FALLBACK"
ok "Настройка DNS-серверов"

# --- 5. Заготовка PassWall2 --------------------------------------------------

# Zapret ставится после скрипта, но при повторном запуске он уже может стоять.
# Стратегия fake на весь TCP/443 бьёт и по Reality-хендшейку до наших нод —
# всё, что PassWall2 шлёт в прокси, висит. По SNI это лечится исключением.
step 4 "Настройка маршрутизации"
exclude_vpn_domains
if [ "$(uci -q get passwall2.$SHUNT)" != "nodes" ]; then
  uci set passwall2.$SHUNT=nodes
  uci set passwall2.$SHUNT.remarks="$SHUNT"
fi
uci set passwall2.$SHUNT.type='Xray'
uci set passwall2.$SHUNT.protocol='_shunt'
uci set passwall2.$SHUNT.default_node='_direct'
uci set passwall2.$SHUNT.PrivateIP='_direct'
uci set passwall2.$SHUNT.domainStrategy='AsIs'
uci set passwall2.$SHUNT.domainMatcher='hybrid'
uci set passwall2.$SHUNT.write_ipset_direct='1'
uci set passwall2.$SHUNT.fakedns='1'
# «Анализ данных GeoIP»: грузит адреса из geoip:-правил в nft-наборы. В common
# есть geoip:telegram, а проверенная связка у всех роутеров — с включённой галкой
uci set passwall2.$SHUNT.enable_geoview_ip='1'

# Группы правил. Узел показывает и применяет только правила своей группы
# (shunt_group), а новое правило в LuCI падает в открытую вкладку. Демо-правила
# пакета лежат в CN/IR/RU: свои правила легко завести в одной группе, а узел
# оставить в другой — тогда в таблице узла одна строка «По умолчанию», а
# выпадашка группы врёт «default». Демо-правила, к которым узел не привязан,
# убираем — остаётся одна группа «default», путаться не в чем
for r in DirectFront ProxyFront DirectGame ProxyGame CN Iran Russia_Block Russia; do
  [ "$(uci -q get passwall2.$r)" = shunt_rules ] || continue
  [ -z "$(uci -q get passwall2.$SHUNT.$r)" ] || continue
  uci delete passwall2.$r
done

# узел — в ту группу, где лежат оставшиеся правила (пустая группа = «default»)
RULE_GROUPS=$(uci show passwall2 | sed -n 's/^passwall2\.\([^.=]*\)=shunt_rules$/\1/p' \
  | while read -r r; do echo "g:$(uci -q get passwall2.$r.group)"; done | sort -u)
N_GROUPS=0
[ -n "$RULE_GROUPS" ] && N_GROUPS=$(echo "$RULE_GROUPS" | wc -l)
if [ "$N_GROUPS" -le 1 ] && [ -n "${RULE_GROUPS#g:}" ]; then
  uci set passwall2.$SHUNT.shunt_group="${RULE_GROUPS#g:}"
elif [ "$N_GROUPS" -le 1 ]; then
  uci -q delete passwall2.$SHUNT.shunt_group || true
else
  warn "Правила PassWall2 находятся в разных группах"
  echo "  узел $SHUNT видит только группу «$(uci -q get passwall2.$SHUNT.shunt_group || echo default)»"
fi

# демо-узел из стандартного конфига пакета: socks на passwall2.github, никуда не ведёт.
# Ссылался на него только default_node у rulenode, а его мы выше перевели на _direct
uci -q delete passwall2.examplenode || true

uci -q get passwall2.@global[0] >/dev/null 2>&1 || uci add passwall2 global >/dev/null
uci set passwall2.@global[0].enabled='1'
uci set passwall2.@global[0].node="$SHUNT"
uci set passwall2.@global[0].localhost_proxy='1'
uci set passwall2.@global[0].client_proxy='1'

# Только новая установка. Для существующего PassWall2 установщик выходит выше.
uci -q get passwall2.@global_rules[0] >/dev/null 2>&1 || uci add passwall2 global_rules >/dev/null
# install.sh публикуется раньше APK. Старой панели оставляем прежнее расписание.
if [ "$(apk version -t "$version" 1.1.25-r1)" = '<' ]; then
  uci set passwall2.@global_rules[0].update_week_mode='7'
  uci set passwall2.@global_rules[0].update_time_mode='5:00'
else
  uci -q delete passwall2.@global_rules[0].update_week_mode || true
  uci set passwall2.doxfie_updates=doxfie_updates
  uci set passwall2.doxfie_updates.geo_enabled='1'
  uci set passwall2.doxfie_updates.geo_time='05:00'
fi
uci set passwall2.@global_rules[0].geoip_update='1'
uci set passwall2.@global_rules[0].geosite_update='1'

# IPv6 в туннель. Без этого проксируемый сайт с AAAA уходит мимо VPN с домашнего
# адреса: FakeDNS глушит AAAA не всегда (кэш dnsmasq после смены правил и рестартов),
# а geoip:-правила по IPv6 не ловятся вовсе. IPv6 TProxy работает только с TPROXY
uci -q get passwall2.@global_forwarding[0] >/dev/null 2>&1 || uci add passwall2 global_forwarding >/dev/null
uci set passwall2.@global_forwarding[0].tcp_proxy_way='tproxy'
uci set passwall2.@global_forwarding[0].ipv6_tproxy='1'
uci commit passwall2

# «Включить модуль» = enabled. Без него в LuCI висит «Core: Служба остановлена»
[ "$(uci -q get passwall2.@global[0].enabled)" = 1 ] \
  && echo "  узел $SHUNT создан, модуль включён, IPv6 идёт через PassWall2" \
  || die "не удалось включить модуль PassWall2"

ok "Настройка IPv4 и IPv6"
ok "Настройка правил маршрутизации"
step 5 "Запуск служб"
busy "Запуск PassWall2"
/etc/init.d/passwall2 enable || warn "Не удалось включить автозапуск PassWall2"

# ucitrack регистрирует триггеры только при своём старте, а на момент загрузки
# роутера passwall2 ещё не было. Без этого рестарта Save & Apply в LuCI сохранит
# конфиг, но службу не перезапустит, и будет работать старая конфигурация.
/etc/init.d/ucitrack restart >/dev/null 2>&1 || true
sleep 2
if ubus call service list '{"name":"ucitrack","verbose":true}' 2>/dev/null | grep -q passwall2; then
  echo "  Save & Apply будет перезапускать PassWall2 сам"
else
  warn "После изменения настроек PassWall2 придется перезапускать вручную"
fi

/etc/init.d/passwall2 restart || die "Не удалось запустить PassWall2"
rm -f "$unfinished"
sleep 8
if pidof xray >/dev/null; then
  ok "Запуск PassWall2"
else
  warn "Xray еще запускается. Повторим проверку в конце установки."
fi
busy "Установка и запуск DoxfieVPN"
install_panel

# --- 6. Проверка -------------------------------------------------------------

step 6 "Проверка подключения"
busy "Проверка DNS"
FAIL=0
check_dns() {
  IP=$(nslookup example.com "$1" 2>/dev/null | sed -n '/Name:/,$p' | grep -m1 -oE '[0-9]{1,3}(\.[0-9]{1,3}){3}' || true)
  if [ -n "$IP" ]; then echo "  DNS $2: ok"; else echo "  DNS $2: НЕ РАБОТАЕТ"; FAIL=1; fi
}
check_dns 127.0.0.1 "для клиентов"
check_dns "$DOH_SYS_ADDR" "системный"
if nslookup -port=5055 lknpd.nalog.ru 127.0.0.1 2>/dev/null | sed -n '/Name:/,$p' | grep -qE '[0-9]{1,3}(\.[0-9]{1,3}){3}'; then
  echo "  DNS для nalog.ru: ok"
else
  echo "  DNS для nalog.ru: НЕ РАБОТАЕТ (Мой налог не откроется)"; FAIL=1
fi

# Сам роутер теперь тоже ходит через PassWall2 (localhost_proxy), а xray после
# рестарта поднимается не сразу: первые секунды соединения уходят в пустоту, curl
# отвечает 000, хотя через полминуты всё работает. Поэтому несколько попыток
if [ "$FAIL" = 0 ]; then ok "DNS"; else warn "Не все DNS-серверы ответили"; fi
busy "Проверка интернета"
CODE=
for i in 1 2 3 4 5 6; do
  CODE=$(curl -s -o /dev/null -m 10 -w '%{http_code}' https://www.google.com/generate_204 2>/dev/null || true)
  [ "$CODE" = 204 ] && break
  [ "$i" = 1 ] && echo "  интернет: ждём, пока поднимется PassWall2..."
  sleep 5
done
if [ "$CODE" = 204 ]; then ok "Интернет"; else echo "Интернет: HTTP $CODE"; FAIL=1; fi
if ! pidof xray >/dev/null; then
  die "Xray не запустился. Проверьте журнал PassWall2."
elif [ "$FAIL" = 0 ]; then
  finish_panel
else
  echo "Что-то не поднялось. Логи:"
  echo "  logread -e https-dns-proxy"
  echo "  logread | grep passwall2"
  die "Проверка подключения не пройдена. Проверьте интернет и настройки DNS."
fi
