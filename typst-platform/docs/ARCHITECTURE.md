# Typst Platform — Backend Architecture

How the backend is structured, why it's TypeScript on Bun (and not Rust or Go),
how it behaves under load, and how it runs on an Oracle OCI free-tier VM.
Everything here describes the code as it exists today, not aspirations.

## 1. What is live (and what was dead)

The backend was carrying **two parallel stacks** — the single biggest
maintainability trap. As of this writing the dead ones are removed:

| Was | Status | Reality |
|---|---|---|
| `src/editor/` (`engine.ts`, `http/`, `services/`, `convert/`, `store.ts`) | **live** | serves the whole editor API |
| `src/auth/` + `src/modules/` (TypeScript throughout) | **live** | accounts, sessions, MFA, OAuth, packages, admin |
| The backend's first handlers, written for Node's `http`, and the bridge that showed each `Request` to them (`common/adapter.ts`, `editor/routes/`) | **removed** | every route is a typed Hono router reading a web-standard `Request` |
| `src/db/database.ts` + empty `platform.db` | **removed** | a typed SQLite layer nothing imported; `platform.db` had zero tables |
| `src/realtime/websocket.ts` | **removed** | a TS WebSocket server nothing imported; the engine's own realtime protocol is live |

Lesson encoded here: **one implementation per concern**. When an engine and a
"clean rewrite" coexist, the rewrite rots and misleads every reader.

## 2. Project structure

```
typst-platform/
├─ packages/
│  ├─ backend/
│  │  ├─ src/
│  │  │  ├─ server.ts            Bun's server: each request to the app, the editor's
│  │  │  │                       WebSocket to the engine
│  │  │  ├─ app.ts               the Hono app: headers, who is signed in, the mounts
│  │  │  │                       (their order matters — see below), the error handler
│  │  │  ├─ auth/                accounts domain: config, db, crypto, sessions, users,
│  │  │  │                       smtp, oauth, packages, setup, email templates
│  │  │  │  ├─ routes/           /api/signin|signup|signout, /api/me/*, MFA, OAuth,
│  │  │  │  │                   packages, the /setup and /reset pages: tables of routes,
│  │  │  │  │                   a handler reading the context, answering with a Response
│  │  │  │  └─ http.ts           the replies (JSON, HTML, redirect) and the body readers
│  │  │  ├─ editor/              editor domain
│  │  │  │  ├─ engine.ts         core: state, projects, teams, folders, WS wiring; makes
│  │  │  │  │                   the deps the routes below are built with
│  │  │  │  ├─ http/             the editor's routes, one Hono router per URL family:
│  │  │  │  │                   files, avatars, assets, takeout, auth pages, conversion,
│  │  │  │  │                   history, invitations, OAuth pages, remote fonts;
│  │  │  │  │                   reply.ts: the answers they share
│  │  │  │  ├─ services/         access (who may do what to a project: the one place that decides),
│  │  │  │  │                   files (made, replaced, read, removed: the one place), project,
│  │  │  │  │                   profile, invitation, font-scan
│  │  │  │  ├─ store.ts          what is in memory and what is persisted, and when
│  │  │  │  ├─ integrations.ts  user-integrations.ts  quotas.ts  dashboard-views.ts  zip.ts …
│  │  │  │  └─ convert/          md/latex/docx/odt → typst (pandoc) + worker pool
│  │  │  ├─ history/             the version history log — the one persisted form of a document
│  │  │  ├─ modules/             Hono routers: auth, admin, account; realtime, yjs
│  │  │  ├─ graphql/             the GraphQL compatibility layer, in one place:
│  │  │  │  ├─ operation.ts      what an operation declares: its scope, the grant it needs,
│  │  │  │  │                   how its variables name its target
│  │  │  │  ├─ dispatcher.ts     finds the operation, enforces its declaration, calls it
│  │  │  │  ├─ targets.ts        the ways an operation's variables name a target
│  │  │  │  ├─ queries/          by domain: account, projects, teams, repositories, integrations
│  │  │  │  ├─ mutations/        by domain: account, comments, files, packages, projects,
│  │  │  │  │                   repositories, teams
│  │  │  │  ├─ typenames.ts      the answers' GraphQL type names
│  │  │  │  └─ route.ts          POST /v1/graphql
│  │  │  ├─ packages/            private package registry
│  │  │  ├─ projects/            project data + projections
│  │  │  ├─ middleware/          static files (compressed once at start), who is signed in
│  │  │  ├─ common/              errors, html, request, storage, security helpers
│  │  │  │                       (`safeId`, `resolveSafePath`, `sameOriginPath`, `isAllowedOrigin`)
│  │  │  └─ types/               the context's bindings; Bun's declarations, as far as used
│  │  ├─ data/                   ALL state: auth.db (+WAL), documents' history logs, blobs
│  │  ├─ test/                   unit tests (vitest, bun test), the fuzzer, parity harnesses
│  │  └─ package.json            build = clean tsc
│  ├─ frontend/                  React SPA (typst editor bundle, WASM compiler)
│  └─ shared/                    fonts, icons, css shared by both
├─ deploy/
│  ├─ Caddyfile                  TLS, zstd, COOP/COEP, static file serving, proxy
│  ├─ typst-platform.service     systemd unit (recommended on OCI)
│  ├─ docker-compose.yml         alternative: container deployment
│  ├─ .env.example               every env var documented
│  ├─ backup.sh                  consistent SQLite snapshot + data backups, retention
│  └─ restore.sh                 puts a backup back, with the server stopped
├─ docs/
│  ├─ ARCHITECTURE.md            this file
│  └─ VERSIONING.md              history & diff comparison semantics
```

Boundaries that matter:

- **Management pages** — `/setup` and `/reset` use server-rendered shared
  templates; `/admin` and `/admin/:section` use the platform SPA and dashboard sidebar.
  Administrators reach the sections directly through the personal settings tabs. Its
  `/api/admin` routes update live editor state for project and invitation
  operations before persisting it. Returning from the editor to the dashboard
  reloads the dashboard data. Thumbnail URLs use the browser-facing origin,
  and failed cached thumbnails are retried when fresh dashboard data arrives.
