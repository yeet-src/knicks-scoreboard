#!/usr/bin/env bash
# knicks-scoreboard demo — tip-off. Puts points on the board for both teams so
# the scoreboard has a game to call: CPU busy loops run up the KNICKS (user)
# score, and a sync/IO loop feeds the OPPONENT (system + iowait). Then it runs
# the scoreboard in the foreground. Everything is killed when you Ctrl-C out.
#
#   cd examples/knicks-scoreboard && ./demo.sh
#
# Override the home burn with LOAD=N (default: one worker per core). LOAD=0
# tips off against an idle box. Pass extra flags through, e.g.
#   ./demo.sh --sort reb
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
CORES="$(nproc 2>/dev/null || echo 4)"
LOAD="${LOAD:-$CORES}"

bold=$'\e[1m'; dim=$'\e[2m'; orn=$'\e[38;5;208m'; blu=$'\e[34m'; rst=$'\e[0m'

pids=()
burn() { while :; do :; done; }
churn() { while :; do sync; dd if=/dev/zero of=/dev/null bs=1M count=256 2>/dev/null; done; }

for ((i = 0; i < LOAD; i++)); do
  burn &
  pids+=("$!")
done
churn &
pids+=("$!")

cleanup() { [ "${#pids[@]}" -gt 0 ] && kill "${pids[@]}" 2>/dev/null; }
trap cleanup EXIT INT TERM

cat <<EOF

${bold}knicks-scoreboard${rst} — your system, called like a game at the Garden.

Tip-off: ${bold}${LOAD}${rst} of ${bold}${CORES}${rst} cores burning to put points on the
${orn}KNICKS${rst} (user) side, plus a sync/IO loop scoring for the ${blu}OPPONENT${rst}
(system + iowait). Watch the STARTING FIVE rack up PTS. ${dim}Ctrl-C ends the game.${rst}

EOF

cd "$HERE"
exec yeet run main.js "$@"
