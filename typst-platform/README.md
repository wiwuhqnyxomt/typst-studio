# Typst Studio (`typst-platform`)

A collaborative, browser-based Typst editor and full-stack workspace powered by the multi-version **`typst-fleet`** shared-memory WebAssembly engine (**Typst `0.10.0` – `0.15.1`**).

---

## Screenshots

### Workspace Dashboard
![Workspace Dashboard](docs/screenshots/dashboard.png)

### Live Editor & Preview
![Live Editor and Preview](docs/screenshots/editor.png)

### Multi-Version Compiler Selector (`0.10.0` – `0.15.1`)
![Multi-Version Compiler Selector](docs/screenshots/compiler-versions.png)

---

## Features

- **11 Typst Compiler Versions in WebAssembly (`0.10.0` – `0.15.1`)**: Switch compiler versions per project without leaving the browser.
- **Shared-Memory WASM Fleet (`typst-fleet`)**: Synchronous compilation inside dedicated Web Workers with futex-based host queries for files, packages, fonts, and clock, plus parallel PNG batch rendering (`renderpool`).
- **Rich CodeMirror 6 Editor**: Syntax highlighting, autocomplete, hover tooltips, go-to-definition, click/cursor sync with the preview, and live diagnostics.
- **Built-in Spellchecker**: Background Hunspell dictionary worker (`spell.worker.ts`) combined with core syntax-aware tokenization.
- **Lazy Remote Fonts & Packages**: Automatic on-demand fetching for non-embedded fonts (`IBM Plex Mono`, `Lato`, `Inter`, `Libertinus Serif`, `New Computer Modern`, etc.) and `@preview` / local packages.
- **Export & Preview Modes**: Live paged canvas preview, HTML preview (`Typst >= 0.13.0`), and PDF / PNG / SVG export.
- **Real-Time Collaboration & History**: Yjs WebSocket collaboration, version history snapshots, comments, and team/workspace management.
- **Dual Backends**:
  - `packages/backend`: Bun HTTP / GraphQL / WebSocket server
  - `packages/backend-rs`: Rust (`axum` + `sqlx` + `yrs`) backend service

---

## Repository Layout

```text
typst-platform/
├── packages/
│   ├── frontend/          # React + Vite + CodeMirror 6 editor & tw-fleet WASM assets
│   ├── backend/           # Bun HTTP / GraphQL / WebSocket server
│   ├── backend-rs/        # Rust backend (axum + sqlx + yrs)
│   └── shared/            # Shared TypeScript types
├── typst-fleet/           # Git submodule: multi-version Rust WASM compiler fleet
├── docs/                  # Architecture docs & screenshots
├── deploy/                # Docker, Caddy, systemd, and backup/restore scripts
└── tools/                 # Load-testing and verification scripts
```

---

## Installation Guide

### Prerequisites

- **Bun** `>= 1.1` (for frontend, backend, tests, and workspace scripts)
- **Git** (with submodule support)
- *(Optional — only if rebuilding WASM cores from source)*:
  - Rust `nightly` toolchain with `rust-src` and `wasm32-unknown-unknown` target
  - `wasm-bindgen-cli` (`0.2.121`), `binaryen` (`wasm-opt`), and `wasm-tools`
- *(Optional — only if running `packages/backend-rs`)*: Rust `stable` toolchain

### 1. Clone with Submodules

```sh
git clone --recursive https://github.com/wiwuhqnyxomt/typst-studio.git
cd typst-studio/typst-platform
```

If you already cloned without `--recursive`:

```sh
git submodule update --init --recursive
```

### 2. Install Dependencies

```sh
bun install
```

### 3. Run in Development

```sh
bun run dev
```

This starts both `@typst/backend` and `@typst/frontend` (Vite dev server at `http://localhost:3000` with `COOP`/`COEP` headers enabled for `SharedArrayBuffer`).

### 4. Production Build

```sh
bun run build
```

---

## Testing & Verification

```sh
bun run lint        # Biome lint across packages/*/src
bun run typecheck   # TypeScript check on backend
bun run test        # Workspace unit/integration tests + Vitest (17 files, 109 tests)
bun run verify      # lint + typecheck + test
```

### Real-Browser E2E Suite

With the app running at `http://localhost:3000`:

```sh
bun run test:e2e
```

This launches headless Chromium via Playwright to verify:
- Boot & canvas rendering across all **11** Typst WASM versions (`0.15.1` down to `0.10.0`)
- Error diagnostics surfacing & recovery without worker crashes
- Spellchecker highlighting and lazy remote font fetching across all 6 compiler series

---

## Rebuilding `typst-fleet` WASM Cores

Prebuilt WASM/JS cores for all 11 versions live in `packages/frontend/public/assets/tw-fleet/`.
To rebuild them from the `typst-fleet` submodule:

```sh
bun run build:fleet
```

Or build a single version:

```sh
make -C typst-fleet core VERSION=0.14.2
make -C typst-fleet deploy-platform PLATFORM=$(pwd)
```

---

## Documentation

- [Server & Production Setup Guide](docs/DEPLOYMENT.md) — environment config, SQLite/PostgreSQL, Redis, Docker Compose, Caddy, systemd, and Kubernetes
- [Platform Architecture](docs/ARCHITECTURE.md)
- [Multi-Version Typst Support (`0.10.0` – `0.15.1`)](https://github.com/wiwuhqnyxomt/typst-fleet/blob/main/docs/MULTI_VERSION.md)
- [Frontend <-> `typst-fleet` Integration Guide](https://github.com/wiwuhqnyxomt/typst-fleet/blob/main/docs/INTEGRATION.md)
- [Deployment Configs](deploy/)
