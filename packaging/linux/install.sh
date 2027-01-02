#!/bin/bash
# Installs the MotoService server from this release, or upgrades an installed server to it
# (architecture §6). It never prompts: every answer is an option, so it runs unattended over ssh.
#
# The service owns /var/lib/motoservice and /opt/motoservice/versions. Root never opens a path in
# them, because a link planted there by the service could redirect it: files there are read and
# written as the service user, and a new version arrives through a root-owned staging folder.
#
# The JavaScript snippets run on the release's Node runtime are in single quotes on purpose.
# shellcheck disable=SC2016
set -euo pipefail
umask 022

readonly INSTALL_DIR=/opt/motoservice
readonly DATA_DIR=/var/lib/motoservice
readonly CONFIG_DIR=/etc/motoservice
readonly CONFIG_FILE=$CONFIG_DIR/config.json
readonly UNIT_FILE=/etc/systemd/system/motoservice.service
readonly DROP_IN_DIR=$UNIT_FILE.d
readonly LOW_PORTS_FILE=$DROP_IN_DIR/low-ports.conf
readonly UPGRADE_DIR=$INSTALL_DIR/.upgrade
readonly SERVICE=motoservice
readonly VERSION_PATTERN='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
# The addresses a workshop certificate can cover: PERMITTED_IP_RANGES in packages/api, which a
# test in apps/server compares with this list.
readonly PRIVATE_RANGES='10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 ::1/128 fc00::/7'
# The launcher's attempts at a version, its default ready timeout, and the time a server told to
# stop gets before it is killed (apps/launcher/src/launcher.ts, which a test compares with these).
readonly LAUNCHER_ATTEMPTS=3
readonly DEFAULT_READY_TIMEOUT_MS=120000
readonly LAUNCHER_STOP_GRACE_MS=10000

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
readonly HERE
readonly NODE=$HERE/bundle/node/bin/node

usage() {
  cat <<'USAGE'
Usage: sudo ./install.sh [options]

Installs the MotoService server from this release, or upgrades an installed server to it.
Settings from an earlier install are kept unless an option changes them.

Options:
  --listen ADDRESS         serve on this LAN address only; all for every interface (the default)
  --https-port PORT        port of the CRM and its API (default 8443)
  --bootstrap-port PORT    port of the certificate page for new PCs (default 8088)
                           For either port, one below 1024, such as 443 and 80, gives the
                           service the one capability it needs to listen there.
  --channel canary|stable  update channel (default stable)
  --feed-token-file FILE   token for the update feed; its public releases need none
  --open-firewall          open both ports in ufw or firewalld
  --no-start               enable the service for the next boot without starting it
  --downgrade              install a release older than the installed one; the database goes
                           back to its copy from before a newer version changed it, losing
                           what was written since
  -h, --help               show this help
USAGE
}

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

step() {
  echo "==> $*"
}

# Runs apt-get without questions. needrestart is kept out of it: a new library needs no service
# restarted, and the other services on the machine are not ours.
apt_get() {
  NEEDRESTART_SUSPEND=1 DEBIAN_FRONTEND=noninteractive \
    apt-get -q -y -o DPkg::Lock::Timeout=300 "$@" >/dev/null
}

# Whether something else uses apt now: the daily update or upgrade, which also runs on a machine's
# first boot (oneshot units, so "activating" while they run), or another apt-get or dpkg.
apt_busy() {
  local states
  states=$(systemctl show -p ActiveState --value apt-daily.service apt-daily-upgrade.service) || true
  grep -Eqx 'active|activating|deactivating|reloading' <<<"$states" ||
    pgrep -x 'apt|apt-get|dpkg' >/dev/null 2>&1
}

# Installs LIBATOMIC, libatomic1 for the release's architecture, which its Node runtime needs. The
# package lists are fetched only when the install fails without them, as on a fresh image. apt-get
# waits for the dpkg lock but not for the lists and archives locks, which apt-daily can hold for
# minutes, so while apt is busy it keeps trying, for up to half an hour.
install_libatomic() {
  local deadline=$((SECONDS + 1800)) told=false
  local install=(apt_get install --no-install-recommends "$LIBATOMIC")
  until "${install[@]}" 2>/dev/null || { apt_get update 2>/dev/null && "${install[@]}" 2>/dev/null; }; do
    if ! apt_busy || [ "$SECONDS" -ge "$deadline" ]; then
      # Once more, showing why it fails.
      apt_get update && "${install[@]}"
      return
    fi
    if ! $told; then
      step "apt is busy, perhaps with the daily update; waiting for it, for up to half an hour"
      told=true
    fi
    sleep 10
  done
}

# Runs a JavaScript module on the release's own Node runtime: js CODE [ARGUMENT...]
js() {
  local code=$1
  shift
  "$NODE" --input-type=module -e "$code" -- "$@"
}

# Replaces FILE, in a folder only root can write, with standard input:
# write_file FILE OWNER:GROUP MODE
write_file() {
  local temporary=$1.new
  (umask 077 && cat >"$temporary")
  chown "$2" "$temporary"
  chmod "$3" "$temporary"
  mv -f "$temporary" "$1"
}

