#!/bin/bash
# Installs the MotoService server from this release, or upgrades an installed server to it
# (architecture §6). It never prompts: every answer is an option, so it runs unattended over ssh.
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
readonly SERVICE=motoservice
readonly VERSION_PATTERN='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
# Three attempts at the launcher's default ready timeout of 120 s, with room to spare.
readonly START_TIMEOUT_S=600

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
readonly HERE
readonly NODE=$HERE/bundle/node/bin/node

usage() {
  cat <<'USAGE'
Usage: sudo ./install.sh [options]

Installs the MotoService server from this release, or upgrades an installed server to it.
Settings from an earlier install are kept unless an option changes them.

Options:
  --listen ADDRESS         serve on this LAN address only (default: every interface)
  --https-port PORT        port of the CRM and its API (default 8443)
  --bootstrap-port PORT    port of the certificate page for new PCs (default 8088)
  --channel canary|stable  update channel (default stable)
  --feed-token-file FILE   read-only token for the update feed
  --open-firewall          open both ports in ufw or firewalld
  --no-start               enable the service for the next boot without starting it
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

# Runs a JavaScript module on the release's own Node runtime: js CODE [ARGUMENT...]
js() {
  local code=$1
  shift
  "$NODE" --input-type=module -e "$code" -- "$@"
}

# Replaces FILE with standard input in one rename: write_file FILE OWNER:GROUP MODE
write_file() {
  local temporary=$1.new
  (umask 077 && cat >"$temporary")
  chown "$2" "$temporary"
  chmod "$3" "$temporary"
  mv -f "$temporary" "$1"
}

# Replaces the folder TARGET with a root-owned copy of SOURCE: replace_dir SOURCE TARGET
replace_dir() {
  rm -rf "$2.new" "$2.old"
  cp -R "$1" "$2.new"
  chown -R root:root "$2.new"
  chmod -R u=rwX,go=rX "$2.new"
  if [ -e "$2" ]; then
    mv "$2" "$2.old"
  fi
  mv "$2.new" "$2"
  rm -rf "$2.old"
}

# The version the server answers with, or nothing while it is not serving yet.
served_version() {
  js '
import fs from "node:fs";
import https from "node:https";
const [caFile, host, port] = process.argv.slice(1);
let ca;
try {
  ca = fs.readFileSync(caFile, "utf8");
} catch {
  process.exit(0);
}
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
' "$DATA_DIR/tls/ca/ca.crt" "$1" "$2"
}

# "current,failed versions separated by spaces", from state.json.
read_state() {
  js '
import fs from "node:fs";
const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
console.log(`${state.current},${(state.failed ?? []).join(" ")}`);
' "$DATA_DIR/state.json"
}

opt_listen=
opt_https_port=
opt_bootstrap_port=
opt_channel=
feed_token_file=
open_firewall=false
start=true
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
[ "$(uname -m)" = x86_64 ] || fail "this release is for x86-64 machines, not $(uname -m)"
if ! { [ -x "$NODE" ] && [ -f "$HERE/launcher/launcher.mjs" ] && [ -f "$HERE/motoservice.service" ]; }; then
  fail "$HERE is not a complete release; unpack the whole tarball and run install.sh from it"
fi

release=$(js '
import fs from "node:fs";
const bundle = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
console.log(`${bundle.version},${bundle.platform}`);
' "$HERE/bundle/bundle.json")
IFS=, read -r version platform <<<"$release"
[[ $version =~ $VERSION_PATTERN ]] || fail "bundle.json names no valid version: $version"
[ "$platform" = linux-x64 ] || fail "this release is for $platform, not linux-x64"

installed=false
current=
failed=
if [ -e "$DATA_DIR/state.json" ]; then
  installed=true
  state=$(read_state) || fail "cannot read $DATA_DIR/state.json (see the error above)"
  IFS=, read -r current failed <<<"$state"
  case " $failed " in
    *" $version "*)
      fail "$version was installed before and never got ready, so the server went back to $current. Install a newer release"
      ;;
  esac
fi

existing=$(js '
import fs from "node:fs";
const file = process.argv[1];
let config = {};
try {
  config = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (error) {
  if (error.code !== "ENOENT") {
    console.error(`${file} is not valid JSON: fix it or remove it`);
    process.exit(1);
  }
}
console.log([config.httpsPort, config.bootstrapPort, config.channel, config.listen].map((value) => value ?? "").join(","));
' "$CONFIG_FILE")
IFS=, read -r had_https_port had_bootstrap_port had_channel had_listen <<<"$existing"
https_port=${opt_https_port:-${had_https_port:-8443}}
bootstrap_port=${opt_bootstrap_port:-${had_bootstrap_port:-8088}}
channel=${opt_channel:-${had_channel:-stable}}
listen=${opt_listen:-$had_listen}

valid_port() {
  [[ $1 =~ ^[0-9]{4,5}$ ]] && [ "$1" -ge 1024 ] && [ "$1" -le 65535 ]
}
valid_port "$https_port" || fail "the HTTPS port must be a number from 1024 to 65535, not $https_port"
valid_port "$bootstrap_port" || fail "the bootstrap port must be a number from 1024 to 65535, not $bootstrap_port"
[ "$https_port" != "$bootstrap_port" ] || fail "the HTTPS and bootstrap ports must differ"
case $channel in
  canary | stable) ;;
  *) fail "the channel is canary or stable, not $channel" ;;
esac
if [ -n "$listen" ]; then
  ip -o address show | awk '{ split($4, address, "/"); print address[1] }' | grep -Fxq -- "$listen" ||
    fail "$listen is not an address of this machine (see: ip -brief address)"
fi
if [ -n "$feed_token_file" ]; then
  [ -s "$feed_token_file" ] || fail "$feed_token_file is missing or empty"
fi

running=false
if systemctl is-active --quiet "$SERVICE"; then
  running=true
else
  for port in "$https_port" "$bootstrap_port"; do
    if ss -Hltn "sport = :$port" | grep -q .; then
      fail "port $port is in use by another program; choose another with --https-port or --bootstrap-port"
    fi
  done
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

# The version folder belongs to the service, so that the updater can remove old versions.
target=$INSTALL_DIR/versions/$version
if [ ! -d "$target" ]; then
  rm -rf "$target.partial"
  cp -R "$HERE/bundle" "$target.partial"
  chown -R motoservice:motoservice "$target.partial"
  chmod -R u=rwX,go=rX "$target.partial"
  mv "$target.partial" "$target"
fi
# The launcher and its runtime belong to root: the service can't change what supervises it.
replace_dir "$HERE/bundle/node" "$INSTALL_DIR/runtime"
replace_dir "$HERE/launcher" "$INSTALL_DIR/launcher"

config=$(js '
import fs from "node:fs";
const [file, httpsPort, bootstrapPort, channel, listen] = process.argv.slice(1);
let config = {};
try {
  config = JSON.parse(fs.readFileSync(file, "utf8"));
} catch {}
const next = { ...config, httpsPort: Number(httpsPort), bootstrapPort: Number(bootstrapPort), channel };
if (listen) next.listen = listen;
console.log(JSON.stringify(next, null, 2));
' "$CONFIG_FILE" "$https_port" "$bootstrap_port" "$channel" "$listen")
printf '%s\n' "$config" | write_file "$CONFIG_FILE" root:motoservice 0640
if [ -n "$feed_token_file" ]; then
  write_file "$CONFIG_DIR/feed-token" root:motoservice 0640 <"$feed_token_file"
fi

# The first install writes state.json; after that only the launcher writes it, and an upgrade
# asks for the new version in pending.json (architecture §6, The launcher).
if $installed; then
  printf '{ "version": "%s" }\n' "$version" |
    write_file "$DATA_DIR/pending.json" motoservice:motoservice 0640
else
  printf '{\n  "current": "%s",\n  "failed": []\n}\n' "$version" |
    write_file "$DATA_DIR/state.json" motoservice:motoservice 0640
fi

install -m 0644 -o root -g root "$HERE/motoservice.service" "$UNIT_FILE"
systemctl daemon-reload
systemctl enable --quiet "$SERVICE"
sync

if $open_firewall; then
  if command -v ufw >/dev/null 2>&1 && ufw status | grep -q '^Status: active'; then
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
fi

if ! $start; then
  if $running; then
    step "MotoService keeps running its current version; $version starts at the next restart"
  else
    step "MotoService $version is installed and starts at the next boot"
  fi
  exit 0
fi

# --- Start, and wait until the launcher has decided ---

step "Starting MotoService $version"
systemctl restart "$SERVICE"
restarts=$(systemctl show --property NRestarts --value "$SERVICE")
probe_host=${listen:-127.0.0.1}
deadline=$((SECONDS + START_TIMEOUT_S))
notice=$((SECONDS + 30))
outcome=timeout
while [ "$SECONDS" -lt "$deadline" ]; do
  if state=$(read_state); then
    IFS=, read -r current failed <<<"$state"
  fi
  case " $failed " in
    *" $version "*)
      outcome=rolled-back
      break
      ;;
  esac
  if [ "$current" = "$version" ] && [ "$(served_version "$probe_host" "$https_port")" = "$version" ]; then
    outcome=ready
    break
  fi
  # The launcher exits when the current version can't start, and systemd starts it again.
  if [ "$(systemctl show --property NRestarts --value "$SERVICE")" != "$restarts" ]; then
    outcome=crashed
    break
  fi
  if [ "$SECONDS" -ge "$notice" ]; then
    step "Still waiting for $version to start"
    notice=$((SECONDS + 30))
  fi
  sleep 1
done

case $outcome in
  rolled-back)
    fail "$version never got ready, so the server went back to $current. Its log: journalctl -u motoservice"
    ;;
  crashed | timeout)
    journalctl -u "$SERVICE" -n 30 --no-pager >&2 || true
    fail "MotoService $version did not start. Its log: journalctl -u motoservice"
    ;;
esac

fingerprint=$(js '
import fs from "node:fs";
import { X509Certificate } from "node:crypto";
console.log(new X509Certificate(fs.readFileSync(process.argv[1])).fingerprint256);
' "$DATA_DIR/tls/ca/ca.crt")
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
  echo "  certificate page  http://$host:$bootstrap_port"
  echo "  CRM               https://$host:$https_port"
done
echo "Workshop certificate SHA-256: $fingerprint"
echo "Log: journalctl -u motoservice"
