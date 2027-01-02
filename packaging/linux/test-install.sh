#!/bin/bash
# CI only: installs two releases on this machine's systemd and checks the image install on a
# machine without libatomic1, the first start and finishing the setup as it says, an upgrade,
# refusing a feed token where unpublished builds kept it, refusing an older release, a repair,
# changed network settings, undoing a release whose launcher fails or whose unit systemd rejects,
# recovering what an install that died left aside, the rollback of a release that never gets
# ready, keeping a release that became current even when the install is stopped, going back by
# hand, and a clean stop (architecture §6).
# It changes the machine, so run it as root on a disposable one:
#   test-install.sh FIRST.tar.gz SECOND.tar.gz
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 FIRST.tar.gz SECOND.tar.gz" >&2
  exit 2
fi
readonly STATE=/var/lib/motoservice/state.json
readonly CONFIG=/etc/motoservice/config.json
readonly PENDING=/var/lib/motoservice/pending.json
readonly UNIT=/etc/systemd/system/motoservice.service
readonly TOKEN=/var/lib/motoservice/feed-token
readonly HELD=/var/lib/motoservice/downgraded-from
readonly CA=/var/lib/motoservice/tls/ca/ca.crt
readonly DATABASE=/var/lib/motoservice/motoservice.db
readonly DROP_IN=/etc/systemd/system/motoservice.service.d
readonly LOW_PORTS=$DROP_IN/low-ports.conf
# Where servers before #93 kept their setup code.
readonly SETUP_CODE=/var/lib/motoservice/setup-code

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fail() {
  echo "FAILED: $*" >&2
  exit 1
}

# expect DESCRIPTION ACTUAL EXPECTED
expect() {
  [ "$2" = "$3" ] || fail "$1: expected '$3', got '$2'"
  echo "ok: $1"
}

# The version the API serves, checked against the workshop CA and the name localhost.
served() {
  curl -fsS --max-time 5 --cacert "$CA" https://localhost:8443/api/v1/meta | jq -r .serverVersion
}

# Whether the server still waits for its owner to finish the setup.
setup_needed() {
  curl -fsS --max-time 5 --cacert "$CA" https://localhost:8443/api/v1/setup | jq -r .needed
}

# post PATH BODY: posts BODY to the API as the first PC would, with the cookies in $work/cookies,
# which keeps those it gets, and prints the HTTP status.
post() {
  curl -sS --max-time 30 --cacert "$CA" -o /dev/null -w '%{http_code}' \
    -b "$work/cookies" -c "$work/cookies" \
    -H 'content-type: application/json' --data "$2" "https://localhost:8443$1"
}

# sign_in LOGIN PASSWORD: signs in as the first PC would, and prints the HTTP status.
sign_in() {
  # shellcheck disable=SC2016
  post /api/v1/auth/sign-in "$(jq -n --arg login "$1" --arg password "$2" \
    '{ login: $login, password: $password }')"
}

# finish_setup: the owner, signed in as admin, chooses a password, and prints the HTTP status.
finish_setup() {
  post /api/v1/setup/finish "$(jq -n '{
    workshop: { name: "CI workshop", timezone: "Europe/Moscow" },
    owner: { displayName: "CI owner", login: "owner", password: "ci-password-2026" }
  }')"
}

# signed_in JAR: the HTTP status of asking for the session with the cookies in JAR.
signed_in() {
  curl -sS --max-time 5 --cacert "$CA" -o /dev/null -w '%{http_code}' -b "$1" \
    https://localhost:8443/api/v1/auth/session
}

exists() {
  if [ -e "$1" ]; then echo yes; else echo no; fi
}

wait_served() {
  for _ in $(seq 60); do
    if [ "$(served 2>/dev/null || true)" = "$1" ]; then
      return
    fi
    sleep 1
  done
}

unpack() {
  mkdir "$work/$2"
  tar -xzf "$1" -C "$work/$2" --strip-components=1
}

# hold_port listen|bind [PORT]: another program holds TCP port PORT, 9443 by default, until
# stop_holding: listening, or bound without listening, which install.sh can't see but the server
# can't bind either.
hold_port() {
  python3 -c '
import socket, sys, time
held = socket.socket()
held.bind(("0.0.0.0", int(sys.argv[2])))
if sys.argv[1] == "listen":
    held.listen()
time.sleep(600)
' "$1" "${2:-9443}" &
  holder=$!
  sleep 1
}

