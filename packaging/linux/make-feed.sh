#!/bin/bash
# CI only (canary.yml): fills FEED, the folder test-update.sh serves as a local feed, with NEW's
# tarball and a copy of it that never gets ready, as <NEW version>.broken, and with a canary
# manifest for each, canary-new.json and canary-broken.json, signed with the key in MANIFEST_KEY.
# It runs without root, so that the key never reaches the script that changes the machine:
#   MANIFEST_KEY=… make-feed.sh NEW.tar.gz FEED
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 NEW.tar.gz FEED" >&2
  exit 2
fi
readonly ASSETS=http://127.0.0.1:9080/repos/test/releases/assets
root=$(cd "$(dirname "$0")/../.." && pwd)
new=$1
feed=$2
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# sign VERSION TARBALL: its manifest, for the tarball as the feed serves it.
sign() {
  node "$root/apps/server/src/updates/sign-manifest.ts" --channel canary --version "$1" \
    --platform "$platform" --file "$2" --url "$ASSETS/$(basename "$2")"
}

mkdir -p "$feed"
release=$(tar -xzOf "$new" --wildcards '*/bundle/bundle.json')
version=$(jq -r .version <<<"$release")
platform=$(jq -r .platform <<<"$release")
broken=$version.broken
cp "$new" "$feed/"
sign "$version" "$new" >"$feed/canary-new.json"

tar -xzf "$new" -C "$work"
mv "$work/motoservice-$version-$platform" "$work/motoservice-$broken-$platform"
bundle=$work/motoservice-$broken-$platform/bundle
jq --arg version "$broken" '.version = $version' "$bundle/bundle.json" >"$work/bundle.json"
mv "$work/bundle.json" "$bundle/bundle.json"
echo "throw new Error('This release is broken on purpose, to test the rollback');" >"$bundle/server/main.mjs"
tar -czf "$feed/motoservice-$broken-$platform.tar.gz" -C "$work" "motoservice-$broken-$platform"
sign "$broken" "$feed/motoservice-$broken-$platform.tar.gz" >"$feed/canary-broken.json"
echo "Feed in $feed: $version, and $broken, which never gets ready"
