#!/bin/bash
# Load-tests the backend over its WebSocket sessions and HTTP.
#
#   run.sh local            [options]   serves a build into a scratch world on this machine and loads it
#   run.sh against <url>    [options]   loads a server that seed.mjs has prepared (the sessions tok-<u>)
#
# options (defaults in brackets)
#   --users N [10000]  --teams N [500]  --projects N [250000]   the world seed.mjs makes (local mode)
#   --sockets N [10000]      sessions to open — an "online" user is a subscribed session
#   --typers N [1000]        of them, typing at --rate keystrokes a second [10]
#   --seconds N [30]         how long they type
#   --generators N [10]      processes that share the sessions (each is one core's worth at most)
#   --http "rate seconds"    also send dashboard requests at a chosen rate, as a cooperative client
#   --same-project pid/fid   every session in one document (relay fan-out)
#   --flood N                N sessions send as fast as they can (one abusive client)
#   --closed                 every typist sends its next keystroke once the last is acknowledged: the
#                            server's capacity, as it is never given more than it can answer
#   --rounds N               connect, run, close, and again (a reconnect storm)
#   --connect-rate N [2500]  sessions a second while they come up (800 on a Mac: its accept queue is 128)
#   --build DIR              the built backend [packages/backend/dist]
#   --env VAR=value          for the server (local mode); may be repeated. NODE_ENV is production unless
#                            --env NODE_ENV=... says otherwise: in development the server writes a line per
#                            request and per keystroke, and the run measures the logging
#   --profile                (local mode) also record where the server's processor time went while it
#                            was loaded: profile-sum.mjs reads the recording
#
# Runs under node (what a server or the container has) or bun. Nothing here needs the other.
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
BACKEND=$REPO/packages/backend
RUNTIME=$(command -v bun) || { echo \"bun is needed: the server runs on it\" >&2; exit 2; }

MODE=${1:-}; [ -n "$MODE" ] && shift
BASE=""
if [ "$MODE" = against ]; then
  BASE=${1:-}
  [ -n "$BASE" ] && shift
  BASE=${BASE%/}
fi
if [ "$MODE" != local ] && [ "$MODE" != against ]; then sed -n '2,/^[^#]/p' "$0" | sed '$d' | sed -e 's/^# \{0,1\}//' -e 's/^#$//'; exit 1; fi

USERS=10000 TEAMS=500 PROJECTS=250000 SOCKETS=10000 TYPERS=1000 SECONDS=30 RATE=10 PROCS=10
HTTP="" SAME="" FLOOD=0 ROUNDS=1 CONNECT_RATE=2500 BUILD=$BACKEND/dist CLOSED="" PROF=""
SERVER_ENV=()
while [ $# -gt 0 ]; do
  case "$1" in
    --users) USERS=$2; shift 2;;
    --teams) TEAMS=$2; shift 2;;
    --projects) PROJECTS=$2; shift 2;;
    --sockets) SOCKETS=$2; shift 2;;
    --typers) TYPERS=$2; shift 2;;
    --seconds) SECONDS=$2; shift 2;;
    --rate) RATE=$2; shift 2;;
    --generators) PROCS=$2; shift 2;;
    --http) HTTP=$2; shift 2;;
    --same-project) SAME=$2; shift 2;;
    --flood) FLOOD=$2; shift 2;;
    --closed) CLOSED=1; shift;;
    --profile) PROF=1; shift;;
    --rounds) ROUNDS=$2; shift 2;;
    --connect-rate) CONNECT_RATE=$2; shift 2;;
    --build) BUILD=$(cd "$2" && pwd); shift 2;;
    --env) SERVER_ENV+=("$2"); shift 2;;
    *) echo "unknown option: $1" >&2; exit 1;;
  esac
done
# The server runs as a server does. In development it logs every request and every keystroke,
# each a synchronous write: under load that is tens of thousands of writes a second, and what the
# run measures is the logging. --env NODE_ENV=development puts that back.
case " ${SERVER_ENV[*]-} " in
  *" NODE_ENV="*) ;;
  *) SERVER_ENV=(NODE_ENV=production ${SERVER_ENV[@]+"${SERVER_ENV[@]}"}) ;;
