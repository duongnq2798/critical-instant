#!/bin/sh
# instant-capture.sh — run on the QNX 8.0 target (as root).
#
# Captures a kernel trace with tracelogger while running an optional workload,
# then converts it to text with traceprinter for Critical Instant to import.
#
#   instant-capture.sh <name> <seconds> [command ...]
#   instant-capture.sh baseline 3 /tmp/instant-demo -d 3
#
# Output: $INSTANT_OUT/<name>.kev and .txt (default /tmp)
#
# tracelogger options used (QNX SDP 8.0 docs):
#   -s <seconds>  log for a duration
#   -w            wide events (more parameters per event)
#   -f <file>     output file (default /dev/shmem/tracebuffer.kev)
set -eu

NAME=${1:?usage: instant-capture.sh <name> <seconds> [command ...]}
SECS=${2:?seconds required}
shift 2

# Output directory; use INSTANT_OUT=/dev/shmem when the data partition is small.
OUT=${INSTANT_OUT:-/tmp}
KEV=${OUT}/${NAME}.kev
TXT=${OUT}/${NAME}.txt

echo "[instant] starting tracelogger for ${SECS}s -> ${KEV}"
tracelogger -s "${SECS}" -w -f "${KEV}" &
TL=$!
sleep 1

if [ "$#" -gt 0 ]; then
  echo "[instant] running workload: $*"
  "$@" || echo "[instant] workload exited with $?"
fi

wait "${TL}" || true
echo "[instant] converting with traceprinter -> ${TXT}"
traceprinter -f "${KEV}" -o "${TXT}"
ls -l "${KEV}" "${TXT}"
echo "[instant] copy ${TXT} to the host and run: instant analyze ${NAME}.txt"