# Prints a file of the data folder, read as the service user: read_data_file NAME
read_data_file() {
  runuser -u motoservice -- cat -- "$DATA_DIR/$1"
}

# Replaces a file of the data folder with standard input, written durably as the service user,
# with the umask given or 027: write_data_file NAME [UMASK]
write_data_file() {
  runuser -u motoservice -- sh -c '
    umask "$2" && rm -f -- "$1.new" && cat >"$1.new" && sync -- "$1.new" &&
      mv -f -- "$1.new" "$1" && sync -- "${1%/*}"
  ' sh "$DATA_DIR/$1" "${2:-027}"
}

# The optional feed token lives in the data folder, readable by the service alone (architecture §8,
# Feeds): write_token < TOKEN
write_token() {
  write_data_file feed-token 077
}

# Starts the service, or restarts it: start_service [restart]. systemd refuses a unit started more
# than 5 times in 10 seconds, as installs that try a release and then the previous one can. That
# limit is for crash loops, which the launcher handles itself, so it is reset first.
start_service() {
  systemctl reset-failed "$SERVICE" 2>/dev/null || true
  systemctl "${1:-start}" "$SERVICE"
}

# Puts a fresh copy of the version at versions/<version>, which the service owns so that the
# updater can remove old versions. The copy is prepared in a root-owned folder and renamed in; one
# already there, perhaps damaged, is first moved where the service can't reach, then deleted. The
# folder it is moved to is named after the version, for finish_died_install.
place_version() {
  local target=$INSTALL_DIR/versions/$version
  staging=$(mktemp -d "$INSTALL_DIR/.staging.XXXXXX")
  cp -R "$HERE/bundle/." "$staging"
  chmod -R u=rwX,go=rX "$staging"
  chown -R motoservice:motoservice "$staging"
  if [ -e "$target" ] || [ -L "$target" ]; then
    retired=$(mktemp -d "$INSTALL_DIR/.retired.$version.XXXXXX")
    mv -T "$target" "$retired/version"
  fi
  mv -T "$staging" "$target"
  staging=
  if [ -n "$retired" ]; then
    rm -rf -- "$retired"
    retired=
  fi
}

cleanup() {
  if [ -n "$staging" ]; then
    rm -rf -- "$staging"
  fi
  # A version folder moved aside goes back if its new copy never took its place.
  if [ -n "$retired" ]; then
    if [ -e "$retired/version" ] && [ ! -e "$INSTALL_DIR/versions/$version" ]; then
      mv -T "$retired/version" "$INSTALL_DIR/versions/$version"
    fi
    rm -rf -- "$retired"
  fi
  # Stopped partway through an upgrade, by a failed command, a signal or a lost ssh session:
  # what the upgrade changed goes back, and the previous version starts again. Nothing may
  # interrupt that, and an output that went away must not stop it.
  if $in_flight; then
    trap '' HUP INT TERM PIPE
    set +e
    systemctl stop "$SERVICE"
    if promoted; then
      keep_upgrade
      start_service
      echo "install.sh: stopped partway, but $version had already become current, so it stays. Its log: journalctl -u motoservice" >&2
    else
      echo "install.sh: stopped partway; putting back what the upgrade to $version changed" >&2
      put_back_upgrade
      start_service
      echo "install.sh: $previous_version is starting again. Its log: journalctl -u motoservice" >&2
    fi
  fi
}

# --- The upgrade, as one transaction ---
#
# Before an upgrade changes anything, .upgrade/ holds what it will replace: "PREVIOUS VERSION" in
# versions, and a copy of the settings and of the feed token, or a note that there was none. The
# launcher, its runtime and the unit are set aside there when the release's own replace them.
# Keeping the upgrade removes the folder; putting it back restores what the folder holds. An
# install that dies partway leaves the folder, and the next one finishes from it first.

begin_upgrade() {
  rm -rf "$UPGRADE_DIR.new"
  mkdir -m 0700 "$UPGRADE_DIR.new"
  printf '%s %s\n' "$previous_version" "$version" >"$UPGRADE_DIR.new/versions"
  save_copy "$CONFIG_FILE" config.json
  # Only an upgrade that writes a feed token keeps the one it replaces, read as the service user
  # like every file of the data folder, and the one it writes: putting back restores the token only
  # while it is still that one, so a token someone wrote since is never undone.
  if [ -n "$feed_token_file" ]; then
    if runuser -u motoservice -- test -e "$DATA_DIR/feed-token"; then
      (umask 077 && read_data_file feed-token >"$UPGRADE_DIR.new/feed-token")
    else
      : >"$UPGRADE_DIR.new/feed-token.absent"
    fi
    (umask 077 && cat -- "$feed_token_file" >"$UPGRADE_DIR.new/feed-token.written")
  fi
  sync
  mv -T "$UPGRADE_DIR.new" "$UPGRADE_DIR"
  sync
}

# A copy of FILE as NAME in the folder begin_upgrade prepares, or NAME.absent if there is no FILE:
# save_copy FILE NAME
save_copy() {
  if [ -e "$1" ]; then
    cp -p -- "$1" "$UPGRADE_DIR.new/$2"
  else
    : >"$UPGRADE_DIR.new/$2.absent"
  fi
}