esac
[ -n "$PROF" ] && [ "$MODE" != local ] && { echo "--profile needs local mode: it samples the server run.sh starts" >&2; exit 1; }
PER=$(( SOCKETS / PROCS ))
[ "$PER" -gt 0 ] || { echo "more generators than sessions" >&2; exit 1; }
if [ "$(uname -s)" = Darwin ] && [ "$CONNECT_RATE" = 2500 ]; then CONNECT_RATE=800; fi
# the generators pace their connections so that all of them together connect at CONNECT_RATE a second
EVERY=$(( (CONNECT_RATE + PROCS * 10 - 1) / (PROCS * 10) ))
export RT_PROCS=$PROCS RT_CONNECT_EVERY=$EVERY RT_CONNECT_GAP=100 RT_ROUNDS=$ROUNDS
[ -n "$SAME" ] && export RT_PROJECT=$SAME RT_NO_READBACK=1
[ "$FLOOD" -gt 0 ] && export RT_FLOOD=$FLOOD
[ -n "$CLOSED" ] && export RT_CLOSED=1

# the run lives in the temp directory: a world of 250,000 projects is half a gigabyte while it runs
RUN=$(mktemp -d "${TMPDIR:-/tmp}/typst-loadtest-$(date +%Y%m%d-%H%M%S)-XXXXXX")

