# Load tests

Measures the backend the way users load it: signed-in people with an editor tab open (a WebSocket
session subscribed to a project), some of them typing, and dashboard requests on top.

| Tool | Where | What it is for |
|---|---|---|
| `prod-check.sh` | this machine | Runs the built backend **with a server's settings** (`NODE_ENV=production`, secure cookies, the limits, load shedding, backpressure) and checks what that changes: 104 checks, each `ok` or `FAIL`. |
| `run.sh local` | this machine | Serves the build into a scratch world here and loads it: **the numbers for this machine.** |
| `run.sh against <url>` | this machine, aimed elsewhere | Loads a server that `seed.mjs` has prepared: **the numbers for that server**, through its own Caddy, kernel and Bun. |
| `capacity.sh` | this machine | Asks the build for all it can answer, request kind by request kind, in a closed loop: **its capacity**, and with `--profile`, where the processor time went. |

The server runs on Bun, and so does everything here; nothing needs `node`.

## On this machine

```sh
bun --filter @typst/backend build
tools/loadtest/prod-check.sh                       # the server's settings, verified here
tools/loadtest/run.sh local                        # 10,000 sessions, 1,000 of them typing, 30 s
tools/loadtest/run.sh local --users 2000 --projects 20000 --sockets 2000 --typers 200 --seconds 10 \
  --generators 4 --http "500 10"                   # a small run with 500 dashboard requests a second
tools/loadtest/run.sh local --closed --sockets 2000 --typers 2000 --seconds 15   # the keystrokes a second it can answer
tools/loadtest/capacity.sh                         # the requests a second it can answer, by kind
tools/loadtest/capacity.sh --profile             # … and where the processor time went
```

`run.sh` prints one line per thing measured, then `kept: <directory>` for the raw results:

- **sessions** — subscribed, refused at the door, socket errors; how long connecting took;
- **typing** — keystrokes a second, the share acknowledged, and how fast (p50 / p95 / p99);
- **persisted** — sampled documents read back from the database after the run: every acknowledged keystroke is there;
- **HTTP** — requests answered at the asked rate, and how many were told to come back later;
- **server memory**, **event loop** (every stall over 25 ms, and in which phase), **CPU-seconds**, **error lines** in the server's log.
  A hold is filed by the phase it was mostly in: the block of a server's start on a large world ends
  just after the generators begin, and is "before the load".

Processor time is comparable only where it was taken. On an Apple-silicon Mac the same work
costs four times the CPU time on an efficiency core as on a performance core, and macOS chooses
freely between the two, so "share of a core" there is a range, not a number: compare latencies
and memory on a Mac, and processor time on the server itself.

## Capacity

A run at a chosen rate answers "how does it behave under *that* load". How much it *can* take is
a different question, and `run.sh --rate`, or `--http`, cannot answer it: a generator asked to
send so many a second sees, at a few thousand a second or fewer, mostly the runtime waking its
helper threads between requests — the same request costs ten times more at 100 a second than at
10,000 — so "processor time per request" from a paced run is not a measure of the server's work,
and a pace it was set to is not the server's ceiling.

Capacity is measured in a **closed loop**: the generators keep a fixed number of requests in
flight and ask for the next as soon as one is answered, so the server is never given more than
it can answer, and what is sent *is* what it answered.

- `run.sh --closed` — every typist sends its next keystroke once the last is acknowledged.
- `capacity.sh` — `saturate.mjs` for a health check, a dashboard, a project page and a rename,
  each after two seconds of warm-up; one line each: answered a second, shed or failed, the
  latency of the answered, the server's resident memory at its most, and the processor time each
  cost. `--runtime` and `--generator` name the bun on each side (the one on the PATH by default);
  a server and its generators use the same binary unless you say otherwise — a client of another
  runtime fails connections the server never sees, which reads as the server's doing.
  `--profile` adds where the processor time went, from the runtime's own recording: by module, by
  function, by the backend's own functions.

Measured here with Bun 1.4.5, four generators keeping 64 requests in flight each: a dashboard
42,000 a second, a project page 34,000, a rename 37,000, a health check 14,500, a keystroke 73,000;
resident memory at the most 120–160 MB. The numbers are this machine's.

## Options for a paced run

`run.sh` alone prints them:

| | |
|---|---|
| `--users N --teams N --projects N` | the world `seed.mjs` makes (10000 / 500 / 250000) |
| `--sockets N` | sessions to open — an *online* user is a subscribed session |
| `--typers N --rate N --seconds N` | who types, how fast, for how long |
| `--generators N` | processes sharing the sessions; each is about one core's worth |
| `--http "rate seconds"` | also send dashboard requests at that rate, as a client that keeps at most 256 in flight and honours `Retry-After` |
| `--same-project p0/f0` | every session in one document (how fast one update fans out) |
| `--flood N` | N sessions sending as fast as they can (one abusive client) |
| `--closed` | every typist sends its next keystroke once the last is acknowledged: what is sent is what the server can answer (`--rate` is not read) |
| `--rounds N` | connect, type, close, and again (a reconnect storm) |
| `--connect-rate N` | sessions a second while they come up: 2500, or 800 on a Mac (see below) |
| `--env VAR=value` | for the server; repeatable. the server runs with `NODE_ENV=production` unless `--env NODE_ENV=development` is given (in development it writes a line per request and per keystroke, and the run measures the logging); `--env MAX_INFLIGHT=64` shows the shedding at a small load |
| `--build DIR` | the built backend (`packages/backend/dist`) |