# Puts a root-owned copy of SOURCE at TARGET, in a folder only root can write. During an upgrade,
# what was there is set aside as .upgrade/NAME: swap_in SOURCE TARGET NAME
swap_in() {
  rm -rf "$2.new"
  cp -R "$1" "$2.new"
  chown -R root:root "$2.new"
  chmod -R u=rwX,go=rX "$2.new"
  if [ -e "$2" ]; then
    if [ -d "$UPGRADE_DIR" ] && [ ! -e "$UPGRADE_DIR/$3" ]; then
      mv -T "$2" "$UPGRADE_DIR/$3"
    else
      rm -rf "$2"
    fi
  fi
  mv -T "$2.new" "$2"
}

# What a release brings that root owns, so that the service can't change what supervises it: the
# launcher, its runtime and the unit.
swap_in_release() {
  swap_in "$HERE/bundle/node" "$INSTALL_DIR/runtime" runtime
  swap_in "$HERE/launcher" "$INSTALL_DIR/launcher" launcher
  swap_in "$HERE/motoservice.service" "$UNIT_FILE" motoservice.service
  systemctl daemon-reload
}

# A port below 1024 needs CAP_NET_BIND_SERVICE. While the settings name one, a drop-in grants the
# service that capability and no other; it still runs as its own user, never as root (architecture
# §6). Call it after each change to the settings: it reloads systemd, so the next start follows.
grant_low_ports() {
  local low
  low=$(js '
import fs from "node:fs";
let config = {};
try {
  config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
} catch {}
console.log([config.httpsPort ?? 8443, config.bootstrapPort ?? 8088].some((port) => port < 1024));
' "$CONFIG_FILE")
  if [ "$low" = true ]; then
    install -d -m 0755 -o root -g root "$DROP_IN_DIR"
    printf '%s\n' \
      '# install.sh writes this while a port of the service is below 1024, and removes it after.' \
      '[Service]' \
      'AmbientCapabilities=CAP_NET_BIND_SERVICE' \
      'CapabilityBoundingSet=CAP_NET_BIND_SERVICE' | write_file "$LOW_PORTS_FILE" root:root 0644
  else
    rm -f "$LOW_PORTS_FILE"
    # The folder goes too, unless it holds a drop-in of someone else's (systemctl edit).
    if [ -d "$DROP_IN_DIR" ]; then
      rmdir --ignore-fail-on-non-empty "$DROP_IN_DIR"
    fi
  fi
  systemctl daemon-reload
}

# The URL of HOST's root, without the port when it is the scheme's own: site_url SCHEME HOST PORT
site_url() {
  case $1:$3 in
    https:443 | http:80) echo "$1://$2" ;;
    *) echo "$1://$2:$3" ;;
  esac
}

# Ends the transaction; the rename makes that all or nothing.
end_upgrade() {
  if [ -d "$UPGRADE_DIR" ]; then
    mv -T "$UPGRADE_DIR" "$UPGRADE_DIR.done"
    rm -rf "$UPGRADE_DIR.done"
  fi
}

keep_upgrade() {
  end_upgrade
}

# Puts back what the upgrade changed: the settings, with the capability their ports need, the feed
# token, the launcher, its runtime and the unit, and asks for the previous version again. Call it
# with the service stopped. What it has put back leaves .upgrade/, so that running it again after
# a stop partway changes nothing twice.
put_back_upgrade() {
  local from name target
  if [ ! -d "$UPGRADE_DIR" ]; then
    return 0
  fi
  read -r from _ <"$UPGRADE_DIR/versions"
  put_back_file config.json "$CONFIG_FILE"
  if [ -e "$UPGRADE_DIR/feed-token.written" ] &&
    read_data_file feed-token 2>/dev/null | cmp -s - "$UPGRADE_DIR/feed-token.written"; then
    if [ -e "$UPGRADE_DIR/feed-token" ]; then
      write_token <"$UPGRADE_DIR/feed-token"
    elif [ -e "$UPGRADE_DIR/feed-token.absent" ]; then
      runuser -u motoservice -- rm -f -- "$DATA_DIR/feed-token"
    fi
  fi
  for name in runtime launcher motoservice.service; do
    case $name in
      motoservice.service) target=$UNIT_FILE ;;
      *) target=$INSTALL_DIR/$name ;;
    esac
    rm -rf "$target.new"
    if [ -e "$UPGRADE_DIR/$name" ]; then
      rm -rf "$target"
      mv -T "$UPGRADE_DIR/$name" "$target"
    fi
  done
  grant_low_ports
  printf '{ "version": "%s" }\n' "$from" | write_data_file pending.json
  end_upgrade
}

# put_back_file NAME TARGET
put_back_file() {
  if [ -e "$UPGRADE_DIR/$1" ]; then
    write_file "$2" root:motoservice 0640 <"$UPGRADE_DIR/$1"
  elif [ -e "$UPGRADE_DIR/$1.absent" ]; then
    rm -f "$2"
  fi
}