- **Workspace pages** — the editor, projects, settings, and administration
  share `WorkspaceTopbar` and its menu styles. The management pages also share
  the page header and content styles in `Workspace.css`. Projects, settings,
  and administration use the same `WorkspaceMenubar`; project creation actions
  from other pages return to the dashboard before opening their dialogs.
  Workspace and editor menubars use the shared dropdown and dismissal behavior;
  narrow-screen menus stay within the viewport and the editor menubar can scroll.
  `WorkspaceTabs` provides the shared navigation styling for personal settings
  (including administration sections) and the Projects and Packages views of each dashboard. The personal
  dashboard shows local registry packages; team dashboards show package projects
  available in that workspace. Both views share grid/table controls and card
  styling; package entries link to their project only when one is available.
  Template packages use the published local thumbnail when available.
  Dashboard search appears in its page header;
  administration actions and search appear below the workspace tabs.
  Personal and team settings share `SettingsRow` and `Settings.css` for the
  settings-page layout, feedback, links, and storage display; account- and
  team-specific styles remain with their respective pages. The account page and
  quick-settings dialog use the same `ThemePicker` and theme list. The quick
  settings quota view reads the nested quota data from `/api/user/quotas` and
  reports unavailable data rather than displaying invented limits.
  Their rail mark uses the shared rail styles and matching React/server markup;
  at narrow widths the sidebar becomes a horizontal workspace bar with the
  active-workspace switcher and utility actions, while hiding the rail logo.
  `AppShell` aligns the back control above the rail and the topbar above content.
- **Team workspaces** — the workspace rail's avatar opens a workspace switcher
  for the personal workspace and teams, with an entry for creating teams and reviewing invitations at `/teams`.
  The same pop-right menu is anchored to the switcher on narrow and wide screens.
  The shared Typst menu also links to teams when the rail is hidden. Each `/team/:id`
  uses the shared projects dashboard with team-owned projects and shared folders;
  nested folders use `/team/:id/folder/:folderId`. The settings button toggles
  the workspace settings view; team settings live at `/team/:id/settings`,
  where members can see avatars and storage usage and
  administrators can rename or delete teams, edit the team avatar, manage roles,
  and invite members. Invitations use
  `/invitation/:id`; when mail is unavailable, the administrator can copy the
  invitation link. Set `PUBLIC_URL` (or `APP_ORIGIN`) to the browser-facing
  origin for emailed links. Team-owned projects are deleted with their team.
- **Transactional email** uses one shared email-safe HTML template in
  `auth/email-templates.ts`. Its inline light-theme colors mirror the app's
  design tokens because email clients do not reliably support app stylesheets
  or CSS variables. Email confirmation pages use the shared page shell and rail.
- **`server.ts` and `app.ts` are only wiring** — the server hands each request
  to the app and the editor's WebSocket to the engine; the app sets headers,
  resolves who is signed in, and mounts routers. No business logic.
- **Every route is a typed Hono router reading a web-standard `Request`** — no
  handler sees Node's request or response, and nothing bridges between the two.
  The order of the mounts in `app.ts` matters: the history API stands before
  the account router's own `/api/*` answer; the invitation pages before the
  static files, which answer the app's routes with its shell; the editor's
  other routers after them.
- **One place decides who may do what to a project** (`editor/services/access.service.ts`).
  A request names a project by its id or by a share link; `authorize` finds it
  and answers with the project and the caller's access to it, or a refusal that
  each transport words its own way. What it returns is the project to act on —
  nothing asks for the project a second time, so what is checked is what is
  changed. Without a caller and without a share link there is no access.
- **A project's files are made, replaced, read and removed in one place**
  (`editor/services/file.service.ts`), whatever asked — an upload, a
  bibliography a reference manager feeds, a template's files: the name is a
  path of the project and unique; a stored file is listed in its project, so
  nothing is stored that the quota does not count; a blob is written whole or
  not at all; a document starts from text that is UTF-8.
- **A GraphQL operation declares what it acts on**, next to its resolver: its
  scope (the caller, a project, a file, a team), the grant it needs there, and
  how its variables name the target. The dispatcher enforces the declaration
  and hands the resolver the object it authorized. An operation that declares
  nothing is not registered — it is said at start.
- **Routers are built with `deps`** (services, settings, the logger) — they
  don't reach into engine internals. That's the seam that keeps handlers
  testable and swappable.
- **All state lives in `data/`** — one directory to back up, one to move.
- **Build**: `rm -rf dist && tsc` — TypeScript only, one step, and `dist/`
  mirrors `src/`.

## 3. Language: TypeScript on Bun — and why not the alternatives

**TypeScript on Bun is the right tool here. Concretely:**

1. **The expensive work doesn't happen on your server.** Typst compilation
   runs *in the browser* via WASM (`TypstWasmCompiler.ts` in the frontend),
   exactly like typst.app does. Document conversion delegates to pandoc, an
   external process. The server's real job is: serve JSON, relay WebSocket
   frames, read/write SQLite and blobs. That is an **I/O-bound** workload —
   one event loop is built for exactly this, and no language switch buys
   anything meaningful at this scale.
2. **yjs defines the collaboration wire protocol**, and `yjs` is a JS library.
   Rust would mean re-implementing or FFI-wrapping the exact byte-level
   behavior the editor already speaks — pure risk, zero user-visible gain.
3. **One language across frontend/backend/shared** — the monorepo shares
   types and constants, and any contributor can touch any layer.
4. **The API contract is replayed captured shapes.** The editor expects the
   exact JSON/error semantics of typst.app; TS keeps that contract literal
   and greppable.