stop_holding() {
  kill "$holder"
  wait "$holder" 2>/dev/null || true
}

# The effective and the bounding capability sets of the server, which the launcher starts, in
# /proc's hex: what it has, and the most it could ever get.
server_capabilities() {
  local server
  server=$(pgrep -P "$(systemctl show --property MainPID --value motoservice)" | head -n 1)
  awk '/^CapEff:/ { effective = $2 } /^CapBnd:/ { bounding = $2 } END { print effective, bounding }' \
    "/proc/$server/status"
}

# Files an install keeps only while it runs.
leftovers() {
  {
    find /opt/motoservice -maxdepth 1 \( -name '.upgrade*' -o -name '*.new' \
      -o -name '.staging.*' -o -name '.retired.*' \)
    find /etc/systemd/system -maxdepth 1 -name 'motoservice.service.*'
    find /etc/motoservice -maxdepth 1 -name '*.new'
  } | wc -l
}

# refused DESCRIPTION MESSAGE COMMAND...: the command fails, saying MESSAGE.
refused() {
  local description=$1 message=$2
  shift 2
  if "$@" 2>"$work/error"; then
    fail "$description: it succeeded"
  fi
  grep -qF -- "$message" "$work/error" || fail "$description: $(cat "$work/error")"
  echo "ok: $description"
}

unpack "$1" first
unpack "$2" second
v1=$(jq -r .version "$work/first/bundle/bundle.json")
v2=$(jq -r .version "$work/second/bundle/bundle.json")

echo "--- Releases for other systems are refused, before anything changes"
other=$work/other-system
cp -a "$work/first" "$other"
# The release for the other architecture: x64 on arm64, and arm64 on x64 (ADR 0003).
case $(dpkg --print-architecture) in
  amd64) other_platform=linux-arm64 ;;
  *) other_platform=linux-x64 ;;
esac
jq --arg platform "$other_platform" '.platform = $platform' "$work/first/bundle/bundle.json" \
  >"$other/bundle/bundle.json"
refused "a release for $other_platform" "this release is for $other_platform" "$other/install.sh"
jq '.platform = "linux-riscv64"' "$work/first/bundle/bundle.json" >"$other/bundle/bundle.json"
refused "a release for a platform install.sh doesn't know" \
  "bundle.json names no platform this install.sh knows: linux-riscv64" "$other/install.sh"
rm -rf "$other"

echo "--- The production image: installed and enabled, not started"
# A minimal Ubuntu lacks libatomic1, which the release's Node.js needs. The runner has it, so it is
# taken away, leaving what depends on it as it is, for install.sh to put back.
libatomic=libatomic1:$(dpkg --print-architecture)
for _ in 1 2 3 4 5 6; do
  removal=$(dpkg --remove --force-depends "$libatomic" 2>&1) && break
  sleep 10
done
[ "$(dpkg-query -W -f="\${db:Status-Status}" "$libatomic" 2>/dev/null)" != installed ] ||
  fail "libatomic1 could not be removed to test its install: $removal"
if ! image=$("$work/first/install.sh" --no-start --channel canary); then
  echo "$image"
  fail "the image install failed"
fi
echo "$image"
grep -Fq "Installing libatomic1" <<<"$image" || fail "install.sh did not install libatomic1"
expect "libatomic1 is installed" \
  "$(dpkg-query -W -f="\${db:Status-Status}" "$libatomic")" installed
expect "the service is enabled" "$(systemctl is-enabled motoservice)" enabled
expect "the service is not running" "$(systemctl is-active motoservice || true)" inactive
expect "nothing unique to a server exists yet" "$(ls -A /var/lib/motoservice)" state.json
expect "state.json names $v1" "$(jq -r .current "$STATE")" "$v1"

# The public Releases need no token (architecture §8, Feeds), so this server would otherwise update
# itself from the real canary channel partway through the test. A closed port on this machine
# stands in for the feed. Every later install keeps the setting, and rewriting the file in place
# keeps its owner and mode.
offline=$(jq '. + { feedUrl: "http://127.0.0.1:9/repos/none" }' "$CONFIG")
printf '%s\n' "$offline" >"$CONFIG"

echo "--- Listen addresses the server can't use are refused"
refused "a public address" "203.0.113.7 is not a private address" \
  "$work/first/install.sh" --listen 203.0.113.7