# Whether the launcher made the version being installed current: from then on it may have served
# requests, so going back is the owner's call (architecture §8, step 7). Only the launcher writes
# state.json, so ask with the service stopped, when the answer can't change any more:
# promoted [FROM TO]
promoted() {
  local from=${1:-$previous_version} to=${2:-$version} state
  state=$(read_state) || return 1
  IFS=, read -r current failed <<<"$state"
  [ "$to" != "$from" ] && [ "$current" = "$to" ]
}

# Finishes what an install that died (a power loss, a kill) left: a version folder moved aside,
# and an upgrade in .upgrade/, which is kept if the launcher made its version current and put
# back otherwise, as that install would have done.
finish_died_install() {
  local copy name from to
  for copy in "$INSTALL_DIR"/.retired.*/version; do
    name=${copy#"$INSTALL_DIR/.retired."}
    name=${name%.*/version}
    if [ -d "$copy" ] && [[ $name =~ $VERSION_PATTERN ]] && [ ! -e "$INSTALL_DIR/versions/$name" ]; then
      mv -T "$copy" "$INSTALL_DIR/versions/$name"
    fi
  done
  rm -rf "$INSTALL_DIR"/.retired.* "$INSTALL_DIR"/.staging.* "$UPGRADE_DIR.new" "$UPGRADE_DIR.done"
  if [ ! -d "$UPGRADE_DIR" ]; then
    return 0
  fi
  read -r from to <"$UPGRADE_DIR/versions"
  step "Finishing the upgrade from $from to $to that an earlier install left"
  systemctl stop "$SERVICE"
  if promoted "$from" "$to"; then
    keep_upgrade
  else
    put_back_upgrade
  fi
  start_service
}

# Opens both ports, once the install went through, so that a failed one leaves no rule behind.
open_firewall_ports() {
  if command -v ufw >/dev/null 2>&1 && grep -q '^Status: active' < <(ufw status); then
    step "Opening ports $https_port and $bootstrap_port in ufw"
    ufw allow "$https_port/tcp" comment MotoService >/dev/null
    ufw allow "$bootstrap_port/tcp" comment MotoService >/dev/null
  elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    step "Opening ports $https_port and $bootstrap_port in firewalld"
    firewall-cmd --quiet --permanent --add-port="$https_port/tcp" --add-port="$bootstrap_port/tcp"
    firewall-cmd --quiet --reload
  else
    step "Neither ufw nor firewalld is active: no ports to open"
  fi
}

# "current,failed versions separated by spaces", from state.json.
read_state() {
  read_data_file state.json | js '
import { json } from "node:stream/consumers";
const state = await json(process.stdin);
console.log(`${state.current},${(state.failed ?? []).join(" ")}`);
'
}

# Prints -1, 0 or 1 as version A is older than, the same as or newer than B, by SemVer
# precedence: compare_versions A B
compare_versions() {
  js '
const [a, b] = process.argv.slice(1).map((version) => {
  const [core, pre] = version.split(/-(.*)/s);
  return { core: core.split(".").map(Number), pre: pre ? pre.split(".") : [] };
});
const numeric = /^\d+$/;
function compare() {
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return Math.sign(a.core[i] - b.core[i]);
  }
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length);
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const [x, y] = [a.pre[i], b.pre[i]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (numeric.test(x) && numeric.test(y)) {
      if (Number(x) !== Number(y)) return Math.sign(Number(x) - Number(y));
    } else if (numeric.test(x) || numeric.test(y)) {
      return numeric.test(x) ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}
console.log(compare());
' "$1" "$2"
}

# The version the server answers with on HOST and PORT, or nothing while it doesn't answer:
# served_version HOST PORT
served_version() {
  read_data_file tls/ca/ca.crt 2>/dev/null | js '
import https from "node:https";
import { text } from "node:stream/consumers";
const [host, port] = process.argv.slice(1);
const ca = await text(process.stdin);
if (ca === "") process.exit(0);
const request = https.get({ host, port: Number(port), path: "/api/v1/meta", ca, timeout: 3000 }, (response) => {
  let body = "";
  response.setEncoding("utf8");
  response.on("data", (chunk) => (body += chunk));
  response.on("end", () => {
    try {
      console.log(JSON.parse(body).serverVersion ?? "");
    } catch {}
  });
});
request.on("timeout", () => request.destroy());
request.on("error", () => {});
' "$1" "$2" || true
}

# Where the server on HOST and PORT stands with its setup (architecture §6, First run, and §15):
# needed, safe-mode or done, or nothing while it doesn't answer: setup_state HOST PORT
setup_state() {
  read_data_file tls/ca/ca.crt 2>/dev/null | js '
import https from "node:https";
import { text } from "node:stream/consumers";
const [host, port] = process.argv.slice(1);
const ca = await text(process.stdin);
if (ca === "") process.exit(0);
const request = https.get({ host, port: Number(port), path: "/api/v1/setup", ca, timeout: 3000 }, (response) => {
  let body = "";
  response.setEncoding("utf8");
  response.on("data", (chunk) => (body += chunk));
  response.on("end", () => {
    try {
      const state = JSON.parse(body);
      console.log(state.safeMode === true ? "safe-mode" : state.needed === true ? "needed" : "done");
    } catch {}
  });
});
request.on("timeout", () => request.destroy());
request.on("error", () => {});
' "$1" "$2" || true
}

# Restarts the service and waits until the launcher has made VERSION current and it answers on
# HOST and PORT: start_and_wait VERSION HOST PORT. Sets outcome to ready, rolled-back (VERSION
# failed, and the launcher went back to $current), crashed (systemd had to start the launcher
# again) or timeout.
# How long start_and_wait waits for an outcome: the launcher's attempts at the pending version,
# then as many at the current one in its place, each at the ready timeout the unit gives the
# launcher and then the stop grace, and a minute to spare.
start_timeout() {
  local ready_ms=$DEFAULT_READY_TIMEOUT_MS assignment assignments
  read -ra assignments <<<"$(systemctl show --property Environment --value "$SERVICE")"
  for assignment in "${assignments[@]}"; do
    case $assignment in
      MOTOSERVICE_READY_TIMEOUT_MS=*) ready_ms=${assignment#*=} ;;
    esac
  done
  # The launcher refuses a value that is not a positive integer, and exits at once.
  if ! [[ $ready_ms =~ ^[1-9][0-9]{0,8}$ ]]; then
    ready_ms=$DEFAULT_READY_TIMEOUT_MS
  fi
  echo $((2 * LAUNCHER_ATTEMPTS * (ready_ms + LAUNCHER_STOP_GRACE_MS) / 1000 + 60))
}

start_and_wait() {
  local version=$1 host=$2 port=$3 restarts deadline notice state active sub now_restarts key value
  start_service restart
  restarts=$(systemctl show --property NRestarts --value "$SERVICE")
  deadline=$((SECONDS + $(start_timeout)))
  notice=$((SECONDS + 30))
  outcome='timeout'
  while [ "$SECONDS" -lt "$deadline" ]; do
    if state=$(read_state); then
      IFS=, read -r current failed <<<"$state"
    fi
    case " $failed " in
      *" $version "*)
        outcome=rolled-back
        return
        ;;
    esac
    if [ "$current" = "$version" ] && [ "$(served_version "$host" "$port")" = "$version" ]; then
      outcome=ready
      return
    fi
    # The launcher exits when no version starts, and systemd starts it again 5 s later: seen
    # at the exit, so that the service can be stopped first and one install is one launcher run.
    active='' sub='' now_restarts=''
    while IFS='=' read -r key value; do
      case $key in
        ActiveState) active=$value ;;
        SubState) sub=$value ;;
        NRestarts) now_restarts=$value ;;
      esac
    done < <(systemctl show --property ActiveState,SubState,NRestarts "$SERVICE")
    if [ "$active" = failed ] || [[ $sub == auto-restart* ]] || [ "$now_restarts" != "$restarts" ]; then
      outcome=crashed
      return
    fi
    if [ "$SECONDS" -ge "$notice" ]; then
      step "Still waiting for $version to start"
      notice=$((SECONDS + 30))
    fi
    sleep 1
  done
}