**When Rust *would* enter** (and it's documented, not built): a standalone
compile/PDF-render service, if you ever move compilation server-side for
things like email-rendered documents or heavy CI workloads. Even then it'd be
a sidecar behind HTTP, not a rewrite of this API.

## 4. Concurrency: how "tons of users" actually behaves

The concurrency model has one golden rule: **never block the event loop.**
Everything users wait on is I/O; everything CPU-heavy is off-loop.

| Work | How it runs | Why it's safe |
|---|---|---|
| HTTP requests | Bun's server, one event loop | µs–ms each; every route is a typed Hono router reading the web-standard `Request` — nothing is converted to Node's shape; SQLite reads are `bun:sqlite` sync but sub-ms, each statement compiled once |
| WebSocket frames | Bun's server, native | framed, pinged and reaped by the runtime — no library between; yjs updates are small binary frames; a 4-OCPU VM relays tens of thousands/sec |
| Document conversion (pandoc) | **worker pool** (`editor/convert/pool.ts`) | `spawnSync` up to 60s must never run inline — pool: `CONVERT_WORKERS` (default `min(4, cpus-1)`), queue cap 16 → `503 FILE_CONVERSION_BUSY`, per-job timeout 120s |
| Static assets | served by **Caddy** from disk (`deploy/Caddyfile`) | zero event-loop time; zstd + HTTP/2/3 at the edge; the backend's own copy (`middleware/static.ts`) only serves `index.html` for the app's routes there, and everything only where Caddy has no built frontend — then from a memory cache of its small files and, for the big ones, as files the runtime streams, their gzip made once at start, never on a request |
| Typst compilation | **client-side WASM** | the heaviest CPU work never touches your VM |

**Capacity on the free tier** (Ampere A1, 4 OCPU / 24 GB, single process):

- WebSocket connections: Bun's server holds 10k+ concurrent sockets comfortably — pinged and
  reaped by the runtime itself, a 32 MiB frame cap, no compression — at about 4 KB less a session
  than the `ws` library took.
- SQLite in WAL mode: thousands of reads/sec; writes serialize (~one writer),
  which is fine — writes are small row updates, made as a document in use changes.
- The realistic single-VM ceiling is set by one event loop's worth of work: measured in the
  closed loop on the machine the kit was written on, 42,000 dashboard requests a second or
  73,000 keystrokes a second (section 4) — far beyond a free-tier audience.

**The project list does not grow with the heap.** A project is two things: its listing (id,
name, dates, owner, access, thumbnail, packages, folder — what a dashboard, a quota or an
access check asks) and its document (files, comments, members, share tokens). Every project's
listing is in memory, about 430 bytes each; a document is read from the database the first time
anything needs it and let go of after ten idle minutes (`EDITOR_IDLE_MS`). The object's
identity never changes, so code that holds a project reference keeps working. So the heap
follows the projects *in use*, not the projects that exist. Measured on one machine (Bun,
10,000 users, 128 requests in flight, a 70/20/10 mix of dashboards, project opens and
renames):

| Projects | Before (every document in memory) | After |
|---|---|---|
| 20,000 | 8,400 req/s | 8,900 req/s |
| 250,000 | 4,600 req/s, 3.3 GB resident after boot | 5,400 req/s, 0.8 GB resident after boot; heap 211 MB → 307 MB under load → 229 MB after ten idle minutes, not one document left in memory |
| 1,000,000 | 1,300 req/s, 6.2 GB resident after boot | 2,700 req/s, 2.3 GB resident (heap 801 MB: the listings) |

**What a listing weighs.** A listing was about 800 bytes in fourteen cells: the owner, the
access and the package list parsed afresh for every project, a bookkeeping object per project,
and an index entry holding a fresh empty array. The cells are what a garbage collection walks,
and under load there is one about every second: on a world of 2.5 million projects a young
collection paused the server for 167 ms at the median, against 12 ms on a world ten times
smaller. That was the p99 of every keystroke, and while sessions connected it was enough to
overflow the accept queue (`ECONNRESET`). Now the owner, the access and the folder are parsed
once per distinct text and shared, deep-frozen, by every project that carries them
(`sharedValue`, `editor/project-shape.ts`; an owner is changed by writing a new one,
`ownerWith`, never in place — a write into a shared value throws rather than reaching the
other projects); the bookkeeping is two symbol properties on the project; the index holds one
shared empty list. The same world weighs 1,072 MB instead of 1,953 MB, 12.6 million cells
instead of 34.6 million, and a young collection takes 4 ms at the median. With 10,000
sessions, 5,000 of them typing, in production logging:

| World | Before | After |
|---|---|---|
| 2,500,000 projects | 291–703 sessions refused (`ECONNRESET`); acknowledgement p99 310–588 ms; holds of 700–800 ms | none refused; p99 73–174 ms; no hold over 400 ms once the server is up |
| 250,000 projects | none refused; p99 76–84 ms | none refused; p99 about 80 ms |

A save writes what a change mark names. Whatever the marks miss is caught by a pass every
thirty seconds that compares the documents in memory with their rows (a few milliseconds,
yielding between stretches) and the number of rows with the list; once every ten minutes it
reads every row's id, paged over the primary key's index rather than the table's pages (a
fifteenth of the reading on the large world). Audit mode (`EDITOR_AUDIT=1`) additionally
compares every listing with its row after each save — slow, for tests. `/health` counts the
documents in memory as they come in and go instead of walking the list, which on the large
world was tens of milliseconds a probe.

**Ten thousand sessions, measured** (same machine, one process; an "online" user is a
subscribed WebSocket, a "typing" one sends ten keystrokes a second):

