#!/bin/bash
# Installs one desktop build on this Mac. The server that made this copy filled in the values.
#
#   install.sh <base URL>                          download it from there and install it
#   install.sh --prepare <folder>                  check and unpack the build already in <folder>
#   install.sh --replace <folder> <app> <pid> <problem file>
#                                                  once <pid> has quit, put it in place of <app>
set -euo pipefail

VERSION='@VERSION@'
ZIP='@ZIP@'
SHA512='@SHA512@'
# The newest database change the build is known to read.
MIGRATION='@MIGRATION@'
BUNDLE_ID=com.t3tools.t3code

fail() {
  echo "$1" >&2
  exit 1
}

unpacked() {
  find "$1/app" -maxdepth 1 -name '*.app' -print -quit
}

prepare() {
  local stage="$1" database="${T3CODE_HOME:-$HOME/.t3}/userdata/statev2.sqlite" head
  if [[ "$ZIP" == *-arm64.zip && "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ]]; then
    fail "This build is for Macs with Apple silicon, and this one has an Intel processor."
  fi
  if [ "$(openssl dgst -sha512 -binary "$stage/$ZIP" | openssl base64 -A)" != "$SHA512" ]; then
    fail "The download is incomplete or was changed. Try again."
  fi
  if [ -f "$database" ]; then
    head="$(sqlite3 -readonly "$database" 'SELECT max(migration_id) FROM effect_sql_migrations' 2>/dev/null || true)"
    if [ "${head:-0}" -gt "$MIGRATION" ]; then
      fail "T3 Code on this Mac is newer than $VERSION, which could not read its threads. Build a newer version first."
    fi
  fi
  rm -rf "$stage/app"
  ditto -x -k "$stage/$ZIP" "$stage/app" || fail "Could not unpack the build."
  codesign --verify --deep --strict "$(unpacked "$stage")" 2>/dev/null ||
    fail "The build's signature is not valid."
}

# Puts the unpacked app in folder $2 and prints where. The app there under the same name goes, and so
# does $3, which can have another name. Both come back if the new one cannot be written.
swap() {
  local stage="$1" app target old
  app="$(unpacked "$stage")"
  target="$2/$(basename "$app")"
  rm -rf "$stage/previous"
  mkdir "$stage/previous"
  for old in "$target" "${3:-$target}"; do
    [ -e "$old" ] || continue
    mv "$old" "$stage/previous/" 2>/dev/null || {
      restore "$stage" "$2"
      fail "macOS did not allow $old to be replaced. Turn it on in System Settings > Privacy & Security > App Management, then try again."
    }
  done
  mv "$app" "$target" 2>/dev/null || {
    restore "$stage" "$2"
    fail "Could not write to $2."
  }
  echo "$target"
}

restore() {
  local kept
  for kept in "$1/previous"/*.app; do
    if [ -e "$kept" ]; then mv "$kept" "$2/"; fi
  done
}

# `open` hands its own environment to the app, and a T3 Code server's would start it as plain Node.
launch() {
  env -i HOME="$HOME" ${T3CODE_HOME:+T3CODE_HOME="$T3CODE_HOME"} /usr/bin/open "$1"
}

# Waits up to a minute for the command in $@ to fail.
until_gone() {
  local i
  for ((i = 0; i < 120; i++)); do
    "$@" || return 0
    sleep 0.5
  done
  return 1
}

replace() {
  local stage="$1" app="$2" pid="$3" problem="$4" target="$2" reason
  alive() { kill -0 "$pid" 2>/dev/null; }
  # Lets the answer to whoever asked for this leave before the connection drops.
  sleep 1
  kill -TERM "$pid" 2>/dev/null || true
  if ! until_gone alive; then
    echo "T3 Code did not quit, so it was not replaced. Quit it, open it again, and try once more." >"$problem"
    exit 1
  fi
  if reason="$(swap "$stage" "$(dirname "$app")" "$app" 2>&1)"; then
    target="$reason"
  else
    echo "$reason" >"$problem"
  fi
  rm -rf "$stage"
  launch "$target"
}

running() {
  [ "$(osascript -e "application id \"$BUNDLE_ID\" is running" 2>/dev/null)" = true ]
}

install() {
  local target other
  [ "$(uname -s)" = Darwin ] || fail "This build is for Macs."
  STAGE="$(mktemp -d)"
  trap 'rm -rf "$STAGE"' EXIT
  echo "Downloading T3 Code $VERSION"
  curl -f --progress-bar "$1/$ZIP" -o "$STAGE/$ZIP" || fail "The download failed. Try again."
  prepare "$STAGE"
  if running; then
    echo "Quitting T3 Code"
    osascript -e "quit app id \"$BUNDLE_ID\"" >/dev/null 2>&1 || true
    until_gone running || fail "T3 Code is still open. Quit it, then run the command again."
  fi
  target="$(swap "$STAGE" /Applications)"
  for other in /Applications/*.app; do
    if [ "$other" != "$target" ] &&
      [ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$other/Contents/Info.plist" 2>/dev/null)" = "$BUNDLE_ID" ]; then
      echo "$other is still installed too. Move it to the Bin, so you do not open it by mistake."
    fi
  done
  launch "$target"
  echo "Installed $target. Now link this Mac to your others in Settings > Environments."
}

case "${1:-}" in
  --prepare) prepare "$2" ;;
  --replace) replace "$2" "$3" "$4" "$5" ;;
  http*) install "$1" ;;
  *) fail "Copy the whole command from T3 Code and run it again." ;;
esac
