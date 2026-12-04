import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as Y from 'yjs';

/**
 * Modern transactional filesystem & Yjs document persistence service.
 * Guarantees atomic file updates (write-to-temp then rename) to prevent
 * corruption during sudden terminations, and provides document compaction.
 */
export class StorageService {
  private inFlightWrites = new Map<string, Promise<void>>();

  static async atomicWrite(targetPath: string, data: Buffer | Uint8Array | string): Promise<void> {
    return storage.atomicWrite(targetPath, data);
  }

  /**
   * Atomically writes data to disk by writing to a temporary file first,
   * then atomically renaming it to the destination path.
   */
  async atomicWrite(targetPath: string, data: Buffer | Uint8Array | string): Promise<void> {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      await fs.promises.mkdir(dir, { recursive: true });
    }

    const previous = this.inFlightWrites.get(targetPath) ?? Promise.resolve();
    const current = previous
      .catch(() => {})
      .then(async () => {
        const tempPath = `${targetPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        await fs.promises.writeFile(tempPath, data);
        await fs.promises.rename(tempPath, targetPath);
      })
      .finally(() => {
        if (this.inFlightWrites.get(targetPath) === current) {
          this.inFlightWrites.delete(targetPath);
        }
      });

    this.inFlightWrites.set(targetPath, current);
    return current;
  }

  /**
   * Generates a fast SHA-256 fingerprint for live Yjs document state vectors.
   * Used for cheap 304 Not Modified HTTP cache validation without decoding full text.
   */
  computeStateSignature(doc: Y.Doc): string {
    const sv = Y.encodeStateVector(doc);
    return crypto.createHash('sha256').update(sv).digest('hex').slice(0, 32);
  }
}

export const storage = new StorageService();
