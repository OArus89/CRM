#!/bin/bash
# CI only: installs two releases on this machine's systemd and checks the image install, the first
# start, an upgrade, the rollback of a release that never gets ready, and a clean stop
# (architecture §6). It changes the machine, so run it as root on a disposable one:
#   test-install.sh FIRST.tar.gz SECOND.tar.gz
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 FIRST.tar.gz SECOND.tar.gz" >&2
  exit 2
fi
readonly STATE=/var/lib/motoservice/state.json
readonly CONFIG=/etc/motoservice/config.json
readonly CA=/var/lib/motoservice/tls/ca/ca.crt
readonly DROP_IN=/etc/systemd/system/motoservice.service.d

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

unpack "$1" first
unpack "$2" second
v1=$(jq -r .version "$work/first/bundle/bundle.json")
v2=$(jq -r .version "$work/second/bundle/bundle.json")

echo "--- The production image: installed and enabled, not started"
"$work/first/install.sh" --no-start --channel canary
expect "the service is enabled" "$(systemctl is-enabled motoservice)" enabled
expect "the service is not running" "$(systemctl is-active motoservice || true)" inactive
expect "nothing unique to a server exists yet" "$(ls -A /var/lib/motoservice)" state.json
expect "state.json names $v1" "$(jq -r .current "$STATE")" "$v1"

echo "--- A listen address of another machine is refused"
if "$work/first/install.sh" --listen 203.0.113.7 2>"$work/error"; then
  fail "install.sh accepted 203.0.113.7"
fi
grep -q "is not an address of this machine" "$work/error" || fail "$(cat "$work/error")"
echo "ok: install.sh refuses 203.0.113.7"

echo "--- First start"
"$work/first/install.sh"
expect "the API serves $v1 under the workshop CA" "$(served)" "$v1"
expect "the bootstrap page answers" \
  "$(curl -fsS -o /dev/null -w '%{http_code}' http://localhost:8088/)" 200
expect "the channel given before is kept" "$(jq -r .channel "$CONFIG")" canary
expect "the service runs as motoservice" \
  "$(ps -o user:32= -p "$(systemctl show --property MainPID --value motoservice)")" motoservice
systemd-analyze security motoservice --no-pager | tail -n 1

echo "--- Upgrade"
"$work/second/install.sh"
expect "the API serves $v2" "$(served)" "$v2"
expect "$v2 is current, after $v1" "$(jq -c '[.current, .previous]' "$STATE")" "[\"$v2\",\"$v1\"]"

echo "--- A release that never gets ready is rolled back"
cp -R "$work/second" "$work/broken"
v3=9.9.9
jq --arg version "$v3" '.version = $version' "$work/second/bundle/bundle.json" \
  >"$work/broken/bundle/bundle.json"
echo 'setInterval(() => {}, 1000);' >"$work/broken/bundle/server/main.mjs"
mkdir -p "$DROP_IN"
printf '[Service]\nEnvironment=MOTOSERVICE_READY_TIMEOUT_MS=3000\n' >"$DROP_IN/ci.conf"
if "$work/broken/install.sh" 2>"$work/error"; then
  fail "install.sh reported success for a release that never gets ready"
fi
grep -q "$v3 never got ready, so the server went back to $v2" "$work/error" ||
  fail "$(cat "$work/error")"
echo "ok: install.sh reports the rollback"
expect "$v3 is marked failed" "$(jq -r '.failed | join(" ")' "$STATE")" "$v3"
expect "$v2 is still current" "$(jq -r .current "$STATE")" "$v2"
wait_served "$v2"
expect "the API serves $v2 again" "$(served)" "$v2"
if "$work/broken/install.sh" 2>"$work/error"; then
  fail "install.sh installed a release that failed before"
fi
grep -q "was installed before and never got ready" "$work/error" || fail "$(cat "$work/error")"
echo "ok: install.sh refuses a release that failed before"
rm -rf "$DROP_IN"
systemctl daemon-reload

echo "--- Stop and start"
systemctl stop motoservice
expect "the launcher stopped the server before systemd had to kill anything" \
  "$(systemctl show --property Result --value motoservice)" success
expect "no process of the service is left" "$(pgrep -c -u motoservice || true)" 0
systemctl start motoservice
wait_served "$v2"
expect "after a start, $v2 serves" "$(served)" "$v2"
