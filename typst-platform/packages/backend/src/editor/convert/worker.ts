/**
 * Conversion worker: one `convertToTypst` call per message.
 * Runs entirely in its own thread, so pandoc's spawnSync and the heavy
 * parsing/serialization work never block the server's event loop.
 */
import { parentPort } from 'node:worker_threads';
import { convertToTypst, ConversionError } from './index.js';

if (!parentPort) {
  throw new Error('Worker must be executed as a worker thread with parentPort.');
}

parentPort.on('message', ({ buffer, fileName }: { buffer: Buffer | Uint8Array; fileName: string }) => {
  try {
    const result = convertToTypst(Buffer.from(buffer), fileName);
    parentPort!.postMessage({
      ok: true,
      result: {
        text: result.text,
        assets: result.assets,
        engine: result.engine,
        note: result.note ?? null,
      },
    });
  } catch (e: any) {
    parentPort!.postMessage({
      ok: false,
      message: e?.message || 'conversion failed',
      code: e?.code || null,
      conversionError: e instanceof ConversionError,
    });
  }
});
