/**
 * Worker pool for document conversion.
 *
 * `convertToTypst` shells out to pandoc (`spawnSync`) and can take tens of
 * seconds for large files. Running that on the main event loop froze every
 * other connection (WS keepalives included) for the duration. Conversions now
 * run on worker threads with a bounded queue, so simultaneous connections stay
 * responsive no matter how big the upload is.
 */
import { Worker } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = fs.existsSync(path.join(HERE, 'worker.js'))
  ? path.join(HERE, 'worker.js')
  : path.join(HERE, 'worker.js');

const POOL_SIZE = Math.max(1, Math.min(4, Number(process.env.CONVERT_WORKERS) || os.availableParallelism() - 1 || 1));
const QUEUE_CAP = Number(process.env.CONVERT_QUEUE_CAP || 16);
const JOB_TIMEOUT_MS = Number(process.env.CONVERT_TIMEOUT_MS || 120_000);

export interface ConversionAsset {
  name: string;
  data: Buffer;
}

export interface ConversionResult {
  text: string;
  assets: ConversionAsset[];
  engine: 'pandoc' | 'builtin';
  note: string | null;
}

interface ConversionJob {
  buffer: Buffer;
  fileName: string;
  resolve: (result: ConversionResult) => void;
  reject: (err: Error & { code?: string; conversionError?: boolean; status?: number }) => void;
  timer?: NodeJS.Timeout;
}

const idle: Worker[] = [];        // ready workers
const queue: ConversionJob[] = [];       // { buffer, fileName, resolve, reject, timer }
let live = 0;           // spawned workers (idle + busy)

export class ConversionBusyError extends Error {
  code = 'FILE_CONVERSION_BUSY';
  status = 503;

  constructor() {
    super('Too many conversions are running right now. Please try again shortly.');
  }
}

function spawnWorker(): void {
  live++;
  const worker = new Worker(WORKER_PATH);
  worker.unref(); // never keep the process alive just for pool capacity
  idle.push(worker);
}

function destroy(worker: Worker): void {
  live--;
  try { worker.terminate(); } catch { /* already dead */ }
}

function pump(): void {
  while (queue.length && idle.length) {
    const job = queue.shift()!;
    const worker = idle.pop()!;
    const timer = setTimeout(() => {
      // pandoc hung: kill the worker and fail this job only
      destroy(worker);
      job.reject(new Error('conversion timed out'));
      pump();
    }, JOB_TIMEOUT_MS);

    const onMessage = (msg: any) => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      idle.push(worker);
      if (msg.ok) {
        job.resolve(msg.result);
      } else {
        const err: Error & { code?: string; conversionError?: boolean } = new Error(msg.message || 'conversion failed');
        err.code = msg.code || 'FILE_CONVERSION_FAILED';
        // mirrors ConversionError across the thread boundary (for 415 mapping)
        err.conversionError = Boolean(msg.conversionError);
        job.reject(err);
      }
      pump();
    };

    const onError = (err: any) => {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      destroy(worker);
      job.reject(new Error(msg0(err)));
      if (live < POOL_SIZE) spawnWorker();
      pump();
    };

    const msg0 = (e: any) => e?.message || 'conversion worker crashed';
    worker.once('message', onMessage);
    worker.once('error', onError);

    try {
      worker.postMessage({ buffer: job.buffer, fileName: job.fileName });
    } catch (e: any) {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      idle.push(worker);
      job.reject(new Error(`conversion could not be queued: ${e.message}`));
    }
  }
}

/**
 * Convert on a worker thread. `buffer` is copied and handed to the worker (the
 * caller keeps its buffer). Resolves with the same `{ text, assets, engine,
 * note }` shape as the synchronous `convertToTypst`, and throws the same
 * ConversionError codes (via `err.code` + `err.conversionError`).
 */
export function runConversion(buffer: Buffer | Uint8Array, fileName: string): Promise<ConversionResult> {
  if (queue.length >= QUEUE_CAP) return Promise.reject(new ConversionBusyError());
  const copy = Buffer.from(buffer); // caller keeps its buffer; transfer the copy
  return new Promise<ConversionResult>((resolve, reject) => {
    queue.push({ buffer: copy, fileName, resolve, reject });
    while (idle.length === 0 && live < POOL_SIZE) spawnWorker();
    pump();
  });
}
