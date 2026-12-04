#!/bin/bash
# Runs the built backend on this machine with a server's settings and checks what that changes:
# the startup warnings, secure cookies, quiet request logging, the readiness answer, the session
# limits and the load shedding, a clean exit — and that development is as it was.
#
# Every "absent in production" check has a "present in development" control, so a pattern that
# matches nothing cannot pass quietly. Every wait is bounded: a check that cannot be decided fails,
# and the run always ends. The server runs from a scratch copy of the build on a scratch database
# in the temp folder; the backend's own data directory is not read.
#
# usage: prod-check.sh [buildDir]      (default: packages/backend/dist)
# Runs under node or bun.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
BACKEND=$REPO/packages/backend
BUILD=${1:-$BACKEND/dist}
RUNTIME=$(command -v bun) || { echo \"bun is needed: the server runs on it\" >&2; exit 2; }
[ -f "$BUILD/server.js" ] || { echo "no build at $BUILD (build the backend first)" >&2; exit 2; }
PACKAGE=$(cd "$BUILD/.." && pwd)

# the limits, small enough to reach in a test
MAXS=4 PERUSER=2 MAXIN=4 MAXUNSENT=65536
PROD=(NODE_ENV=production MAX_SESSIONS=$MAXS SESSIONS_PER_USER=$PERUSER MAX_INFLIGHT=$MAXIN MAX_UNSENT_BYTES=$MAXUNSENT)
HTTPS=(APP_ORIGIN=https://typst.example.invalid)
# what the request logger prints for a request: a line as it comes in, one as it is answered. (The
# auth routes print one audit line of their own per auth action — `POST /api/setup -> 200` — on
# purpose, silenced with AUTH_LOG=off; that is not this logger.)
REQUESTS='[[:space:]]*(<--|-->)[[:space:]]+(GET|POST) /(api/me|api/setup|health)([^/a-z]|$)'

RUN=$(mktemp -d "${TMPDIR:-/tmp}/typst-prodcheck-XXXXXX")

free_port() { # a port between 19890 and 19898 that nothing listens on, or 0
  local try p
  for try in 1 2 3 4 5 6 7 8 9; do
    p=$(( 19890 + RANDOM % 9 ))
    if ! lsof -nP -iTCP:"$p" -sTCP:LISTEN > /dev/null 2>&1; then echo "$p"; return; fi
  done
  echo 0
}
PORT=$(free_port)
[ "$PORT" != 0 ] || { echo "no free port between 19890 and 19898" >&2; exit 2; }

export PORT MAIL_TRANSPORT=log EDITOR_SKIP_SEED=true
export AUTH_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
export TYPST_DATA_DIR=$RUN/data AUTH_DATA_DIR=$RUN/data AUTH_DB=$RUN/data/auth.db
[ -d "$REPO/packages/frontend/dist" ] && export FRONTEND_DIST=$REPO/packages/frontend/dist
BASE=http://127.0.0.1:$PORT

# a runnable copy of the build: the compiled modules, the package manifest (it says they are ES
# modules), the static directories the backend serves, the dependencies by link — and nothing of
# the backend's own data directory
mkdir -p "$RUN/build"
for part in dist package.json public api shared; do
  [ -e "$PACKAGE/$part" ] && cp -R "$PACKAGE/$part" "$RUN/build/"
done
ln -s "$BACKEND/node_modules" "$RUN/build/node_modules"

PID=""
stop() { # SIGTERM; the server's own bound is 20 s. Returns its exit code, or 124 if it had to be forced.
  [ -n "$PID" ] || return 0
  kill -TERM "$PID" 2>/dev/null
  local waited=0 code
  while kill -0 "$PID" 2>/dev/null && [ $waited -lt 250 ]; do sleep 0.1; waited=$((waited + 1)); done
  if kill -0 "$PID" 2>/dev/null; then
    kill -KILL "$PID" 2>/dev/null; wait "$PID" 2>/dev/null
    PID=""; echo "      (the server had not stopped after 25 s and was killed)"
    return 124
  fi
  wait "$PID"
  code=$?
  PID=""
  [ "$code" = 0 ] && return 0
  echo "      (exit code $code)"
  return "$code"
}
start() { # [VAR=value ...]: starts the server; ends the run if it does not answer /health in time
  ( cd "$RUN/build" && exec env "$@" "$RUNTIME" dist/server.js ) > "$RUN/server.log" 2>&1 &
  PID=$!
  local waited=0
  while [ $waited -lt 300 ]; do
    curl -s -o /dev/null --max-time 1 "$BASE/health" && return 0
    kill -0 "$PID" 2>/dev/null || break
    sleep 0.1
    waited=$((waited + 1))
  done
  echo "the server did not answer /health:" >&2
  tail -8 "$RUN/server.log" >&2
  exit 5
}
# runs a probe for at most <seconds>, its output in the two files; its own exit status — the
# number of its failures — is not read as a matter of time, only being stopped is
probe() { # <seconds> <out file> <error file> <command...>
  local limit=$1 out=$2 err=$3
  shift 3
  local status=0
  bounded "$limit" "$@" > "$out" 2> "$err" || status=$?
  check "$([ "$status" = 124 ] && echo 1 || echo 0)" "$(basename "$out" .out): the probe finished within its time budget"
}
bounded() { # <seconds> <command...>: runs it for at most that long; 124 if it had to be stopped
  local limit=$1
  shift
  "$@" &
  local pid=$! waited=0
  while kill -0 "$pid" 2>/dev/null && [ $waited -lt $((limit * 10)) ]; do sleep 0.1; waited=$((waited + 1)); done
  if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; return 124; fi
  wait "$pid"
}
cleanup() { stop > /dev/null; rm -rf "$RUN"; }
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

pass=0 fail=0
check() { # <status> <what was checked>
  if [ "$1" = 0 ]; then echo "   ok    $2"; pass=$((pass + 1)); else echo "   FAIL  $2"; fail=$((fail + 1)); fi
}
reset_world() { rm -rf "$RUN/data"; } # a fresh database and data directory for the next part
# reads a probe's `ok` / `FAIL` lines as checks
verdicts() {
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    if [ "${line%% *}" = ok ]; then check 0 "${line#* }"; else check 1 "${line#* }"; fi
  done < "$1"
}
setup() { # creates the first account through the API; with a file name, keeps the response headers
  local out=(-o /dev/null)
  [ $# -gt 0 ] && out+=(-D "$1")
  curl -s "${out[@]}" --max-time 30 -X POST -H 'Content-Type: application/json' \
    -d '{"name":"Admin","email":"admin@example.invalid","password":"a-probe-password"}' "$BASE/api/setup"
}
# the cookies a response set, one per line (an HTTP header line ends in a carriage return and a
# newline, which a pattern for the end of a line has to not see)
cookies() { tr -d '\r' < "$1" | grep -i '^set-cookie:'; return 0; }
cookie_jar() { cookies "$1" | sed -E 's/^[^:]+: *([^;]+).*/\1/' | paste -s -d ';' -; }
# how many cookies carry the Secure attribute
secure_count() { cookies "$1" | grep -ciE '; *secure *(;|$)'; return 0; }

echo "=== production settings on this machine: NODE_ENV=production, an https origin, small limits"
start "${PROD[@]}" "${HTTPS[@]}"
check $? "the server starts and /health answers"
curl -s -o /dev/null --max-time 10 -w '%{http_code}' "$BASE/health" | grep -q '^200$'
check $? "/health answers 200"
curl -s --max-time 10 "$BASE/health" | tr -d ' \n\t' | grep -q "\"load\":{\"inFlight\":[0-9]*,\"maxInFlight\":$MAXIN,"
check $? "/health reports the load and the limit (maxInFlight $MAXIN)"
! grep -q '^\[config\]' "$RUN/server.log"
check $? "no configuration warning with an https origin"
setup "$RUN/headers.txt"
check $? "the first account is created (/api/setup)"
SENT=$(grep -ci '^set-cookie:' "$RUN/headers.txt")
SECURE=$(secure_count "$RUN/headers.txt")
[ "${SENT:-0}" -ge 1 ] && [ "${SENT:-0}" = "${SECURE:-0}" ]
check $? "all $SENT cookies of the sign-in carry Secure"
curl -s -o /dev/null --max-time 10 -w '%{http_code}' -H "Cookie: $(cookie_jar "$RUN/headers.txt")" "$BASE/api/me" | grep -q '^200$'
check $? "the session those cookies name is accepted (/api/me)"
! grep -qE "$REQUESTS" "$RUN/server.log"
check $? "requests are not logged one by one (the proxy in front keeps the access log)"
# a dashboard answer over a kilobyte (twelve documents for the first account): compressed for a
# request that comes straight to the server; left to the proxy, which encodes on its own
# threads, for one that carries its mark
SESSION=$(cookie_jar "$RUN/headers.txt")
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  curl -s -o /dev/null --max-time 30 -X POST -H "Cookie: $SESSION" -H 'Content-Type: text/markdown' --data-binary '# Title

Some text.' "$BASE/v1/projects?convert=true&name=Doc%20$i&fileName=notes.md"
done
DASHBOARD='{"operationName":"DashboardContent","variables":{},"query":"query DashboardContent { __typename }"}'
DASH_SIZE=$(curl -s -o /dev/null -w '%{size_download}' --max-time 10 -X POST -H "Cookie: $SESSION" -H 'Content-Type: application/json' -d "$DASHBOARD" "$BASE/v1/graphql")
ENC_DIRECT=$(curl -s -o /dev/null -D - --max-time 10 -X POST -H "Cookie: $SESSION" -H 'Content-Type: application/json' -H 'Accept-Encoding: gzip' -d "$DASHBOARD" "$BASE/v1/graphql" | grep -ci '^content-encoding:')
ENC_PROXIED=$(curl -s -o /dev/null -D - --max-time 10 -X POST -H "Cookie: $SESSION" -H 'Content-Type: application/json' -H 'Accept-Encoding: gzip' -H 'X-Forwarded-Proto: https' -d "$DASHBOARD" "$BASE/v1/graphql" | grep -ci '^content-encoding:')
[ "${DASH_SIZE:-0}" -gt 1024 ] && [ "${ENC_DIRECT:-0}" -ge 1 ] && [ "${ENC_PROXIED:-0}" = 0 ]
check $? "a dashboard answer of ${DASH_SIZE:-?} bytes is compressed for a request straight to the server, and left to the proxy for one that came through it (content-encoding seen: $ENC_DIRECT against $ENC_PROXIED)"
stop
check $? "SIGTERM: the server stops by itself, exit code 0"
grep -q 'Server terminated cleanly' "$RUN/server.log"
check $? "SIGTERM: a clean shutdown"

reset_world
echo "=== a production deployment that contradicts itself is told so at start"
start "${PROD[@]}" "APP_ORIGIN=http://localhost:$PORT"
grep -q 'Secure cookies are on' "$RUN/server.log"
check $? "secure cookies with an http origin: said at start"
grep -q 'in a production deployment' "$RUN/server.log"
check $? "a localhost origin in production: said at start"
setup
stop > /dev/null

# a world for the limits: users with sessions (their cookies are tok-<u>), each with a project
SEEDED=$(bounded 120 "$RUNTIME" "$HERE/seed.mjs" --yes --users $((MAXS + 2)) --teams 1 --projects $((MAXS + 2)) --build "$BUILD" 2>&1)
check $? "a world to reach the limits in is seeded"
echo "  $SEEDED"

echo "=== the limits, on small ones: $MAXS sessions in all, $PERUSER per account, $MAXIN requests in flight"
# GRAPHQL_TYPENAMES_AUDIT: every answer of the hot operations is walked for its type names, and the walk
# saying it would change one is a failure below (the server itself skips that walk for them)
start "${PROD[@]}" "${HTTPS[@]}" GRAPHQL_TYPENAMES_AUDIT=1
probe 120 "$RUN/limits.out" "$RUN/limits.err" "$RUNTIME" "$HERE/limits-check.mjs" "$BASE" "$MAXS" "$PERUSER" "$MAXIN" "$MAXUNSENT"
verdicts "$RUN/limits.out"
[ -s "$RUN/limits.err" ] && head -5 "$RUN/limits.err" | sed 's/^/      /'

echo "=== refreshes: a change reaches the sessions that have the project open, and nobody else"
probe 60 "$RUN/refresh.out" "$RUN/refresh.err" "$RUNTIME" "$HERE/refresh-check.mjs" "$BASE"
verdicts "$RUN/refresh.out"
[ -s "$RUN/refresh.err" ] && head -5 "$RUN/refresh.err" | sed 's/^/      /'

echo "=== sessions: what ends a session, or changes its user, is seen by the next request"
probe 60 "$RUN/sessions.out" "$RUN/sessions.err" "$RUNTIME" "$HERE/session-check.mjs" "$BASE" "a-probe-password"
verdicts "$RUN/sessions.out"
[ -s "$RUN/sessions.err" ] && head -5 "$RUN/sessions.err" | sed 's/^/      /'

echo "=== access: a request gets what its caller may — one project is checked and changed, a member may change and not manage, a link gives what it says"
probe 60 "$RUN/access.out" "$RUN/access.err" "$RUNTIME" "$HERE/access-check.mjs" "$BASE"
verdicts "$RUN/access.out"
[ -s "$RUN/access.err" ] && head -5 "$RUN/access.err" | sed 's/^/      /'

echo "=== erasure: a deleted project, and a deleted account, leave nothing behind"
probe 90 "$RUN/erase.out" "$RUN/erase.err" "$RUNTIME" "$HERE/erase-check.mjs" "$BASE" "$RUN/data" "a-probe-password"
verdicts "$RUN/erase.out"
[ -s "$RUN/erase.err" ] && head -5 "$RUN/erase.err" | sed 's/^/      /'

echo "=== type names: the hot operations' answers are named by their views, so the walk is not run on them"
if grep -q 'is not fully named by its views' "$RUN/server.log"; then
  check 1 "the walk, run on every answer, had nothing to add"
  grep 'is not fully named by its views' "$RUN/server.log" | head -3 | cut -c1-200 | sed 's/^/      /'
else
  check 0 "the walk, run on every answer of DashboardContent, ProjectFiles and EditProject, had nothing to add"
fi
stop
check $? "SIGTERM after the limits were reached: still a clean exit, exit code 0"

reset_world
echo "=== development is as it was"
start
setup "$RUN/headers.txt"
check $? "the first account is created (/api/setup)"
curl -s -o /dev/null --max-time 10 "$BASE/api/me"
SENT=$(grep -ci '^set-cookie:' "$RUN/headers.txt"); SECURE=$(secure_count "$RUN/headers.txt")
[ "${SENT:-0}" -ge 1 ] && [ "${SECURE:-0}" = 0 ]
check $? "without NODE_ENV=production no cookie of the sign-in needs Secure ($SENT cookies: sign-in over http works)"
grep -qE "$REQUESTS" "$RUN/server.log"
check $? "without NODE_ENV=production requests are logged one by one"
stop
check $? "SIGTERM: exit code 0"

echo
echo "   $pass passed, $fail failed"
[ "$fail" = 0 ] || exit 1
