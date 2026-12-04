#!/bin/bash
# What one server answers when asked for all it has — its capacity, by request kind.
#
#   capacity.sh [options]
#   --runtime <path>     the bun to serve with [the one on the PATH: the server runs on Bun]
#   --generator <path>   the runtime of the generators [the server's]
#   --generators N [4]  processes that share the load; each keeps 64 requests in flight
#   --seconds N [8]     how long each request kind is counted (after two seconds of warm-up)
#   --build DIR         the built backend [packages/backend/dist]
#   --env VAR=value     for the server; may be repeated
#   --profile           also record where the server's processor time went while loaded (the runtime's own recorder):
#                       profile-sum.mjs reads the recording before the run directory is removed
#
# This is a closed loop: the server is never given more than the generators' requests in flight,
# and is asked for the next as soon as it answered the last. What it answers a second is what one
# event loop can do. (A generator paced at a chosen rate measures something else: at a few
# thousand requests a second or fewer, most of the processor time such a run sees is the runtime
# waking its helper threads between requests — the same request costs ten times more at 100 a
# second than at 10,000 — so "processor time per request" from a paced run is not a measure of the
# server's work. Throughput is.)
#
# Prints one line per request kind: answered a second, shed or failed, the latency of the
# answered, and the server's resident memory at its most. Every wait is on a process this script
# started, by its pid; nothing is left behind on any exit. Runs under bun, the server's runtime.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
BACKEND=$REPO/packages/backend
RUNTIME=""
GENERATOR=""
PROF=""
GENERATORS=4
# Not SECONDS: that is the shell's own clock, and re-basing it makes every phase run for as long
# as it has counted — and the summary divide by twice the phase's length.
COUNT=8
BUILD=$BACKEND/dist
SERVER_ENV=()
while [ $# -gt 0 ]; do
  case "$1" in
    --runtime) RUNTIME=$2; shift 2;;
    --generator) GENERATOR=$2; shift 2;;
    --profile) PROF=1; shift;;
    --generators) GENERATORS=$2; shift 2;;
    --seconds) COUNT=$2; shift 2;;
    --build) BUILD=$(cd "$2" && pwd); shift 2;;
    --env) SERVER_ENV+=("$2"); shift 2;;
    *) echo "unknown option: $1" >&2; exit 1;;
  esac