opt_listen=
opt_https_port=
opt_bootstrap_port=
opt_channel=
feed_token_file=
open_firewall=false
start=true
downgrade=false
while [ $# -gt 0 ]; do
  case $1 in
    --listen | --https-port | --bootstrap-port | --channel | --feed-token-file)
      if [ $# -lt 2 ] || [ -z "$2" ]; then
        fail "$1 needs a value"
      fi
      case $1 in
        --listen) opt_listen=$2 ;;
        --https-port) opt_https_port=$2 ;;
        --bootstrap-port) opt_bootstrap_port=$2 ;;
        --channel) opt_channel=$2 ;;
        --feed-token-file) feed_token_file=$2 ;;
      esac
      shift 2
      ;;
    --open-firewall)
      open_firewall=true
      shift
      ;;
    --no-start)
      start=false
      shift
      ;;
    --downgrade)
      downgrade=true
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      fail "unknown option: $1"
      ;;
  esac
done

# --- Checks, before anything changes ---

[ "$(id -u)" -eq 0 ] || fail "run it as root: sudo $0"
[ -d /run/systemd/system ] || fail "systemd is not running on this machine; MotoService needs it"
[ -r /etc/os-release ] || fail "/etc/os-release is missing; MotoService supports Ubuntu and Debian"
# shellcheck source=/dev/null
os_ids=$(. /etc/os-release && echo "${ID:-} ${ID_LIKE:-}")
# shellcheck source=/dev/null
os_name=$(. /etc/os-release && echo "${PRETTY_NAME:-${ID:-unknown}}")
case " $os_ids " in
  *" ubuntu "* | *" debian "*) ;;
  *) fail "$os_name is not supported; MotoService supports Ubuntu and Debian" ;;
esac
if ! { [ -x "$NODE" ] && [ -f "$HERE/launcher/launcher.mjs" ] && [ -f "$HERE/motoservice.service" ] &&
  [ -f "$HERE/bundle/bundle.json" ]; }; then
  fail "$HERE is not a complete release; unpack the whole tarball and run install.sh from it"
