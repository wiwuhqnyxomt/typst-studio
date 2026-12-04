/* @ts-self-types="./typst_fleet_core.d.ts" */

/**
 * Canonical in-wasm wake path (typst.app's acceptor calls these on its
 * own instance after writing the answer; the POC's JS acceptor uses
 * `Atomics.notify` directly, which is the same futex operation).
 *
 * # Safety
 * `slot` must be below [`SLOT_COUNT`]; exports are raw ABI.
 * @param {number} slot
 * @returns {number}
 */
export function accept(slot) {
    const ret = wasm.accept(slot);
    return ret >>> 0;
}

/**
 * See [`accept`]: the slot holds part of a larger answer and more of it
 * follows ([`STATE_CHUNK`]). The acceptor waits for the slot to return
 * to [`STATE_QUERY`] before writing the next part.
 *
 * # Safety
 * `slot` must be below [`SLOT_COUNT`]; exports are raw ABI.
 * @param {number} slot
 * @returns {number}
 */
export function acceptChunk(slot) {
    const ret = wasm.acceptChunk(slot);
    return ret >>> 0;
}

/**
 * See [`accept`].
 *
 * # Safety
 * `slot` must be below [`SLOT_COUNT`]; exports are raw ABI.
 * @param {number} slot
 * @returns {number}
 */
export function acceptError(slot) {
    const ret = wasm.acceptError(slot);
    return ret >>> 0;
}

/**
 * Adopts the slot arena another instance of this module allocated (same
 * shared memory, same layout). Rayon helper instances are created by
 * wasm-bindgen-rayon over the engine worker's shared memory: without
 * adoption each helper would allocate its own arena, publish queries
 * the binder never sees, and park forever. The host passes the base it
 * received via [`channel_layout`].
 * @param {number} base
 */
export function channel_adopt(base) {
    wasm.channel_adopt(base);
}

/**
 * Memory layout of the slot array, consumed by the JS binder and the
 * acceptor so both sides index the shared bytes identically. Calling
 * this forces the single runtime allocation of the slots.
 * @returns {string}
 */
export function channel_layout() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.channel_layout();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * Exports binary bytes (pdf/png/svg) from a state's cached layout; the
 * JSON `request` picks the format (`export-pdf`/`export-png`/
 * `export-svg`). Never recompiles — run the `compile` op first.
 * @param {number} state
 * @param {string} request
 * @returns {Uint8Array}
 */