| Load | Result |
|---|---|
| 10,000 sessions open for a minute, nobody typing | all connected (p50 5 ms to open), 5 KB of heap a session, no stall over 60 ms |
| 10,000 sessions, 1,000 typing | every keystroke acknowledged, p99 25 ms; worst stall 28 ms |
| 10,000 sessions, 2,000 typing | 20,000 keystrokes a second acknowledged, p99 35 ms; worst stall 112 ms |
| 10,000 sessions, 4,000 typing | about 33,000 keystrokes a second — where the one core fills up |
| 10,000 sessions drop and return, four times | 40,000 of 40,000 back, none refused, slowest reconnect 100 ms; heap 154 MB after the fourth round (through `@hono/node-server`: 290 MB, 7 refused) |
| 10,000 sessions, 1,000 typing, and dashboard requests at a chosen rate (a client that keeps at most a few hundred in flight and honours `Retry-After`) | 2,500 a second: all answered, p50 65 ms. 4,000 asked: 3,500 answered (p95 0.44 s), 2% told to retry. 6,000 asked: 5,300 answered (p95 0.63 s), 7% told to retry; typing p95 0.41 s |
| the same 6,000 a second without load shedding | all answered, but p95 1.6 s and typing p95 0.76 s |
| 5,000 sessions, every one typing in a document of its own at 2 keystrokes a second (9,400 a second) | all acknowledged, p99 59 ms, worst stall 61 ms; 0.36 GB resident |
| 5,000 sessions, every one typing at 5 keystrokes a second (23,500 a second) | all acknowledged, p99 50 ms, worst stall 208 ms; 0.66 GB resident |
| 300 sessions typing in one document | 168,000 relayed frames a second, p95 61 ms |
| 2,000 typists, each sending its next keystroke only once the last is acknowledged (`--closed`: what is sent is what the server can answer) | Bun 1.4.5: 73,000 keystrokes a second, p50 22 ms, p99 53 ms. Node 22: 58,000 a second, p50 11 ms, p99 19 ms |

The rows that say "asked" are a pace the generator was set to: they show how the server behaves
under an offered load — what it answers, what it refuses, how long it holds — not how much it
could answer. Capacity is measured in the closed loop, below.

Two things about those last two rows. They are not a measure of how full a core gets: on the
Apple-silicon Mac they were taken on, the same work costs four times the CPU time on an
efficiency core as on a performance core, and macOS chooses freely between the two — measure
that where the server runs (`tools/loadtest`). And what they do show is where the cost of many
people editing is: in the pauses, not the keystrokes.

**A request reads nothing it read a moment ago.** Every request of a signed-in user used to
ask the database for four things it had read a few milliseconds before, for the same user: the
session behind the token, the user's row (twice over), and the versions that say whether the
user's profile as kept in memory is current. Each read is a few microseconds, and together they
were a quarter of a dashboard request and a third of a project page's. They are kept in memory
now, each for as long as nothing has written its table — and nothing can write a table without
the database layer knowing, since every statement comes from one place there, which counts the
writes to the tables these reads come from (a session's `last_seen`, written once a minute per
session, is bookkeeping and does not count). One process writes the database — the seeder and
the restore run with the server stopped — so the counts are exact. Measured in statements a
request: a dashboard 4.2 → 0.2, a project page 1.2 → 0.5, the rest being its real writes. A
team-membership check is kept the same way; an answer of "yes" taken from a user's in-memory
mirror of their teams rather than from the database is not kept, as that mirror may be a
moment behind.

**An answer is not walked for what it already has.** Every GraphQL answer used to be walked
object by object to give any object the `__typename` a view had left out; on a project page that
walk was a third of the request. The three operations that carry the load — a dashboard, a
project page, a rename — build their answers named, and are returned without the walk. That is
checked, not assumed: with `GRAPHQL_TYPENAMES_AUDIT=1` every answer is walked all the same and
one the walk would change is named in the log (the fuzzer and the kit run with it), and without
it the first hundred answers after a start are walked, and said likewise.

**A document has one persisted form.** Every update of a document is appended to its log —
`data/history/<pid>/<fid>.hlog`, behind a seal `….hjs` that is rewritten once the log outgrows
256 KB — a third of a second after the last of a burst, or two seconds into a burst that never
pauses: one write into a file kept open while the document is in use. That log *is* the
document: a document is opened by replaying it, in one transaction. It is also the version
history, since it holds every update ever made — there is no second copy. There used to be one:
the whole document re-encoded and written as a snapshot file after every pause of a second, each
a temp file renamed into place, on top of the log; and the log's own append was six system calls
and a wait for the disk, which on a cloud machine's volume is milliseconds on the event loop,
once per document per pause. Measured, 5,000 sessions with a pause after every keystroke:
38.6 CPU-seconds before, 11.6 now, every keystroke acknowledged and on disk either way. A
snapshot file (`.yjs`) is what an older deployment wrote, and nothing on the serving path
reads or writes one any more. At startup every snapshot still under `data/` is taken into its
document's history once — one form completes the other where one had fallen behind, and where
the two had parted the snapshot is the document, and the history is brought round to it — and
the file is removed only once that history is sealed on disk; one that cannot be read is kept
and named in the log. Where no snapshot is left the migration has nothing to do, so it is
safe to start the server again and again.

**History memory follows the documents in use.** To materialize past versions, every edited
document keeps a second copy of everything ever typed into it that is never garbage-collected —
about 12 bytes an edit, for the life of the process, for every document ever edited on a server
that stays up for weeks. A history mirror is now let go of ten idle minutes after its last
edit, with the document itself, and read back whole from disk when a version of that document
is next captured or viewed (measured: 5.2 MB held for 450,000 edits; 0.6 MB after the sweep;
a mirror with a log of 4,000 frames loads in 3 ms, in one transaction).

What the whole server can do is one event loop's worth of work, because everything runs on
one. Measured in a closed loop — clients that keep a fixed number of requests in flight and
ask for the next as soon as one is answered, so the server is never given more than it can
answer (`tools/loadtest/capacity.sh`, `run.sh --closed`) — on the Apple-silicon Mac the kit
was written on, one process under Bun 1.4.5, as it is today:

| | a second | of processor time each | p50 |
|---|---|---|---|
| a dashboard | 42,000 | 24 µs | 6 ms |
| a project page | 34,000 | 30 µs | 8 ms |
| a rename | 37,000 | 27 µs | 4 ms |
| a health check | 14,500 | 69 µs | 17 ms |
| a keystroke (2,000 typists) | 73,000 | 16 µs | 23 ms |
| resident memory, at the most under that load | 120–160 MB | | |

