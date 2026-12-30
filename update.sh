#!/usr/bin/env bash
# Looks for a newer BloodTune on GitHub, or installs it.
#   update.sh date    prints when the update in use came out, in local time
#   update.sh check   prints "available" and when that came out, "current" or nothing
#   update.sh apply   prints "updated" or why not
cd "$(dirname "$0")" || exit 1
log="$HOME/.cache/bloodtune/update.log"
mkdir -p "$HOME/.cache/bloodtune"

when() { LC_ALL=C git log -1 --date=format-local:'%b %-d, %-I:%M %p' --format=%cd "$1" 2>/dev/null; }

case "$1" in
  date)
    when HEAD
    ;;
  check)
    git fetch -q origin >/dev/null 2>&1 || exit 0
    behind="$(git rev-list --count 'HEAD..@{u}' 2>/dev/null)"
    if [ "${behind:-0}" -gt 0 ]; then echo "available $(when '@{u}')"; else echo current; fi
    ;;
  apply)
    # Fast-forward only: changes made on this computer are never thrown away.
    git pull --ff-only >"$log" 2>&1 || { echo "Couldn't download it. See ~/.cache/bloodtune/update.log"; exit 0; }
    export PATH="$HOME/.blood/bin:$PATH"
    cc="$(command -v clang-19 || command -v clang)"
    if BLOOD_CC="$cc" blood build -o bloodtune.new >>"$log" 2>&1 && mv -f bloodtune.new bloodtune; then
      echo updated
    else
      echo "The update didn't build. Run setup.sh in the app's folder."
    fi
    ;;
esac