PID="" SAMPLER="" HTTP_PID=""
# the server's processor time so far, in seconds. ps reports it as [[dd:]hh:]mm:ss, and macOS
# adds hundredths to the last field.
cpu_seconds() {
  ps -o cputime= -p "${PID:-1}" 2>/dev/null | awk '{
    n = split($0, f, ":"); frac = 0
    if (f[n] ~ /\./) { split(f[n], x, "."); f[n] = x[1]; frac = "0." x[2] }
    s = f[n--] + frac
    if (n >= 1) s += f[n--] * 60
    if (n >= 1) s += f[n--] * 3600
    if (n >= 1) s += f[n--] * 86400
    printf "%.2f", s
  }'
}
stop() { [ -n "$PID" ] && kill -TERM "$PID" 2>/dev/null; wait "$PID" 2>/dev/null; PID=""; }
# the marks are in milliseconds: a hold on the loop is filed by when it began and ended, and a
# server's block of a start ends within the second the generators begin
now_ms() { "$RUNTIME" -e 'console.log(Date.now())'; }
cleanup() { stop; [ -n "$SAMPLER" ] && kill "$SAMPLER" 2>/dev/null; SAMPLER=""; }
trap cleanup EXIT
# start: (re)starts the server from the copy of the build, with any --env given
start() {
  ( cd "$RUN/build" && exec env "$@" "$RUNTIME" ${PROF_FLAGS[@]+"${PROF_FLAGS[@]}"} dist/server.js ) > "$RUN/server.log" 2>&1 &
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

if [ "$MODE" = local ]; then
  PORT=$(( 19700 + RANDOM % 90 ))
  export PORT MAIL_TRANSPORT=log EDITOR_SKIP_SEED=true TYPST_DATA_DIR=$RUN AUTH_DATA_DIR=$RUN AUTH_DB=$RUN/auth.db
  export FRONTEND_DIST=${FRONTEND_DIST:-$REPO/packages/frontend/dist}
  BASE=http://127.0.0.1:$PORT
  # a runnable copy of the build — the compiled modules, the package manifest (it says they are ES
  # modules), the static directories the backend serves, the dependencies by link, and never the
  # backend's own data directory — with the event-loop monitor in front of it
  PACKAGE=$(cd "$BUILD/.." && pwd)
  rm -rf "$RUN/build"; mkdir -p "$RUN/build"
  for part in dist package.json public api shared; do [ -e "$PACKAGE/$part" ] && cp -R "$PACKAGE/$part" "$RUN/build/"; done
  ln -s "$BACKEND/node_modules" "$RUN/build/node_modules"
  { printf "import '%s';\n" "$HERE/lag-monitor.mjs"; cat "$BUILD/server.js"; } > "$RUN/build/dist/server.patched.js" && mv "$RUN/build/dist/server.patched.js" "$RUN/build/dist/server.js"
  export LAG_OUT=$RUN/lag.txt
  # --profile: the server alone is sampled, four times a millisecond, by the runtime's own recorder
  # (a flag of its command line, so the helpers that run beside it inherit nothing of this)
  PROF_FLAGS=()
  [ -n "$PROF" ] && PROF_FLAGS=(--cpu-prof --cpu-prof-dir=$RUN/profile --cpu-prof-interval=250)
  start
  curl -s -o /dev/null -X POST -H 'Content-Type: application/json' -d '{"name":"Admin","email":"admin@example.invalid","password":"a-loadtest-password"}' "$BASE/api/setup"
  sleep 0.5; stop; sleep 0.3
  "$RUNTIME" "$HERE/seed.mjs" --yes --users "$USERS" --teams "$TEAMS" --projects "$PROJECTS" ${SAME:+--same-project "$SAME"} --build "$BUILD" | sed 's/^/  /'
  # the ${x[@]+...} form keeps an empty list legal under set -u in bash 3 (macOS)
  start ${PROF_ENV[@]+"${PROF_ENV[@]}"} ${SERVER_ENV[@]+"${SERVER_ENV[@]}"}
  ( while kill -0 $PID 2>/dev/null; do echo "$(date +%s) $("$RUNTIME" "$HERE/health-line.mjs" "$BASE" 2>/dev/null)"; sleep 5; done ) > "$RUN/health.log" 2>&1 &
  SAMPLER=$!
  disown "$SAMPLER" 2>/dev/null # stopped by PID at the end, without a job notice
  read -r HEAP0 RSS0 DOCS0 < <("$RUNTIME" "$HERE/health-line.mjs" "$BASE")
  echo "   world: $USERS users, $PROJECTS projects. Before: heap ${HEAP0} MB, resident ${RSS0} MB, ${DOCS0} documents in memory"
  { now_ms; echo "generators-started $(now_ms)"; } > "$RUN/marks"
else
  echo "   loading $BASE with sessions tok-<u> (seed.mjs must have made them there)"
fi

if [ -n "$HTTP" ]; then
  "$RUNTIME" "$HERE/http-pace.mjs" "$BASE" "$USERS" "$PROJECTS" ${HTTP% *} ${HTTP#* } > "$RUN/http.log" 2>&1 &
  HTTP_PID=$!
fi
GENS=""
for i in $(seq 0 $((PROCS - 1))); do
  RT_OFFSET=$(( i * PER )) "$RUNTIME" "$HERE/ws-stress.mjs" "$BASE" "$USERS" "$PROJECTS" "$PER" "$TYPERS" "$SECONDS" "$RATE" > "$RUN/gen$i.json" 2> "$RUN/gen$i.err" &
  GENS="$GENS $!"
done
CPU0=$(cpu_seconds)
# Wait for what was started, by name: a bare `wait` would also wait for the sampler, which
# only ends once the server is stopped — after this point.
wait $GENS
[ -n "$HTTP_PID" ] && wait "$HTTP_PID"

if [ "$MODE" = local ]; then
  # the closing captures run a second after the close, a few at a time: let them finish
  LAST=0; STABLE=0
  for _ in $(seq 1 300); do
    n=$(grep -c "WS close" "$RUN/server.log" 2>/dev/null)
    if [ "${n:-0}" -eq "$LAST" ]; then STABLE=$((STABLE + 1)); else STABLE=0; fi
    [ "$STABLE" -ge 12 ] && break
    LAST=${n:-0}; sleep 0.1
  done
  echo "closes-done $(now_ms)" >> "$RUN/marks"
  sleep 6
  echo "captures-done $(now_ms)" >> "$RUN/marks"
  CPU1=$(cpu_seconds)
  cleanup
  echo "   server: $(awk -v a="${CPU0:-0}" -v b="${CPU1:-0}" 'BEGIN { printf "%.1f", b - a }') CPU-seconds in all"
fi

"$RUNTIME" "$HERE/summarize.mjs" "$RUN" "$SOCKETS" ${HTTP:+"at ${HTTP% *} a second"}
# where the processor time went (only a run with --profile has a recording)
[ -n "$PROF" ] && [ -d "$RUN/profile" ] && "$RUNTIME" "$HERE/profile-sum.mjs" "$RUN" --marks "$RUN/marks"
for i in $(seq 0 $((PROCS - 1))); do
  if [ -s "$RUN/gen$i.err" ]; then echo "   generator $i said:"; head -3 "$RUN/gen$i.err" | sed 's/^/      /'; fi
done
rm -rf "$RUN/build" "$RUN"/*.db "$RUN"/*.db-wal "$RUN"/*.db-shm
echo "kept: $RUN (the generators' results, the server's log and its health series)"