How far that is from where the day started, each step measured against the one before it on
the same machine: the same backend on Node 22 answered 15,700 dashboards a second and held
350–500 MB under that load; on Bun through its Node compatibility, 23,900 and 123–190 MB; as
Bun's own server, 26,000 and 98–149 MB; with the reads a request repeats kept in memory and the
type-name walk taken off the hot operations, 42,000. A keystroke did not move throughout — its
cost is the protocol's and the document's. A free-tier core is slower than these; measure where
the server runs. Ten thousand editors typing two keystrokes a second all at once ask for 20,000
a second — about a quarter of what one core answers — and a dashboard request every few seconds
from each of them, a few thousand a second more.

A paced run does not measure any of this. A generator asked to send so many requests a second
sees, at a few thousand a second or fewer, mostly the runtime waking its helper threads between
requests: the same request costs ten times more at 100 a second than at 10,000. Throughput is
the measure; "processor time per request" from a paced run is not. An earlier version of this
section put the ceiling at 5,000–6,000 requests a second from such a run — that was the pace
the generator had been set to, not what the server could answer — and quoted a share of a core
for a typing rate: both withdrawn. Connected sessions cost almost nothing; typing and requests
cost. A client that sends faster than the server can answer does not get a queue of bounded
depth, it gets as much waiting as its
own persistence produces; the server refuses what it cannot serve soon (503, `Retry-After: 1`)
once its event loop runs more than `MAX_LAG_MS` (250) behind, so what it does serve stays
fast. Past `MAX_SESSIONS` (50,000) sessions in all, or `SESSIONS_PER_USER` (32) for one
account, a session is refused at the door. Two things
kept a mass disconnect from freezing that loop (it held it for 1.3 s before): a session
leaving is charged to its project, not to every session on the server, and the version a
closing session owes is taken a second later, a few at a time. A session sending more than
200 text updates a second is closed (nobody types that fast; one socket sending without
pause took the whole server from everyone else). A session with more than 8 MiB waiting unsent
— a connection that has stalled — is ended rather than kept in memory for, and resynchronizes
by itself when it returns.

**A shutdown loses nothing typed.** On SIGTERM every session is told to reconnect (1001), what
is still in memory is appended to the documents' logs, and the state is flushed — measured: 40
keystrokes typed and the server stopped at once, 40 kept (before: 0). An uncaught exception
writes everything out and exits with code 1 for the process manager; an unhandled rejection is
logged and the server keeps running. A hard kill (`SIGKILL`) loses what was not yet appended: a
third of a second after a pause, or up to two seconds of a burst that never pauses (measured:
250 keystrokes typed without a pause for 2.5 s, then killed — 182 kept). A power cut can lose
the last few seconds: no write waits for the disk — the database runs WAL with
`synchronous = NORMAL`, and a document's log is one write into a file kept open
(`EDITOR_HISTORY_FSYNC=on` makes each append wait for the disk first). Only a seal, which
replaces a log, waits.

**Guardrails already in place:** tiered rate limiting (per-IP + per-user, with expired bucket pruning),
auth-session revocation (rows don't accumulate), WS heartbeats (30s ping/pong) that kill
zombie sockets, 32 MiB WS `maxPayload` cap, upload size caps, `safeId()` / `resolveSafePath()`
path-traversal guards, `sameOriginPath()` redirect validation, origin-allowlisted CORS,
opt-in WS frame logging (`DEBUG_WS_FRAMES=1`), and mtime-cached static reads.

## 5. Scaling ladder (versatile, but honest about your setup)

The design keeps a clean seam for each step, and nothing in step 0 blocks
step N:

- **Step 0 — one VM, one process (your setup, this repo).** systemd + Caddy +
  SQLite. Backups via `deploy/backup.sh`. This comfortably serves a real
  community.
- **Step 1 — one VM, more traffic:** give the process more memory (`MemoryMax` in the unit,
  `MEMORY_LIMIT` in Compose), keep Caddy static serving, tune SQLite (`busy_timeout`, WAL autocheckpoint). No code
  changes.
- **Step 2 — multiple processes / VMs:** WebSocket rooms are in-memory, so
  multi-process needs sticky routing (Caddy `lb_policy` + cookie) and moving
  room state to Redis pub/sub. The realtime protocol already isolates rooms
  behind `createRealtimeProtocol` — that factory is the adaptation point.
- **Step 3 — many VMs:** SQLite → Postgres. The database surface is two modules:
  `auth/db.ts` (accounts, sessions, the schema and its migrations) and
  `editor/store.ts` (the editor's state: project rows and their side tables,
  invitations, per-user and per-team settings). Swap those, not the codebase.
  (This is also why there is no ORM and no scattered SQL.)

Do **not** pre-build steps 2–3. A single well-tuned VM with backups beats a
distributed system you must keep alive on a free tier.

## 6. OCI free-tier runbook

1. **Shape**: Ampere A1 `VM.Standard.A1.Flex` — 2–4 OCPU, up to 24 GB (free
   tier allows 4 OCPU + 24 GB total). ARM64: Bun publishes linux-arm64 builds;
   the deps here (`yjs`, `tar`, `nodemailer`) are pure JS — no native builds.
2. **Install**: Bun where the unit looks for it — the official installer puts it in
   `~/.bun/bin`; `sudo mv ~/.bun/bin/bun /usr/bin/` (or `npm i -g bun`) — then
   `bun install && bun run build`, `deploy/typst-platform.service` → systemd,
   `deploy/.env.example` → `/srv/typst/deploy/.env`, Caddy from the distro
   repo with `deploy/Caddyfile` (edit `root` path + domain).
3. **Firewall**: open 80/443 in BOTH the OCI Security List *and* `ufw` —
   forgetting the OCI list is the classic first-deploy outage.
4. **Backups**: cron `deploy/backup.sh` (daily, keeps 14). It takes the database
   through SQLite's `VACUUM INTO` — a consistent snapshot of the live database,
   WAL included — verifies it, and tars the file directories beside it. It finds
   the data where the server does (`AUTH_DB`, `TYPST_DATA_DIR`, `AUTH_DATA_DIR`),
   so it works for the container too:
   `docker compose exec typst-app sh deploy/backup.sh /data/backups`.
   Restore with the server stopped: `deploy/restore.sh <backup directory>` (it
   backs up what it replaces first). Try a restore once; an untested backup is a
   hope.
5. **Logs**: `journalctl -u typst-platform -f` (journald caps growth; no log
   files to rotate). In production the backend logs no request and no keystroke
   — tens of thousands of lines a second under load, each a synchronous write —
   and Caddy keeps the access log (`deploy/Caddyfile`). `/health` is readiness:
   it answers 503 when the database does not, and otherwise reports memory, how
   many project documents are in memory, and the load (requests in flight against
   the limit, how many were refused). It is never refused itself, however busy
   the server: it is how Caddy and the container's health check tell a busy
   server from a dead one.
6. **Memory budget** (24 GB): the server measured 93 MB of heap with ten thousand sessions
   open, 154 MB after four reconnect storms, and at most 149 MB under a load that fills a core
   (Node took 350–500 MB there). No heap cap is set — a limit is the operating system's to set
   (`MemoryMax` in the unit) or the container's (`MEMORY_LIMIT`, 1536M by default). SQLite's
   page cache is shared, Caddy ~50 MB — the VM mostly idles; headroom is for conversion bursts.
7. **What the operating system allows** (all set in `deploy/`): ten thousand
   editor sessions are ten thousand open files (`LimitNOFILE` in the unit,
   `nofile` in Compose), and a shutdown that writes everything out is allowed
   its 30 s (`TimeoutStopSec`, `stop_grace_period`). The kernel keeps a queue of
   connections the server has not accepted yet, as long as `net.core.somaxconn` — 4,096 on
   current kernels, and set for the container.
   `sysctl net.core.somaxconn` says what the host allows; raise it in
   `/etc/sysctl.d/` if it is lower, or a restart's burst of reconnects is reset
   before the server sees it. Caddy 2.6 or newer reads `deploy/Caddyfile`: it
   takes the backend's address from `BACKEND_ADDR` (localhost:8070 unless
   Compose sets the service name) and serves static files only where it has
   the built frontend — on the host; in Compose every request goes to the
   backend, which serves them from its image.
