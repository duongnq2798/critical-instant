#!/bin/sh
# obsidian-capture.sh — run on the QNX 8.0 target (as root).
#
# Captures a kernel trace with tracelogger while running an optional workload,
# then converts it to text with traceprinter for OBSIDIAN to import.
#
#   obsidian-capture.sh <name> <seconds> [command ...]
#   obsidian-capture.sh baseline 3 /tmp/obsidian-demo -d 3
#
# Output: /tmp/<name>.kev and /tmp/<name>.txt
#
# tracelogger options used (QNX SDP 8.0 docs):
#   -s <seconds>  log for a duration
#   -w            wide events (more parameters per event)
#   -f <file>     output file (default /dev/shmem/tracebuffer.kev)
set -eu

NAME=${1:?usage: obsidian-capture.sh <name> <seconds> [command ...]}
SECS=${2:?seconds required}
shift 2

KEV=/tmp/${NAME}.kev
TXT=/tmp/${NAME}.txt

echo "[obsidian] starting tracelogger for ${SECS}s -> ${KEV}"
tracelogger -s "${SECS}" -w -f "${KEV}" &
TL=$!
sleep 1

if [ "$#" -gt 0 ]; then
  echo "[obsidian] running workload: $*"
  "$@" || echo "[obsidian] workload exited with $?"
fi

wait "${TL}" || true
echo "[obsidian] converting with traceprinter -> ${TXT}"
traceprinter -f "${KEV}" -o "${TXT}"
ls -l "${KEV}" "${TXT}"
echo "[obsidian] copy ${TXT} to the host and run: obsidian analyze ${NAME}.txt"
