// Entry bootstrap: constructed before the rest of the module graph so the
// wasm fetch/compile and worker bootstrap overlap with everything else the
// app does during boot (session, graphql, CodeMirror setup). Imported FIRST
// from main.tsx — rollup preserves module evaluation order, so this body runs
// ahead of React/App/CodeMirror module initialization.
//
// The imports here must stay dependency-light: in dev, a deep import would
// make the browser resolve the whole React/CodeMirror graph BEFORE this body
// runs, serializing the boot again. projectPrefetch.ts is deliberately tiny.
import { bootSharedCompiler } from './editor/TypstWasmCompiler.js';
import { startProjectPrefetch } from './editor/projectPrefetch.js';

// The core is an app-lifetime singleton (GT parity): boot it now; every
// EditorView mount adopts this same instance. Warming fonts/packages right
// after boot puts their transfer + core-side parse on the op chain ahead of
// everything else (loadProject's own warm becomes a no-op).
const compiler = bootSharedCompiler();
performance.mark('typst:app-boot');
void compiler.warmResources();

// Start the project files query and the main file's yjs fetch at eval time —
// the two network hops the first compile serially waits on. EditorView adopts
// these in-flight promises instead of starting its own after mount.
startProjectPrefetch();