8. **Measure before you trust it** — `tools/loadtest/`, with its own README.
   `prod-check.sh` runs the built backend *here* with this deployment's
   settings and checks 54 things about what that changes; `run.sh local` gives
   this machine's numbers under a pace you choose, and `run.sh local --closed`
   and `capacity.sh` its capacity — what it answers when never given more than
   it can take, by request kind; once deployed, `run.sh against https://…` gives the
   server's, through its Caddy, its kernel and its Bun. The seeder writes test
   accounts into that server's database, so it belongs on a server that is
   yours to test, or after a backup (`deploy/backup.sh`).

## 7. Security hardening & remaining backlog

**Completed in the platform audit:**
- `safeId()` and `resolveSafePath()` input/path validation across avatars (`app.ts`, `avatars.ts`, `auth/routes/admin.ts`), file blobs, Yjs docs, and local packages.
- `sameOriginPath()` redirect validation on `/v1/auth/logout` and `/v1/auth/switch-account`.
- Removed unsigned `typst-editor-session` cookie authentication fallback; enforced `disabled = 0` and token expiry on sessions and PATs.
- Locked down `/v1/files/:pid/:fid/yjs`, `/v1/files/:pid/:fid`, `/v1/files/:pid` (`file-create.ts`), `/v1/avatar/:id` mutations, `/v1/data_takeout` (scoped to `reqUserId`), `/v1/projects?convert=true`, `/v1/auth/resend-validation` (no token leak in JSON unless `AUTH_EXPOSE_TOKENS=on`), and per-project GraphQL mutations (`graphql-mutations.ts`).
- Restricted CORS to `isAllowedOrigin()` allowlist (`APP_ORIGIN`, `AUTH_PUBLIC_URL`, `AUTH_CORS_ORIGINS`, same-host, loopback) and scoped `renderOAuthSuccessPage` `postMessage` to `window.location.origin`.
- Sanitized GitLab host in `validateCredentials()` / `gitLabHost()` against SSRF (HTTPS-only + private/metadata IP blocking) and encrypted OAuth `connections` tokens at rest with AES-256-GCM (`encryptSecret`/`decryptSecret` keyed from `AUTH_SECRET`).
- WebSocket `editing/v3`: enforced `MSG.Subscribe` before `MSG.TextUpdate`, 32 MiB `maxPayload`, 30s heartbeat, 60s idle `ydocs` eviction, and opt-in `DEBUG_WS_FRAMES=1` for frame logging.
- Performance & efficiency: non-blocking worker-pool `scrypt` auth (`verifyPasswordAsync`/`authenticateAsync`), `db.prepareCached()` on session/token hot paths, SQL-based `pruneSessions()` throttled to 5-minute intervals, module-scoped bounded `blobShaCache` (500 entries) in `history.ts`, `mtimeMs`-cached `readSpaShell()`, coalesced async atomic `persistState()` with graceful `flushState()` on shutdown, and bulk email lookup in admin users list.
- Removed duplicate legacy admin router (`auth/routes/admin.ts`, ~1,550 lines) by consolidating all admin endpoints into `modules/admin/admin.routes.ts`, removed shadowed `/api/*` handlers in `auth/routes/auth.ts` and `auth/routes/me.ts`, deleted dead `editor/routes/yjs-http.ts`, and decoupled `@typst/frontend` from `@typst/backend`.
- Extracted `/oauth/authorize`, `/oauth/start`, and `/oauth/callback` out of `editor/engine.ts` (~450 lines) into `editor/routes/oauth-callback.ts`, removed empty `src/admin/` and `frontend/src/preview/` directories, and added `frontend/src/lib/graphql.ts`.
- Deployment: a non-root user + `pandoc` in Dockerfile, internal-only backend port in `docker-compose.yml`, tightened systemd `ReadWritePaths`, and portable `backup.sh`.

