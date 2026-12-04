# Typst Studio

A collaborative, browser-based Typst editor and full-stack workspace powered by the multi-version **`typst-fleet`** shared-memory WebAssembly engine (**Typst `0.10.0` – `0.15.1`**).

> Main project lives in [`typst-platform/`](typst-platform/README.md), with [`typst-fleet`](https://github.com/wiwuhqnyxomt/typst-fleet) linked as a git submodule at [`typst-platform/typst-fleet`](typst-platform/typst-fleet).

---

## Screenshots

| Dashboard | Live Editor & Preview | Multi-Version Compiler (`0.10.0` – `0.15.1`) |
|---|---|---|
| ![Dashboard](typst-platform/docs/screenshots/dashboard.png) | ![Editor](typst-platform/docs/screenshots/editor.png) | ![Compiler Versions](typst-platform/docs/screenshots/compiler-versions.png) |

---

## Quick Start

```sh
git clone --recursive https://github.com/wiwuhqnyxomt/typst-studio.git
cd typst-studio/typst-platform
bun install
bun run dev
```

Open `http://localhost:3000` in your browser.

For full installation, testing, deployment, and WASM rebuild instructions, see **[typst-platform/README.md](typst-platform/README.md)**.