export function exportBytes(state, request) {
    const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.exportBytes(state, ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * Per-instance startup: capture panic text into [`PANIC_BUF`].
 */
export function fleet_start() {
    wasm.fleet_start();
}

/**
 * Dispatches one request for a state and returns the JSON response.
 *
 * Runs synchronously on the calling thread: a compile parks on futexes
 * only for what the mirror lacks. An unknown state is an error; a
 * malformed request is answered as a `crashed` error object.
 * @param {number} state
 * @param {string} request
 * @returns {string}
 */
export function handle(state, request) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(request, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.handle(state, ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * The most recent panic message (empty if none occurred).
 * @returns {string}
 */
export function last_panic() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.last_panic();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * Exports every requested page as PNG bytes in ONE call, rendering
 * pages in parallel on the borrowed render pool.
 *
 * `pages` holds the same 1-based page numbers the per-page `export-png`
 * op takes (0 = first page). Returns a flat buffer: `u32` count, then
 * count x {page u32, offset u32, len u32} (offsets into the payload
 * that follows, in request order). Any failing page fails the whole
 * call with that page's exact error — matching the sequential
 * per-page loop's fail-fast semantics.
 * @param {number} state
 * @param {Uint32Array} pages
 * @param {number} ppi
 * @returns {Uint8Array}
 */
export function renderPagesBatch(state, pages, ppi) {
    const ptr0 = passArray32ToWasm0(pages, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.renderPagesBatch(state, ptr0, len0, ppi);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v2;
}

/**
 * Renders one page of the state's cached layout into raw RGBA prefixed
 * by a 24-byte header: magic `TPR1`, width u32, height u32, page number
 * u32 (1-based), document hash u64 — all little-endian. Never recompiles.
 * @param {number} state
 * @param {number} index
 * @param {number} ppi
 * @returns {Uint8Array}
 */
export function render_page(state, index, ppi) {
    const ret = wasm.render_page(state, index, ppi);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    return v1;
}

/**
 * Releases parked pool workers back to their JS message loop. The
 * batch itself releases on completion; this export is the JS-side
 * safety net for error paths where the batch op never ran.
 */
export function render_pool_release() {
    wasm.render_pool_release();
}

/**
 * The entry a borrowed worker runs: parks until a batch publishes a
 * wave, claims pages off the counter, renders them, and hands the PNG
 * bytes back through its job slot. Returns — back to the worker's JS
 * message loop — once a batch releases the pool.
 */
export function render_pool_worker() {
    wasm.render_pool_worker();
}

/**
 * Stages text for the next request [`handle`] runs on this engine, as
 * the UTF-8 bytes the host already holds, and returns the index the
 * request refers to it by — `{"staged": i}` in place of a `sync` entry's
 * `text` or of the op's `doc`. The request takes what it refers to;
 * the rest is dropped with it.
 * @param {Uint8Array} bytes
 * @returns {number}
 */
export function stage_text(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.stage_text(ptr0, len0);
    return ret >>> 0;
}

/**
 * Registers font bytes with a state (the host's lazy-font retry path for
 * families missing from the scan); returns the total font count.
 * @param {number} state
 * @param {Uint8Array} data
 * @returns {number}
 */
export function state_add_font(state, data) {
    const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.state_add_font(state, ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] >>> 0;
}

/**
 * Drops one compiler state.
 * @param {number} state
 */
export function state_drop(state) {
    wasm.state_drop(state);
}

/**
 * Creates one compiler state from the boot config and returns its id.
 * @param {string} config
 * @returns {number}
 */
export function state_new(config) {
    const ptr0 = passStringToWasm0(config, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.state_new(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] >>> 0;
}
function __wbg_get_imports(memory) {
    const import0 = {
        __proto__: null,
        __wbg_Error_bce6d499ff0a4aff: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_now_ebe191e9c18fdfbc: function() {
            const ret = Date.now();
            return ret;
        },
        __wbg_postMessage_00df853ee316e4df: function(arg0) {
            globalThis.postMessage(arg0);
        },
        __wbindgen_cast_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            const offset = table.grow(4);
            table.set(0, undefined);
            table.set(offset + 0, undefined);
            table.set(offset + 1, null);
            table.set(offset + 2, true);
            table.set(offset + 3, false);
        },
        memory: memory || new WebAssembly.Memory({initial:139,maximum:65536,shared:true}),
    };
    return {
        __proto__: null,
        "./typst_fleet_core_bg.js": import0,
    };
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.buffer !== wasm.memory.buffer) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.buffer !== wasm.memory.buffer) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = (typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }) : undefined);
if (cachedTextDecoder) cachedTextDecoder.decode();

const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().slice(ptr, ptr + len));
}

const cachedTextEncoder = (typeof TextEncoder !== 'undefined' ? new TextEncoder() : undefined);

if (cachedTextEncoder) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module, thread_stack_size) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    if (typeof thread_stack_size !== 'undefined' && (typeof thread_stack_size !== 'number' || thread_stack_size === 0 || thread_stack_size % 65536 !== 0)) {
        throw new Error('invalid stack size');
    }

    wasm.__wbindgen_start(thread_stack_size);
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = module.ok && expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module, memory) {
    if (wasm !== undefined) return wasm;

    let thread_stack_size
    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module, memory, thread_stack_size} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports(memory);
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module, thread_stack_size);
}

async function __wbg_init(module_or_path, memory) {
    if (wasm !== undefined) return wasm;

    let thread_stack_size
    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path, memory, thread_stack_size} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('typst_fleet_core_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports(memory);

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module, thread_stack_size);
}

export { initSync, __wbg_init as default };