**Since that audit** (each measured with `tools/loadtest`):
- **A request reads nothing it read a moment ago** (section 4): the session, the user, a team membership and
  the identity versions are kept in memory, exactly, for as long as the database layer has seen no write to
  their table. Statements a request: a dashboard 4.2 → 0.2, a project page 1.2 → 0.5.
- **The hot operations' answers are not walked for type names they already have** (section 4), under an
  audit that can fail: `GRAPHQL_TYPENAMES_AUDIT=1`, on in the fuzzer and the kit, and on for a server's
  first hundred answers anyway.
- The two together, closed loop: dashboards 26,000 → **42,000 a second**, project pages 17,200 →
  **34,000**, renames 24,500 → **37,300**; a project page's median latency 15 → 7.5 ms.
- **The server is Bun's own** (`Bun.serve`): HTTP is parsed and answered by the runtime, and an editor's
  WebSocket is the runtime's — framed, pinged and reaped by it, no `ws` library and no `node:http` between.
  Against the same backend served through `@hono/node-server`: dashboards +9%,
  renames +13%, latency medians a millisecond lower, a session 4 KB smaller (ten thousand of them: heap
  118 → 93 MB; after four reconnect storms 290 → 154 MB), 40,000 reconnects with none refused where the
  other refused 7. Typing throughput did not move — a keystroke's cost is the protocol's, not the socket's.
- **No file is compressed while a request waits**: the big files of the frontend's build get their gzip
  once, at start, and are streamed as it; the small ones are kept in memory, within a budget of bytes.
  (Before, a first request for the 27.7 MB compiler held the server for 200–320 ms, whenever it had fallen
  out of a 200-entry cache.) Measured: that request now costs the others 1 ms.
- **One persisted form per document** — its history log, appended to off the event loop, with the `.yjs`
  snapshot taken in once at startup and never written again (section 4). A history mirror is let go of
  when idle, and the version a closing session owes is captured a second later, a few at a time.
- **A refresh reaches only the sessions that have the affected project open**, not every session on the
  server: a rename's handler 408 → 163 µs, and 60,000 renames 24.5 → 10.4 CPU-seconds.
- **Deleting a project is one function** (`eraseProjects`: by its owner, by an administrator, with an
  account, or in a purge) — documents, seeds, thumbnails, blobs, version rows and the history. Before,
  a seed's path was built wrongly on one of those paths and the history was left behind.
- **A file's seed is sent as text.** It was the raw bytes of the seed file, which JSON made into an
  object — and the editor, finding a document empty, inserted that object into it: a character that is
  not one, at the start of every blank document.
- **The keystroke path**: a frame's head is parsed once; a keystroke's client id is read from its
  update's head rather than parsed out of the update; the history log is written by one sweep instead of
  a timer per keystroke. The keystroke's handler: 22.8 → 18.5 µs on Bun, 34.7 → 32.5 µs on Node. The
  whole of history, flushes included, costs about 3 µs of a keystroke's 27 on Bun — the ceiling of
  anything history-related; making the mirror's apply lazy was measured twice and gained nothing.
- **The private-package index is kept in memory.** It was read from the disk and parsed on every dashboard and
  project view — once for each project shown — and it showed: `readFileSync` at 4% of a saturated Node core
  in `capacity.sh --profile`'s recording. The editor's service and the admin's routes now read and write it
  through one pair of accessors. Project pages +6% and renames +9% on Node.
- **The load kit measures capacity in the closed loop** (`capacity.sh`, `run.sh --closed`, and `--profile` for
  where the processor time went), and checks its own fixes with probes that fail on the old code
  (`refresh-check.mjs`, `erase-check.mjs`).
- **Answers are copied only where they must change** (a GraphQL answer gets its type names in place),
  and one middleware sets the CORS and security headers before the handler — the same nine headers as
  before on every origin. The backend compresses only what it answers directly; behind Caddy, Caddy does.
- **Nothing in the backend is shaped for Node any more.** Every route is a typed Hono router under the
  same conventions — `editor/http/` for the editor's, tables of routes for the account's: a handler reads
  the request off the context and returns its answer; one middleware sets the CORS and security headers;
  one error handler answers every refusal as JSON that is never cached. The bridge that showed each
  `Request` to the first handlers in Node's shape (`common/adapter.ts`) is gone, with the dispatcher, the
  old account router's log line for every request, and what only they used (`editor/routes/`, which the
  audit's list above names). SQLite is read through `bun:sqlite` itself, `tsx` is not a dependency (the
  dev script is `bun --watch`), and the backup and restore scripts run on the server's runtime. Verified
  against two scenarios recorded from the build before the change (226 steps, byte for byte); capacity
  as above, unchanged; lint 260 errors → 0. What the audit's list names `db.prepareCached()` and
  `readSpaShell()` no longer exists: every `db.prepare()` is the cached lookup, and the backend no
  longer injects the app's shell.
- **A request gets what its caller may, and no more.** Access is decided in one place and every
  route, resolver and socket asks it; a GraphQL operation declares its target instead of the
  dispatcher inferring it from names. Found and closed, each with a check in
  `tools/loadtest/access-check.mjs` that fails on the build before (22 of its 26 do): a request
  naming one project to be checked and another to be changed (a rename, a planted file, a comment);
  an operation the dispatcher could not place, and so ran unchecked (a stranger's file turned to
  editable text); a write-only member deleting the project or making a share link; a read link
  handing its holder the write link; a file replaced although the project did not hold it; bytes
  that are not UTF-8 stored as text; a thumbnail, or a project's shared packages, changed by anyone;
  a copy made into someone else's workspace; a password set over one that exists; a package taken
  back through another project. Two things work that did not: an invited member can accept their
  invitation (the old dispatcher refused the very person invited), and a share link is made for a
  project that never had the field.