refused "an address of another machine" "192.168.255.254 is not an address of this machine" \
  "$work/first/install.sh" --listen 192.168.255.254

echo "--- First start"
if ! first_start=$("$work/first/install.sh"); then
  echo "$first_start"
  fail "the first start failed"
fi
echo "$first_start"
expect "the API serves $v1 under the workshop CA" "$(served)" "$v1"
expect "the bootstrap page answers" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:8088/)" 200
expect "the channel given before is kept" "$(jq -r .channel "$CONFIG")" canary
expect "the stand-in feed is kept" "$(jq -r .feedUrl "$CONFIG")" http://127.0.0.1:9/repos/none
expect "the service runs as motoservice" \
  "$(ps -o user:32= -p "$(systemctl show --property MainPID --value motoservice)")" motoservice
# Under the unit's sandbox and umask, so no other user reads it.
expect "the server made its database" "$(stat -c '%U:%G %a' "$DATABASE")" "motoservice:motoservice 640"
systemd-analyze security motoservice --no-pager | tail -n 1

echo "--- Finishing the setup as admin, as install.sh said"
grep -qx 'First sign-in: login admin, password admin.' <<<"$first_start" ||
  fail "install.sh printed no first sign-in"
expect "the server keeps no setup code" "$(exists "$SETUP_CODE")" no
expect "the server waits for its setup" "$(setup_needed)" true
: >"$work/cookies"
expect "a wrong password is refused" "$(sign_in admin wrong)" 401
expect "admin / admin signs in, which pairs the PC" "$(sign_in admin admin)" 200
expect "and reaches nothing but the setup" "$(curl -sS --max-time 5 --cacert "$CA" \
  -o /dev/null -w '%{http_code}' -b "$work/cookies" https://localhost:8443/api/v1/devices)" 403
expect "the owner chooses a password" "$(finish_setup)" 200
expect "the server is set up" "$(setup_needed)" false
expect "the PC is signed in" "$(signed_in "$work/cookies")" 200
expect "admin / admin signs in no more" "$(sign_in admin admin)" 401
expect "the owner's password does" "$(sign_in owner ci-password-2026)" 200
expect "and finishing the setup again is refused" "$(finish_setup)" 409

refused "--no-start on an installed server" "MotoService is already installed here" \
  "$work/second/install.sh" --no-start

echo "--- Upgrade"
printf 'ci-token-1\n' >"$work/token-1"
printf 'ci-token-2\n' >"$work/token-2"
if ! upgrade=$("$work/second/install.sh" --feed-token-file "$work/token-1"); then
  echo "$upgrade"
  fail "the upgrade failed"
fi
echo "$upgrade"
expect "the API serves $v2" "$(served)" "$v2"
expect "the server is still set up" "$(setup_needed)" false
expect "so install.sh printed no first sign-in" \
  "$(grep -c '^First sign-in:' <<<"$upgrade" || true)" 0
expect "the feed token is the service's, readable by it alone" "$(stat -c '%U:%G %a' "$TOKEN")" \
  "motoservice:motoservice 600"
expect "$v2 is current, after $v1" "$(jq -c '[.current, .previous]' "$STATE")" "[\"$v2\",\"$v1\"]"

echo "--- A feed token left in /etc/motoservice is refused"
cp "$work/token-2" /etc/motoservice/feed-token
refused "a token in /etc/motoservice" "/etc/motoservice/feed-token is from an unpublished build" \
  "$work/second/install.sh"
rm /etc/motoservice/feed-token
expect "the token in use is unchanged" "$(cat "$TOKEN")" ci-token-1

echo "--- An older release is refused"
refused "$v1 over $v2" "this release, $v1, is older than the installed $v2" "$work/first/install.sh"

echo "--- Installing a release again repairs its version folder"
echo 'this is not JavaScript' >"/opt/motoservice/versions/$v2/server/main.mjs"
"$work/second/install.sh"
expect "the repaired $v2 serves" "$(served)" "$v2"

echo "--- New network settings are tried with the current version first"
"$work/second/install.sh" --bootstrap-port 8089
expect "the bootstrap page moved to 8089" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:8089/)" 200
expect "the API still serves $v2" "$(served)" "$v2"
"$work/second/install.sh" --bootstrap-port 8088
expect "the bootstrap page is back on 8088" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:8088/)" 200

