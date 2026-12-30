#!/bin/sh
# Runs "$@" (Chrome) on a private virtual screen, so it never shows. fds 3 and 4
# are Chrome's control pipe and pass straight through.
dir="$(mktemp -d)" || exit 1
mkfifo "$dir/n" || exit 1
Xvfb -displayfd 5 -screen 0 1280x800x24 -nolisten tcp 5>"$dir/n" 3<&- 4>&- >/dev/null 2>&1 &
x=$!
read -r n <"$dir/n"
rm -rf "$dir"
[ -n "$n" ] || exit 1
DISPLAY=":$n" WAYLAND_DISPLAY= "$@" --ozone-platform=x11
kill "$x"