fi
# The platform the release is for, read without its Node runtime, which runs on no other (ADR 0003),
# from the bundle.json that packaging/build-bundle.ts writes.
platform=$(sed -n 's/.*"platform":[[:space:]]*"\([a-z0-9-]*\)".*/\1/p' "$HERE/bundle/bundle.json")
case $platform in
  linux-x64) architecture=amd64 ;;
  linux-arm64) architecture=arm64 ;;
  *) fail "bundle.json names no platform this install.sh knows: ${platform:-none}" ;;
esac
readonly LIBATOMIC=libatomic1:$architecture
# The system's architecture, not the kernel's: a Raspberry Pi can run a 32-bit system on a 64-bit
# kernel.
system=$(dpkg --print-architecture)
if [ "$system" != "$architecture" ]; then
  case $system in
    armhf | armel | i386) fail "this release is for $platform ($architecture) systems, and this one is 32-bit $system: MotoService needs a 64-bit system" ;;
    *) fail "this release is for $platform ($architecture) systems, and this one is $system" ;;
  esac
fi
# The checks below run on the release's Node runtime, which needs libatomic, missing from a minimal
# Ubuntu or Debian. Installing it is the one change made before them.
if [ "$(dpkg-query -W -f="\${db:Status-Status}" "$LIBATOMIC" 2>/dev/null)" != installed ]; then
  step "Installing libatomic1, which the release's Node.js needs"
  install_libatomic || fail "apt-get could not install libatomic1; install it, then run install.sh again"
fi
"$NODE" --version >/dev/null 2>&1 ||
  fail "the release's Node.js does not run on this machine: $("$NODE" --version 2>&1 | head -n 1)"

release=$(js '
import fs from "node:fs";
const bundle = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
console.log(`${bundle.version},${bundle.platform}`);
' "$HERE/bundle/bundle.json")
IFS=, read -r version bundle_platform <<<"$release"
[[ $version =~ $VERSION_PATTERN ]] || fail "bundle.json names no valid version: $version"
[ "$bundle_platform" = "$platform" ] || fail "bundle.json names two platforms: $platform and $bundle_platform"

finish_died_install

installed=false
order=0
current=
failed=
if [ -e "$DATA_DIR/state.json" ]; then
  installed=true
  state=$(read_state) || fail "cannot read $DATA_DIR/state.json (see the error above)"
  IFS=, read -r current failed <<<"$state"
  order=$(compare_versions "$version" "$current")
  if [ "$order" -lt 0 ]; then
    if ! $downgrade; then
      fail "this release, $version, is older than the installed $current. Going back puts back the copy of the database made before a newer version changed it, so what was written since is lost (architecture §8): install $current or a newer release, or run install.sh with --downgrade to go back anyway"
    fi
    echo "install.sh: going back from $current to $version; if a newer version changed the database, it goes back to the copy made before, and what was written since is lost (architecture §8)" >&2
  fi
  case " $failed " in
    *" $version "*)
      fail "$version was installed before and never got ready, so the server went back to $current. Install a newer release"
      ;;
  esac
  # Settings and a version left for the next start would not be tried first (see below).
  if ! $start; then
    fail "MotoService is already installed here; --no-start is only for preparing a machine image, so run install.sh without it"
  fi
fi

previous_config=
if [ -e "$CONFIG_FILE" ]; then
  previous_config=$(cat "$CONFIG_FILE")
fi
existing=$(printf '%s' "$previous_config" | js '
import { text } from "node:stream/consumers";
const source = await text(process.stdin);
let config = {};
if (source !== "") {
  try {
    config = JSON.parse(source);
  } catch {
    console.error(`${process.argv[1]} is not valid JSON: fix it or remove it`);
    process.exit(1);
  }
}
console.log([config.httpsPort, config.bootstrapPort, config.channel, config.listen].map((value) => value ?? "").join(","));
' "$CONFIG_FILE")
IFS=, read -r had_https_port had_bootstrap_port had_channel had_listen <<<"$existing"
old_https_port=${had_https_port:-8443}
old_bootstrap_port=${had_bootstrap_port:-8088}
https_port=${opt_https_port:-$old_https_port}
bootstrap_port=${opt_bootstrap_port:-$old_bootstrap_port}
channel=${opt_channel:-${had_channel:-stable}}
listen=${opt_listen:-$had_listen}
if [ "$listen" = all ]; then
  listen=
fi

valid_port() {
  [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]
}
valid_port "$https_port" || fail "the HTTPS port must be a number from 1 to 65535, not $https_port"
valid_port "$bootstrap_port" || fail "the bootstrap port must be a number from 1 to 65535, not $bootstrap_port"
[ "$https_port" != "$bootstrap_port" ] || fail "the HTTPS and bootstrap ports must differ"
case $channel in
  canary | stable) ;;
  *) fail "the channel is canary or stable, not $channel" ;;
esac
if [ -n "$listen" ]; then
  js '