done
DEFAULT=$(command -v bun) || { echo \"bun is needed: the server runs on it\" >&2; exit 2; }
[ -n "$RUNTIME" ] || RUNTIME=$DEFAULT
# The generators use the server's own binary unless told otherwise: another client's quirks read
# as the server's — a client of another runtime fails connections the server never sees.
[ -x "$GENERATOR" ] || GENERATOR=$RUNTIME
[ -f "$BUILD/server.js" ] || { echo "no build at $BUILD (build the backend first)" >&2; exit 2; }
[ -x "$RUNTIME" ] || { echo "no runtime at $RUNTIME" >&2; exit 2; }

RUN=$(mktemp -d "${TMPDIR:-/tmp}/typst-capacity-XXXXXX")
trap 'rm -rf "$RUN"' EXIT
export PORT=$(( 19750 + RANDOM % 39 )) MAIL_TRANSPORT=log EDITOR_SKIP_SEED=true NODE_ENV=production
export TYPST_DATA_DIR=$RUN/data AUTH_DATA_DIR=$RUN/data AUTH_DB=$RUN/data/auth.db
[ -d "$REPO/packages/frontend/dist" ] && export FRONTEND_DIST=$REPO/packages/frontend/dist
BASE=http://127.0.0.1:$PORT

# a runnable copy of the build — the compiled modules, the package manifest (it says they are ES
# modules), the static directories the backend serves, the dependencies by link, and never the
# backend's own data directory
PACKAGE=$(cd "$BUILD/.." && pwd)
mkdir -p "$RUN/build"
for part in dist package.json public api shared; do [ -e "$PACKAGE/$part" ] && cp -R "$PACKAGE/$part" "$RUN/build/"; done
ln -s "$BACKEND/node_modules" "$RUN/build/node_modules"

PID="" SAMPLER=""
cleanup() { # also removes the run directory: this trap replaces the one set at RUN's creation
  [ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null
  [ -n "$PID" ] && { kill -TERM "$PID" 2>/dev/null; sleep 1; kill -KILL "$PID" 2>/dev/null; }
  rm -rf "$RUN"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
start() { # starts the server; ends the run if it does not answer /health in time
  ( cd "$RUN/build" && exec env ${SERVER_ENV[@]+"${SERVER_ENV[@]}"} "$RUNTIME" ${PROF_FLAGS[@]+"${PROF_FLAGS[@]}"} dist/server.js ) > "$RUN/server.log" 2>&1 &
  PID=$!
  local waited=0
  while [ $waited -lt 600 ]; do
    curl -s -o /dev/null --max-time 1 "$BASE/health" && return 0
    kill -0 $PID 2>/dev/null || break
    sleep 0.05
    waited=$((waited + 1))
  done
  echo "the server did not answer /health:" >&2
  tail -8 "$RUN/server.log" >&2
  exit 5
}
stop() { kill -TERM "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; PID=""; }

start
curl -s -o /dev/null --max-time 30 -X POST -H 'Content-Type: application/json' -d '{"name":"Admin","email":"admin@example.invalid","password":"a-capacity-password"}' "$BASE/api/setup"
stop
USERS=$(( GENERATORS * 625 ))
"$GENERATOR" "$HERE/seed.mjs" --yes --users $USERS --teams 50 --projects $(( USERS * 10 )) --build "$BUILD" > /dev/null
# --profile: the loaded server alone is sampled, four times a millisecond, by the runtime's own recorder, a
# flag of its command line (so neither the first start, which only makes the first account, nor the
# helpers that run beside it are sampled)
PROF_FLAGS=()
[ -z "$PROF" ] || PROF_FLAGS=(--cpu-prof --cpu-prof-dir=$RUN/profile --cpu-prof-interval=250)
start
echo "   $("$RUNTIME" --version 2>/dev/null) serving, $GENERATORS generators keeping 64 requests in flight each; production settings"

for op in health dashboard project rename; do
  ( while kill -0 $PID 2>/dev/null; do "$GENERATOR" "$HERE/health-line.mjs" "$BASE" 2>/dev/null; sleep 1; done ) > "$RUN/health.log" 2>&1 &
  SAMPLER=$!
  GENS=""
  for phase in warm count; do
    for i in $(seq 0 $((GENERATORS - 1))); do
      if [ "$op" = health ]; then users=0-0; else users="$(( i * 625 + 1 ))-$(( i * 625 + 625 ))"; fi
      SAT_USERS=$users "$GENERATOR" "$HERE/saturate.mjs" "$BASE" 64 "$([ $phase = warm ] && echo 2 || echo "$COUNT")" "$op" > "$RUN/gen$i.json" 2> "$RUN/gen$i.err" &
      GENS="$GENS $!"
    done
    if [ "$phase" = warm ]; then for g in $GENS; do wait "$g"; done; fi
  done
  C0=$(ps -o cputime= -p "$PID" 2>/dev/null | tr -d ' ')
  for g in $GENS; do wait "$g"; done
  C1=$(ps -o cputime= -p "$PID" 2>/dev/null | tr -d ' ')
  kill "$SAMPLER" 2>/dev/null
  SAMPLER=""
  "$GENERATOR" "$HERE/capacity-sum.mjs" "$RUN" "$op" "$COUNT" "$C0" "$C1"
  rm -f "$RUN"/gen*.json "$RUN"/gen*.err "$RUN/health.log"
done
stop
# where the processor time went (only a run with --profile has a recording)
[ -z "$PROF" ] || { [ -d "$RUN/profile" ] && "$GENERATOR" "$HERE/profile-sum.mjs" "$RUN" || echo "no recording: the runtime wrote none (it needs bun --cpu-prof)" >&2; }