echo "--- A port below 1024 gets the one capability it needs, while it is set"
expect "port 1000 is one only root may bind here" \
  "$(($(sysctl -n net.ipv4.ip_unprivileged_port_start) > 1000))" 1
"$work/second/install.sh" --bootstrap-port 1000
expect "the bootstrap page moved to 1000" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:1000/)" 200
expect "the drop-in grants it" "$(grep -x 'AmbientCapabilities=.*' "$LOW_PORTS")" \
  AmbientCapabilities=CAP_NET_BIND_SERVICE
expect "the server has CAP_NET_BIND_SERVICE, and can get no other" "$(server_capabilities)" \
  "0000000000000400 0000000000000400"
"$work/second/install.sh" --bootstrap-port 8088
expect "the bootstrap page is back on 8088" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:8088/)" 200
expect "the server has no capability, and can get none" "$(server_capabilities)" \
  "0000000000000000 0000000000000000"
expect "the drop-in is gone, and its folder" \
  "$(if [ -e "$LOW_PORTS" ] || [ -e "$DROP_IN" ]; then echo there; else echo gone; fi)" gone
refused "port 0" "the HTTPS port must be a number from 1 to 65535, not 0" \
  "$work/second/install.sh" --https-port 0

echo "--- A port below 1024 the server can't use is taken back, with its capability"
hold_port bind 1000
refused "port 1000 while another program holds it" \
  "did not start with the new network settings (crashed), so the previous ones are back" \
  "$work/second/install.sh" --bootstrap-port 1000
stop_holding
expect "no drop-in is left, nor its folder" \
  "$(if [ -e "$LOW_PORTS" ] || [ -e "$DROP_IN" ]; then echo there; else echo gone; fi)" gone
expect "the bootstrap page is still on 8088" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:8088/)" 200
expect "the server has no capability, and can get none" "$(server_capabilities)" \
  "0000000000000000 0000000000000000"

echo "--- A listen address kept from before that is gone, and going back to every interface"
jq '.listen = "192.168.255.254"' "$CONFIG" >"$work/config.json"
cp "$CONFIG" "$work/config.saved"
cat "$work/config.json" >"$CONFIG"
refused "a kept address that is gone" \
  "192.168.255.254, kept from the earlier install, is not an address of this machine now" \
  "$work/second/install.sh"
"$work/second/install.sh" --listen all
expect "no listen address is kept" "$(jq -r '.listen // "every interface"' "$CONFIG")" \
  "every interface"
expect "the API still serves $v2" "$(served)" "$v2"
expect "the rest of the settings are kept" "$(jq -S 'del(.listen)' "$CONFIG")" \
  "$(jq -S 'del(.listen)' "$work/config.saved")"

echo "--- A port another program listens on is refused"
hold_port listen
refused "port 9443 while another program listens on it" "port 9443 is in use" \
  "$work/second/install.sh" --https-port 9443
stop_holding

echo "--- Network settings the server can't use are taken back"
hold_port bind
refused "port 9443 while another program holds it" \
  "did not start with the new network settings (crashed), so the previous ones are back" \
  "$work/second/install.sh" --https-port 9443
stop_holding
expect "the HTTPS port is 8443 again" "$(jq -r .httpsPort "$CONFIG")" 8443
expect "the API serves $v2 on 8443" "$(served)" "$v2"
expect "no version is blamed" "$(jq -r '.failed | length' "$STATE")" 0

echo "--- A release whose launcher fails is undone"
cp -R "$work/second" "$work/bad-launcher"
jq '.version = "9.9.7"' "$work/second/bundle/bundle.json" >"$work/bad-launcher/bundle/bundle.json"
echo 'process.exit(1);' >"$work/bad-launcher/launcher/launcher.mjs"
refused "a release whose launcher fails" \
  "MotoService 9.9.7 did not start (crashed), so $v2 runs again, with its launcher and settings" \
  "$work/bad-launcher/install.sh" --feed-token-file "$work/token-2"
expect "the previous feed token is back" "$(cat "$TOKEN")" ci-token-1
expect "the previous launcher is back" "$(sha256sum </opt/motoservice/launcher/launcher.mjs)" \
  "$(sha256sum <"$work/second/launcher/launcher.mjs")"