import net from "node:net";
const [address, ranges] = process.argv.slice(1);
const permitted = new net.BlockList();
for (const range of ranges.split(" ")) {
  const [base, prefix] = range.split("/");
  permitted.addSubnet(base, Number(prefix), net.isIP(base) === 6 ? "ipv6" : "ipv4");
}
const family = net.isIP(address);
process.exit(family !== 0 && permitted.check(address, family === 6 ? "ipv6" : "ipv4") ? 0 : 1);
' "$listen" "$PRIVATE_RANGES" ||
    fail "$listen is not a private address; the workshop serves its LAN only"
  if ! grep -Fxq -- "$listen" < <(ip -o address show | awk '{ split($4, address, "/"); print address[1] }'); then
    if [ -z "$opt_listen" ]; then
      fail "$listen, kept from the earlier install, is not an address of this machine now (see: ip -brief address). Give --listen with the address to serve on, or --listen all for every interface"
    fi
    fail "$listen is not an address of this machine (see: ip -brief address)"
  fi
fi
if [ -n "$feed_token_file" ]; then
  [ -s "$feed_token_file" ] || fail "$feed_token_file is missing or empty"
fi
# Only unpublished builds wrote the token here. It lives in the data folder now, and a secret must
# neither be lost nor stay behind, so the one who put it here moves it.
if [ -e "$CONFIG_DIR/feed-token" ]; then
  fail "$CONFIG_DIR/feed-token is from an unpublished build; copy it elsewhere, remove it, then give the copy with --feed-token-file"
fi

running=false
if systemctl is-active --quiet "$SERVICE"; then
  running=true
fi
for port in "$https_port" "$bootstrap_port"; do
  # A running service holds its own ports until it restarts.
  if $running && { [ "$port" = "$old_https_port" ] || [ "$port" = "$old_bootstrap_port" ]; }; then
    continue
  fi
  if grep -q . < <(ss -Hltn "sport = :$port"); then
    fail "port $port is in use by another program; choose another with --https-port or --bootstrap-port"
  fi
done

# Settings the server can't use would make the launcher blame the new version, so new network
# settings are first tried with the current version, and taken back if it can't start.
network_changed=false
if $installed && { [ "$https_port" != "$old_https_port" ] ||
  [ "$bootstrap_port" != "$old_bootstrap_port" ] || [ "$listen" != "$had_listen" ]; }; then
  network_changed=true
fi

# --- Install ---

step "Installing MotoService $version on $os_name"
if ! id -u motoservice >/dev/null 2>&1; then
  useradd --system --user-group --home-dir "$DATA_DIR" --no-create-home \
    --shell /usr/sbin/nologin motoservice
fi
install -d -m 0755 -o root -g root "$INSTALL_DIR"
install -d -m 0755 -o motoservice -g motoservice "$INSTALL_DIR/versions"
install -d -m 0750 -o motoservice -g motoservice "$DATA_DIR"
install -d -m 0750 -o root -g motoservice "$CONFIG_DIR"

staging=
retired=
in_flight=false
previous_version=$current
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 141' PIPE
place_version

# From here on, a failed upgrade puts back what it changed.
if $installed; then
  in_flight=true
  begin_upgrade
fi