- **A private package's name is its owner's to give.** The compiler's registry (`data/packages/index.json`,
  the `@local/` namespace) was one flat namespace for the whole installation: the first project to publish
  `astro-blog` took the name from everyone, the tarball sat at `local/astro-blog-0.1.0.tar.gz` whoever
  owned it, and the index and the tarballs were handed to whoever asked. Now a release is keyed by owner
  and name and written under `local/<owner>/`; the index (`?context=<project>`) and the tarballs say only
  what that project may compile with — its own, its owner's, those the owner shared with it — or, with no
  project in view, the signed-in user's own and their teams'; to nobody signed in, nothing. Releases
  published before are read where they lie, for their entry alone. The editor's compiler names its
  project and keeps fetched tarballs per owner. Thirteen checks in `access-check.mjs` (two owners, one
  name; a take-back that leaves the other owner's files), eight unit tests. `prod-check.sh` runs 95 checks.
- **The takeout loses nothing on the way out, and what comes back is what went out.** Two faults, found by
  taking an account out on a copy, bringing it back and taking it out again. A file nobody had opened yet
  — brought in by an upload or an import — has its text as a *seed* the editor inserts on first open, and the
  takeout read the document alone: on the account it was tested with, 37 files in 36 projects (544 KB) would
  have gone out empty. And the archive's paths were the project's name, so two projects called the same
  (eleven were "Untitled document") wrote over each other's files inside the zip. Now the takeout reads a
  file as the editor does (document, else seed), every project has its own archive directory recorded in
  the manifest (older archives still import), and `createZip` refuses two entries of one name. Verified: a
  61-project account round-trips 112 files byte for byte; two probes in `access-check.mjs` keep it so.
- **Sharing is wired end to end, and Settings says what is true.** Share links existed in the backend
  (made and taken back by `EditProject`, honoured by every route) but nothing made them, nothing opened
  them, and the app asked every visitor to sign in. Now the Share dialog makes a link per level and
  copies it; a link for viewing opens the preview for anyone who holds it — the one thing a caller
  without a session may read, judged by the access service, which grants nobody anything without one
  (`/preview/` now serves the app); review and edit links are for signed-in users, as the editor has
  no anonymous mode. `/api/user/quotas` answered `storageUsed: 0, activeProjects: 1` to everyone; it
  now reports what the quota service measures for the limits themselves. The Settings page can bring
  a takeout back in. The comment composer is a tooltip at the text, like the comment viewer, not a
  card in the side panel. Modals render through a portal: the manifest panel's delete dialog was cut
  off by its panel's layout containment. Four probes; `prod-check.sh` runs 104 checks.
- **The Share dialog manages the project.** In typst.app's shape: a link per level, made and taken
  back in place; invitations by email with Read / Review / Write; the owner's private packages the
  collaborators may use here; and the members — the owner, each member's access as a picker, each
  pending invitation with its ×. Two operations were missing and are added, manage-only and probed:
  `UpdateProjectMember` (what a member may do) and `DeleteProjectInvitation` (an invitation taken
  back is marked revoked, kept, and can no longer be accepted). The loading screen shows for a
  project's first load only — a refresh used to unmount the dialog over the editor. Messages
  (toasts) layer above dialogs.
- **"Customize template" is typst.app's template creator, transcribed.** In the app it is the project
  wizard's `create` mode: a document configuration — title layout, authors and what to show for each,
  abstract and table of contents, paper, margins, columns, page numbers, paragraph spacing,
  justification, hyphenation, language, font, heading numbering, run-in subheadings — from which two
  Typst files are generated, `template.typ` (the `project` function) and `main.typ` (the content),
  and a project is made from them. Ours had a look-alike with a generator of its own. Now the
  generator is the app's, in `template-creator/generator.ts`, with two faults of the app's not carried:
  no authors made `authors: ( , )`, and its `outline(indent: true)` is not Typst 0.15. A test compiles
  every combination the creator offers with the `typst` CLI where one is installed.
- **A listing weighs what its distinct values weigh.** The owner, the access and the folder of a
  project were parsed afresh for every project; on a world of 2.5 million projects that was 34.6
  million cells, and a young collection — one a second under load — paused the server for 167 ms
  at the median (section 4). They are shared per distinct text and frozen; the same load, in
  production logging: 291–703 sessions refused → none, acknowledgement p99 310–588 ms →
  73–174 ms, holds of 700–800 ms → none over 400 ms once the server is up. `/health` counts the
  documents in memory instead of walking the list; the reconcile's ten-minute scan pages over the
  primary key's index instead of the table's pages. The load kit runs the server with
  `NODE_ENV=production` unless `--env` says otherwise — in development it writes a line per
  keystroke, synchronously, and a run measured the logging — and files a hold by the phase it was
  mostly in, so a server's block of a start is "before the load", not among the sessions.
- **A test run cannot reach the real database, from any directory.** The suite takes a scratch database from
  vitest's configuration; a run started in `packages/backend` found none, and a test's clean-up emptied
  `data/auth.db` of its projects (Dec 1; rebuilt from `project.json.migrated` and the file's free pages,
  verified column for column against 83 recovered rows). Now `packages/backend/vitest.config.ts` gives the
  same scratch database as the root's, and `auth/config.ts` refuses a vitest run that was given none.
- **Lint: 251 findings → 92.** Type-only imports, optional chains, comma operators, `isNaN`, untyped
  `let`s and unused names are resolved. The 92 that remain are React hook dependencies in the
  frontend — effects that do not list what they read, or list something they do not — left visible
  on purpose: each changes when an effect re-runs, and wants the editor running to be fixed.

**Remaining backlog:**
1. **Error-code audit**: verify any remaining `/v1/*` routes return `SIGNIN_NEEDED` (vs `UNAUTHENTICATED`) where the client bundle expects `MISSING_AUTH_ERROR_CODES`.
2. **Docker Compose, end to end**: `deploy/Caddyfile` takes the backend's address from
   `BACKEND_ADDR` (Compose sets `typst-app:8070`; on the host it is localhost) and sends every
   request to the backend where it has no built frontend — but the Compose path could not be
   started on the machine this was written on (no container runtime there): run it once, and
   `tools/loadtest/prod-check.sh` against it, before relying on it.
3. Optional: extract `engine.ts`'s remaining core (projects/teams/folders)
   into `src/projects/` the same way graphql/realtime/packages already moved.