expect "the API serves $v2" "$(served)" "$v2"
expect "the request for 9.9.7 is withdrawn" "$(jq -r .version "$PENDING")" "$v2"
expect "9.9.7 is not blamed" "$(jq -r '.failed | length' "$STATE")" 0

echo "--- What an install that died partway left is finished first"
# As an upgrade to 9.9.7 leaves things when the power goes: its transaction begun, a new feed
# token written, the launcher set aside before the new one is in, and the folder of $v2 moved
# aside by a repair.
systemctl stop motoservice
mkdir -m 0700 /opt/motoservice/.upgrade
printf '%s 9.9.7\n' "$v2" >/opt/motoservice/.upgrade/versions
cp -p /etc/motoservice/config.json /opt/motoservice/.upgrade/config.json
cp -p "$TOKEN" /opt/motoservice/.upgrade/feed-token
cp "$work/token-2" /opt/motoservice/.upgrade/feed-token.written
cp "$work/token-2" "$TOKEN"
mv -T /opt/motoservice/launcher /opt/motoservice/.upgrade/launcher
mkdir "/opt/motoservice/.retired.$v2.ci"
mv -T "/opt/motoservice/versions/$v2" "/opt/motoservice/.retired.$v2.ci/version"
refused "a release whose launcher fails, after an install died" \
  "MotoService 9.9.7 did not start (crashed), so $v2 runs again" "$work/bad-launcher/install.sh"
expect "the launcher set aside is back" "$(sha256sum </opt/motoservice/launcher/launcher.mjs)" \
  "$(sha256sum <"$work/second/launcher/launcher.mjs")"
expect "the feed token from before is back" "$(cat "$TOKEN")" ci-token-1
expect "it is still the service's alone" "$(stat -c '%U:%G %a' "$TOKEN")" \
  "motoservice:motoservice 600"
expect "the API serves $v2 from the folder moved aside" "$(served)" "$v2"
expect "nothing is left over" "$(leftovers)" 0

echo "--- A feed token written since stays when the upgrade is put back"
# The same, except that the service, running again after the power came back, replaced the token
# the install wrote, as a signed manifest can ask; finishing first then leaves the token alone.
systemctl stop motoservice
mkdir -m 0700 /opt/motoservice/.upgrade
printf '%s 9.9.7\n' "$v2" >/opt/motoservice/.upgrade/versions
cp -p /etc/motoservice/config.json /opt/motoservice/.upgrade/config.json
cp -p "$TOKEN" /opt/motoservice/.upgrade/feed-token
cp "$work/token-2" /opt/motoservice/.upgrade/feed-token.written
printf 'ci-token-3\n' >"$TOKEN"
refused "$v1 over $v2, after an install died" "this release, $v1, is older than the installed $v2" \
  "$work/first/install.sh"
expect "the token the service wrote stays" "$(cat "$TOKEN")" ci-token-3
wait_served "$v2"
expect "the API serves $v2" "$(served)" "$v2"
expect "nothing is left over" "$(leftovers)" 0
printf 'ci-token-1\n' >"$TOKEN"

echo "--- An upgrade that stops partway is undone"
cp -R "$work/second" "$work/bad-unit"
jq '.version = "9.9.6"' "$work/second/bundle/bundle.json" >"$work/bad-unit/bundle/bundle.json"
sed -i '/^ExecStart=/d' "$work/bad-unit/motoservice.service"
refused "a release whose unit systemd rejects" \
  "stopped partway; putting back what the upgrade to 9.9.6 changed" \
  "$work/bad-unit/install.sh" --feed-token-file "$work/token-2"
expect "the feed token is back too" "$(cat "$TOKEN")" ci-token-1
wait_served "$v2"
expect "the API serves $v2" "$(served)" "$v2"
expect "the previous unit is back" "$(grep -c '^ExecStart=' "$UNIT")" 1
expect "the request for 9.9.6 is withdrawn" "$(jq -r .version "$PENDING")" "$v2"
expect "nothing is left over" "$(leftovers)" 0

echo "--- A release that never gets ready is rolled back"
cp -R "$work/second" "$work/broken"
v3=9.9.9
jq --arg version "$v3" '.version = $version' "$work/second/bundle/bundle.json" \
  >"$work/broken/bundle/bundle.json"
