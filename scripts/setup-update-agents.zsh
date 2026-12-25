#!/bin/zsh
set -eu

[[ "$OSTYPE" == darwin* ]] || { echo "Update agents require macOS." >&2; exit 1; }
[[ -r "$2" ]] || { echo "Missing peer SSH key. Check PEER_KEY." >&2; exit 1; }

node=$(node -p 'process.execPath')
(
  cd scripts
  "$node" --input-type=module -e 'import "effect/Effect"; import "@effect/platform-node/NodeHttpServer"'
)
domain="gui/$(id -u)"
agents="$HOME/Library/LaunchAgents"
mkdir -p "$agents" "$HOME/Library/Logs" release-mock
stage=$(mktemp -d "$agents/.t3-update.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT

for job in server pull; do
  label="local.t3code.update-$job"
  file="$stage/$label.plist"
  log="$HOME/Library/Logs/t3-update-$job.log"
  plutil -create xml1 "$file"
  plutil -insert Label -string "$label" "$file"
  plutil -insert WorkingDirectory -string "$PWD" "$file"
  plutil -insert RunAtLoad -bool YES "$file"
  plutil -insert StandardOutPath -string "$log" "$file"
  plutil -insert StandardErrorPath -string "$log" "$file"
  plutil -insert EnvironmentVariables -dictionary "$file"
  plutil -insert ProgramArguments -array "$file"
  if [[ "$job" == server ]]; then
    plutil -insert ProgramArguments.0 -string "$node" "$file"
    plutil -insert ProgramArguments.1 -string "$PWD/scripts/mock-update-server.ts" "$file"
    plutil -insert EnvironmentVariables.T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT -string "$1" "$file"
    plutil -insert KeepAlive -bool YES "$file"
    plutil -insert ThrottleInterval -integer 30 "$file"
  else
    # macOS blocks launchd from running make directly in ~/Documents; via node
    # it uses the same folder access as the server job.
    plutil -insert ProgramArguments.0 -string "$node" "$file"
    plutil -insert ProgramArguments.1 -string -e "$file"
    plutil -insert ProgramArguments.2 -string 'process.exit(require("node:child_process").spawnSync("/usr/bin/make", ["update-pull"], { stdio: "inherit" }).status ?? 1)' "$file"
    plutil -insert EnvironmentVariables.PATH -string "${node:h}:/usr/bin:/bin:/usr/sbin:/sbin" "$file"
    plutil -insert StartInterval -integer 900 "$file"
  fi
  plutil -lint "$file"
done

for file in "$stage"/*.plist; do
  target="$agents/${file:t}"
  service="$domain/${file:t:r}"
  if launchctl print "$service" >/dev/null 2>&1; then
    if cmp -s "$file" "$target"; then
      echo "Already loaded $service"
      continue
    fi
    launchctl bootout "$service"
  fi
  mv "$file" "$target"
  # bootout returns before launchd has necessarily released the old label.
  for attempt in 1 2 3 4 5; do
    if launchctl bootstrap "$domain" "$target"; then break; fi
    (( attempt < 5 )) || exit 1
    sleep 1
  done
  echo "Loaded $service"
done