## On a server

The sessions the generators sign in as (`typst-session=tok-<u>`) are rows in the server's own
database, so the world has to be seeded **there**, with a `seed.mjs` that runs next to that
database. The server loads the project list when it starts, so restart it after seeding.

**Seeding writes into that server's database** — every user, team and project stays until it is
removed. Do it on a server that is yours to test (a fresh one, a staging one), or back up first
with `deploy/backup.sh` and put that backup back afterwards with `deploy/restore.sh`. Stop the
server while a large world is seeded: one transaction holding the database for many seconds
would make real users' saves wait.

```sh
# systemd, the repository on the server
sudo systemctl stop typst-platform
cd /srv/typst && set -a && . deploy/.env && set +a        # the server's own paths (AUTH_DB, …)
sudo -E -u typst bun tools/loadtest/seed.mjs --yes --users 10000 --projects 250000
sudo systemctl start typst-platform
bun tools/loadtest/run.sh against https://typst.example.com

# Docker Compose: a one-off container with the server's volumes and settings, the kit mounted in
docker compose stop typst-app
docker compose run --rm --no-deps -v "$PWD/tools/loadtest:/loadtest:ro" typst-app \
  bun /loadtest/seed.mjs --yes --users 10000 --projects 250000 --build /app/packages/backend/dist
docker compose start typst-app
bun tools/loadtest/run.sh against https://typst.example.com
```

Start small there (`--sockets 2000 --typers 200`) and scale until the numbers degrade; that point
is the server's. The generators need cores of their own — if the machine they run on is pegged
first, that is what is being measured — so run them from a machine with room, never from the
server itself.

### What differs from this machine

- **The accept queue.** macOS keeps 128 connections waiting to be accepted, Linux 4096. A storm
  of connections overflows the short queue and the kernel resets the surplus before the server
  sees them — it shows as socket errors and `ECONNRESET`, and it is not the server. The kit
  connects at 800 sessions a second on a Mac for that reason.
- **Caddy in front**: TLS, HTTP/2/3, and the access log (the backend logs no request in
  production). WebSocket sessions go over `wss://`.
- **Rate limiting** does not touch these loads: the dashboard endpoints carry no per-IP limit
  (measured here at 6,000 requests a second from one address, no 429).

## What keeps it safe

- **Your data is not touched.** `run.sh local`, `capacity.sh` and `prod-check.sh` make a scratch database in
  the temp folder and run the server from a scratch copy of the build — the compiled modules, the
  package manifest, the static directories and a link to the dependencies; never the backend's
  own `data/` directory. They remove everything but the results: `run.sh` keeps its run's raw
  results and names the directory (`kept: …`); `capacity.sh` and `prod-check.sh` remove all.
- **`seed.mjs` refuses** to run without `AUTH_DB` and `AUTH_DATA_DIR`, refuses a path inside the
  backend's own `data/` directory by name, refuses a database that already holds many accounts,
  and requires `--yes`.
- **Every wait has a deadline.** A probe that cannot decide fails its check (`FAIL … within its
  time budget`) and the run ends; nothing waits for a condition that may never come. Each
  "absent in production" check of `prod-check.sh` has a "present in development" twin, so a
  pattern that matches nothing cannot pass.

## The files

| | |
|---|---|
| `run.sh` | the two modes: makes or picks a world, starts the load, summarizes |
| `seed.mjs` | users with sessions, teams, projects; `--same-project` puts everyone in one document |
| `ws-stress.mjs` | one generator's share of the sessions (started by `run.sh`) |
| `http-pace.mjs` | dashboard requests at a chosen rate, as a cooperative client |
| `zip-read.mjs` | the entries of a zip archive the takeout wrote, for the probes that read one |
| `lag-monitor.mjs` | how late the server's own timers run: the event loop's stalls |
| `summarize.mjs`, `health-line.mjs` | what `run.sh` prints, and its memory samples |
| `limits-check.mjs` | the session limits, the load shedding and the backpressure against a running server with small ones |
| `session-check.mjs` | a session's life as the server's memory must see it: signed out, disabled, renamed — each seen by the very next request |
| `refresh-check.mjs` | a change is told only to the sessions with that project open; fails on the code before the fix |
| `erase-check.mjs` | a deleted project or account leaves nothing behind — documents, seeds, uploads, history — and nobody else's anything is touched |
| `access-check.mjs` | a request gets what its caller may: one project is checked and changed, a member may change and not manage, a share link gives what it says, a file is stored only for a project that holds it (22 of those 26 checks fail on the code before the fix); and a private package's index and tarballs are its owner's — two owners may hold one name (13 more) |
| `capacity.sh`, `saturate.mjs`, `capacity-sum.mjs` | the closed loop: what the server answers a second, by request kind and runtime |
| `profile-sum.mjs` | where the processor time went in a `--profile` recording: by module, by function, by the backend's own functions |
| `prod-check.sh` | the server's settings on this machine; sets up what `limits-check.mjs`, `refresh-check.mjs`, `session-check.mjs`, `access-check.mjs` and `erase-check.mjs` need, and walks every answer of the hot operations for its type names (`GRAPHQL_TYPENAMES_AUDIT`) |

Measured here with Bun 1.4.5 on an Apple-silicon Mac.