echo 'setInterval(() => {}, 1000);' >"$work/broken/bundle/server/main.mjs"
mkdir -p "$DROP_IN"
printf '[Service]\nEnvironment=MOTOSERVICE_READY_TIMEOUT_MS=3000\n' >"$DROP_IN/ci.conf"
refused "a release that never gets ready" "$v3 never got ready, so the server went back to $v2" \
  "$work/broken/install.sh"
expect "$v3 is marked failed" "$(jq -r '.failed | join(" ")' "$STATE")" "$v3"
expect "$v2 is still current" "$(jq -r .current "$STATE")" "$v2"
wait_served "$v2"
expect "the API serves $v2 again" "$(served)" "$v2"
expect "the request for $v3 is withdrawn" "$(jq -r .version "$PENDING")" "$v2"
refused "a release that failed before" "was installed before and never got ready" \
  "$work/broken/install.sh"
rm -rf "$DROP_IN"
systemctl daemon-reload

echo "--- A release that became current and then stops stays current"
cp -R "$work/second" "$work/short-lived"
jq '.version = "9.9.5"' "$work/second/bundle/bundle.json" >"$work/short-lived/bundle/bundle.json"
cat >"$work/short-lived/bundle/server/main.mjs" <<'SCRIPT'
process.send({ type: 'motoservice:ready', version: '9.9.5' });
setTimeout(() => process.exit(1), 1000);
SCRIPT
refused "a release that stops after it became current" \
  "MotoService 9.9.5 became current and then stopped" "$work/short-lived/install.sh"
expect "9.9.5 is current" "$(jq -r .current "$STATE")" 9.9.5
expect "9.9.5 is not blamed" "$(jq -r '.failed | join(" ")' "$STATE")" "$v3"

echo "--- Going back by hand"
refused "going back without --downgrade" "run install.sh with --downgrade to go back anyway" \
  "$work/second/install.sh"
"$work/second/install.sh" --downgrade
expect "the API serves $v2" "$(served)" "$v2"
expect "the request lets $v2 put back an older database" "$(jq -c . "$PENDING")" "{\"version\":\"$v2\",\"downgrade\":true}"
expect "$v2 is current, after 9.9.5" "$(jq -c '[.current, .previous]' "$STATE")" "[\"$v2\",\"9.9.5\"]"
expect "the updater is told to leave 9.9.5 alone" "$(cat "$HELD")" 9.9.5
expect "in a file of the service" "$(stat -c '%U:%G %a' "$HELD")" "motoservice:motoservice 640"

echo "--- An upgrade stopped after its version became current keeps it"
cp -R "$work/second" "$work/silent"
jq '.version = "9.9.4"' "$work/second/bundle/bundle.json" >"$work/silent/bundle/bundle.json"
cat >"$work/silent/bundle/server/main.mjs" <<'SCRIPT'
process.send({ type: 'motoservice:ready', version: '9.9.4' });
process.on('disconnect', () => process.exit(0));
setInterval(() => {}, 1000);
SCRIPT
"$work/silent/install.sh" 2>"$work/error" &
installer=$!
for _ in $(seq 60); do
  if [ "$(jq -r .current "$STATE")" = 9.9.4 ]; then
    break
  fi
  sleep 1
done
expect "the launcher made 9.9.4 current" "$(jq -r .current "$STATE")" 9.9.4
kill -TERM "$installer"
if wait "$installer"; then
  fail "the stopped install succeeded"
fi
grep -qF "stopped partway, but 9.9.4 had already become current, so it stays" "$work/error" ||
  fail "the stopped install: $(cat "$work/error")"
echo "ok: a stopped upgrade keeps a version that became current"
expect "9.9.4 is still current" "$(jq -r .current "$STATE")" 9.9.4
expect "the service runs" "$(systemctl is-active motoservice)" active
expect "nothing is left over" "$(leftovers)" 0
"$work/second/install.sh" --downgrade
expect "the API serves $v2" "$(served)" "$v2"
expect "the updater still leaves 9.9.5 alone, the newest version left" "$(cat "$HELD")" 9.9.5

echo "--- Stop and start"
systemctl stop motoservice
expect "the launcher stopped the server before systemd had to kill anything" \
  "$(systemctl show --property Result --value motoservice)" success
expect "no process of the service is left" "$(pgrep -c -u motoservice || true)" 0
systemctl start motoservice
wait_served "$v2"
expect "after a start, $v2 serves" "$(served)" "$v2"