config=$(printf '%s' "$previous_config" | js '
import { text } from "node:stream/consumers";
const [httpsPort, bootstrapPort, channel, listen] = process.argv.slice(1);
const source = await text(process.stdin);
const next = { ...(source === "" ? {} : JSON.parse(source)), httpsPort: Number(httpsPort), bootstrapPort: Number(bootstrapPort), channel };
if (listen) next.listen = listen;
else delete next.listen;
console.log(JSON.stringify(next, null, 2));
' "$https_port" "$bootstrap_port" "$channel" "$listen")
printf '%s\n' "$config" | write_file "$CONFIG_FILE" root:motoservice 0640
grant_low_ports
if [ -n "$feed_token_file" ]; then
  write_token <"$feed_token_file"
fi

# Going back: the updater must not bring back what was left, so it takes only releases newer than
# the newest version install.sh went back from (architecture §8, step 7). Should this install fail,
# that version still runs, and the updater only takes newer ones anyway.
if [ "$order" -lt 0 ]; then
  held=$(read_data_file downgraded-from 2>/dev/null) || held=
  if ! [[ $held =~ $VERSION_PATTERN ]] || [ "$(compare_versions "$current" "$held")" -gt 0 ]; then
    held=$current
  fi
  printf '%s\n' "$held" | write_data_file downgraded-from
fi

probe_host=${listen:-127.0.0.1}

if ! $installed; then
  # A first install has nothing to try first or to go back to. It writes state.json; after that
  # only the launcher writes it, and the version to start is asked for in pending.json
  # (architecture §6, The launcher).
  printf '{\n  "current": "%s",\n  "failed": []\n}\n' "$version" | write_data_file state.json
  swap_in_release
  systemctl enable --quiet "$SERVICE"
  sync
  if ! $start; then
    if $open_firewall; then
      open_firewall_ports
    fi
    step "MotoService $version is installed and starts at the next boot"
    exit 0
  fi
  step "Starting MotoService $version"
  start_and_wait "$version" "$probe_host" "$https_port"
  if [ "$outcome" != ready ]; then
    journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
    fail "MotoService $version did not start. Its log: journalctl -u motoservice"
  fi
else
  # 1. New network settings, tried with the current version and launcher: settings the server
  #    can't use would otherwise make the launcher blame the new version.
  if $network_changed; then
    step "Trying the new network settings with $previous_version"
    printf '{ "version": "%s" }\n' "$previous_version" | write_data_file pending.json
    start_and_wait "$previous_version" "$probe_host" "$https_port"
    if [ "$outcome" != ready ]; then
      tried=$outcome
      step "Putting the previous settings back"
      systemctl stop "$SERVICE"
      put_back_upgrade
      in_flight=false
      start_and_wait "$previous_version" "${had_listen:-127.0.0.1}" "$old_https_port"
      if [ "$outcome" = ready ]; then
        fail "$previous_version did not start with the new network settings ($tried), so the previous ones are back and it runs with them. Its log: journalctl -u motoservice"
      fi
      fail "$previous_version did not start with the new network settings ($tried), nor with the previous ones put back. Its log: journalctl -u motoservice"
    fi
  fi

  # 2. The release: its launcher, runtime and unit, tried together with its version. If that
  #    fails, what the upgrade changed comes back, settings included, and the request for the
  #    version is withdrawn.
  swap_in_release
  systemctl enable --quiet "$SERVICE"
  if [ "$order" -lt 0 ]; then
    # The owner accepted losing data with --downgrade, so the older version may put back the copy
    # of the database made before a newer version changed it (architecture §8, step 7).
    printf '{ "version": "%s", "downgrade": true }\n' "$version" | write_data_file pending.json
  else
    printf '{ "version": "%s" }\n' "$version" | write_data_file pending.json
  fi
  sync
  step "Starting MotoService $version"
  start_and_wait "$version" "$probe_host" "$https_port"
  if [ "$outcome" = ready ]; then
    keep_upgrade
    in_flight=false
  else
    tried=$outcome
    systemctl stop "$SERVICE"
    if promoted; then
      keep_upgrade
      in_flight=false
      start_service
      journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
      back="go back to $previous_version with its install.sh"
      if [ "$order" -gt 0 ]; then
        back="$back --downgrade"
      fi
      if [ "$tried" = crashed ]; then
        fail "MotoService $version became current and then stopped, and systemd keeps starting it. Install a fixed release, or $back. Its log: journalctl -u motoservice"
      fi
      fail "MotoService $version became current but does not answer on $probe_host port $https_port. Install a fixed release, or $back. Its log: journalctl -u motoservice"
    fi
    step "Putting back what the upgrade to $version changed"
    put_back_upgrade
    in_flight=false
    start_and_wait "$previous_version" "${had_listen:-127.0.0.1}" "$old_https_port"
    if [ "$tried" = rolled-back ]; then
      if [ "$outcome" = ready ]; then
        fail "$version never got ready, so the server went back to $previous_version, with its launcher and settings. Its log: journalctl -u motoservice"
      fi
      fail "$version never got ready, and $previous_version did not start again with its launcher and settings. Its log: journalctl -u motoservice"
    fi
    journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
    if [ "$outcome" = ready ]; then
      fail "MotoService $version did not start ($tried), so $previous_version runs again, with its launcher and settings. $version is not marked failed: install it again once its log shows why. Its log: journalctl -u motoservice"
    fi
    fail "MotoService $version did not start ($tried), nor $previous_version with its launcher and settings: the machine may be at fault. Its log: journalctl -u motoservice"
  fi
fi

if $open_firewall; then
  open_firewall_ports
fi

fingerprint=$(read_data_file tls/ca/ca.crt | js '
import { X509Certificate } from "node:crypto";
import { text } from "node:stream/consumers";
console.log(new X509Certificate(await text(process.stdin)).fingerprint256);
')
if [ -n "$listen" ]; then
  hosts=("$listen")
else
  read -ra hosts <<<"$(hostname -I 2>/dev/null || true)"
fi
echo
echo "MotoService $version is running."
echo "On each workshop PC, install the workshop certificate from its page, then open the CRM:"
for host in "${hosts[@]}"; do
  case $host in
    *:*) host="[$host]" ;;
  esac
  echo "  certificate page  $(site_url http "$host" "$bootstrap_port")"
  echo "  CRM               $(site_url https "$host" "$https_port")"
done
echo "Workshop certificate SHA-256: $fingerprint"
# A new server sets itself up with the owner admin, whose password is admin, until that owner
# chooses another (architecture §6, First run); safe mode offers a restore to that owner (§15).
case $(setup_state "$probe_host" "$https_port") in
  needed)
    echo "First sign-in: login admin, password admin."
    echo "  On the first PC, open the CRM and sign in with them: it then asks for a new password."
    ;;
  safe-mode)
    echo "Safe mode: the database is damaged."
    echo "  On a PC, open the CRM, sign in as admin with the password admin, and restore a backup."
    ;;
esac
echo "Log: journalctl -u motoservice"
