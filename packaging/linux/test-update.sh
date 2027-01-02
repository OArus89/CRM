#!/bin/bash
# CI only (canary.yml): the update path on this machine's systemd (release-process §5). Installs
# OLD, following the canary channel of a local feed that serves NEW, and checks that the server
# updates itself to NEW. Then the feed serves a release that never gets ready: the server takes it,
# the launcher goes back to NEW and marks it failed, and the updater leaves it alone. FEED is what
# make-feed.sh made. It changes the machine, so run it as root on a disposable one:
#   test-update.sh OLD.tar.gz FEED
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 OLD.tar.gz FEED" >&2
  exit 2
fi
readonly STATE=/var/lib/motoservice/state.json
readonly CONFIG=/etc/motoservice/config.json
readonly CA=/var/lib/motoservice/tls/ca/ca.crt
readonly DATABASE=/var/lib/motoservice/motoservice.db
readonly VERSIONS=/opt/motoservice/versions
readonly PORT=9080
readonly TOKEN=ci-feed-token
here=$(cd "$(dirname "$0")" && pwd)
feed_dir=$(realpath "$2")

work=$(mktemp -d)
feed=
cleanup() {
  if [ -n "$feed" ]; then
    kill "$feed" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

fail() {
  echo "FAILED: $*" >&2
  exit 1
}

# expect DESCRIPTION ACTUAL EXPECTED
expect() {
  [ "$2" = "$3" ] || fail "$1: expected '$3', got '$2'"
  echo "ok: $1"
}

# eventually SECONDS DESCRIPTION COMMAND...: waits until the command succeeds.
eventually() {
  local deadline=$((SECONDS + $1)) what=$2
  shift 2
  until "$@"; do
    [ "$SECONDS" -lt "$deadline" ] || fail "$what: not within $1 s"
    sleep 2
  done
  echo "ok: $what"
}

served() {
  curl -fsS --max-time 5 --cacert "$CA" https://localhost:8443/api/v1/meta | jq -r .serverVersion
}

serves() {
  [ "$(served 2>/dev/null || true)" = "$1" ]
}

# grep reads the whole journal: with -q it would stop at the first match, and journalctl, killed
# by SIGPIPE, would fail the pipeline.
logged() {
  journalctl -u motoservice --no-pager -o cat | grep -F -- "$1" >/dev/null
}

has_failed() {
  jq -e --arg version "$1" '.failed | index($version) != null' "$STATE" >/dev/null
}

is_gone() {
  [ ! -e "$1" ]
}

version_of() {
  jq -r .signed "$1" | jq -r .version
}

tar -xzf "$1" -C "$work"
releases=("$work"/motoservice-*/)
[ -d "${releases[0]}" ] || fail "$1 holds no motoservice-* folder"
release=${releases[0]%/}
old=$(jq -r .version "$release/bundle/bundle.json")
platform=$(jq -r .platform "$release/bundle/bundle.json")
new=$(version_of "$feed_dir/canary-new.json")
broken=$(version_of "$feed_dir/canary-broken.json")

echo "--- $old follows the canary channel of a local feed"
# The runtime of the release: sudo leaves no other on the PATH.
"$release/bundle/node/bin/node" "$here/../mock-feed.ts" \
  --port "$PORT" --dir "$feed_dir" --token "$TOKEN" >"$feed_dir/requests.log" 2>&1 &
feed=$!
printf '%s\n' "$TOKEN" >"$work/token"
"$release/install.sh" --channel canary --feed-token-file "$work/token"
expect "the API serves $old" "$(served)" "$old"
jq --arg feed "http://127.0.0.1:$PORT/repos/test" '. + { feedUrl: $feed, updateCheckMinutes: 1 }' \
  "$CONFIG" >"$work/config.json"
install -m 0640 -o root -g motoservice "$work/config.json" "$CONFIG"
cp "$feed_dir/canary-new.json" "$feed_dir/canary.json"
systemctl restart motoservice

echo "--- It updates itself to $new"
eventually 300 "the API serves $new" serves "$new"
expect "$new is current, after $old" "$(jq -c '[.current, .previous]' "$STATE")" \
  "[\"$new\",\"$old\"]"
grep -qF "GET /files/motoservice-$new-$platform.tar.gz 200" "$feed_dir/requests.log" ||
  fail "the tarball was not downloaded from the feed's file host"
echo "ok: the tarball came from the feed's file host"
# Its own binary of better-sqlite3 loaded, or it would not have started.
expect "$new has its database" "$(stat -c '%U:%G' "$DATABASE")" motoservice:motoservice

echo "--- A release that never gets ready is rolled back and left alone"
cp "$feed_dir/canary-broken.json" "$feed_dir/canary.json"
eventually 300 "the launcher marked $broken failed" has_failed "$broken"
eventually 120 "the API serves $new again" serves "$new"
expect "$new is still current" "$(jq -r .current "$STATE")" "$new"
eventually 120 "the updater leaves $broken alone" \
  logged "Not updating to $broken: it failed to start here before"
# The request for it is spent, so the first check after the launcher went back removes the folder,
# even while pending.json still names it, and then withdraws the request.
eventually 90 "the folder of $broken is removed" is_gone "$VERSIONS/$broken"
eventually 30 "the request for $broken is withdrawn" \
  logged "Withdrew the update to $broken: it failed to start here"
expect "$new and $old are kept" "$(find "$VERSIONS" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort | tr '\n' ' ')" \
  "$(printf '%s\n' "$new" "$old" | sort | tr '\n' ' ')"

echo "--- Stop"
systemctl stop motoservice
expect "the launcher stopped the server cleanly" \
  "$(systemctl show --property Result --value motoservice)" success
