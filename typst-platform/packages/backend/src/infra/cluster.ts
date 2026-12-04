import { randomUUID } from 'node:crypto';

export type BackendHealth = 'ok' | 'disabled' | `error: ${string}`;

export interface ClusterStatus {
  instanceId: string;
  postgres: BackendHealth;
  redis: BackendHealth;
}

export type RemoteYjsHandler = (pid: string, fid: string, update: Uint8Array) => void;

const YJS_CHANNEL = 'typst:yjs';

const instanceId = process.env.POD_NAME || process.env.HOSTNAME || randomUUID();

let pgClient: any = null;
let redisPub: any = null;
let redisSub: any = null;
let initialized = false;
const remoteHandlers = new Set<RemoteYjsHandler>();

function isPostgresUrl(url: string | undefined): url is string {
  return typeof url === 'string' && /^postgres(ql)?:\/\//i.test(url.trim());
}

function isRedisUrl(url: string | undefined): url is string {
  return typeof url === 'string' && /^rediss?:\/\//i.test(url.trim());
}

export function getInstanceId(): string {
  return instanceId;
}

export function onRemoteYjsUpdate(handler: RemoteYjsHandler): () => void {
  remoteHandlers.add(handler);
  return () => remoteHandlers.delete(handler);
}

export async function initCluster(): Promise<ClusterStatus> {
  if (initialized) return pingCluster();
  initialized = true;

  const databaseUrl = process.env.DATABASE_URL?.trim();
  const redisUrl = process.env.REDIS_URL?.trim();

  if (isPostgresUrl(databaseUrl)) {
    try {
      const SqlCtor = (Bun as any).SQL;
      pgClient = new SqlCtor(databaseUrl);
      await pgClient`SELECT 1`;
      console.log(`[cluster] PostgreSQL connected (instance=${instanceId})`);
    } catch (e: any) {
      console.warn(`[cluster] PostgreSQL connection failed: ${e?.message ?? e}`);
    }
  }

  if (isRedisUrl(redisUrl)) {
    try {
      const RedisCtor = (Bun as any).RedisClient;
      redisPub = new RedisCtor(redisUrl);
      await redisPub.connect();
      redisSub = await redisPub.duplicate();
      await redisSub.connect();
      await redisSub.subscribe(YJS_CHANNEL, (message: string) => {
        try {
          const parsed = JSON.parse(message) as {
            origin?: string;
            pid?: string;
            fid?: string;
            data?: string;
          };
          if (!parsed || parsed.origin === instanceId) return;
          if (!parsed.pid || !parsed.fid || !parsed.data) return;
          const bytes = new Uint8Array(Buffer.from(parsed.data, 'base64'));
          for (const handler of remoteHandlers) {
            try {
              handler(parsed.pid, parsed.fid, bytes);
            } catch {
              /* isolate subscriber callback errors */
            }
          }
        } catch {
          /* ignore malformed pubsub frame */
        }
      });
      console.log(`[cluster] Redis connected & subscribed to ${YJS_CHANNEL} (instance=${instanceId})`);
    } catch (e: any) {
      console.warn(`[cluster] Redis connection failed: ${e?.message ?? e}`);
    }
  }

  return pingCluster();
}

export function publishYjsUpdate(pid: string, fid: string, update: Uint8Array): void {
  if (!redisPub || update.length === 0) return;
  try {
    const payload = JSON.stringify({
      origin: instanceId,
      pid,
      fid,
      data: Buffer.from(update).toString('base64'),
    });
    void redisPub.publish(YJS_CHANNEL, payload).catch(() => {});
  } catch {
    /* best-effort cross-replica fan-out */
  }
}

export async function pingCluster(): Promise<ClusterStatus> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  const redisUrl = process.env.REDIS_URL?.trim();

  let postgres: BackendHealth = 'disabled';
  if (isPostgresUrl(databaseUrl)) {
    if (!pgClient) {
      postgres = 'error: not initialized';
    } else {
      try {
        await pgClient`SELECT 1`;
        postgres = 'ok';
      } catch (e: any) {
        postgres = `error: ${e?.message ?? e}`;
      }
    }
  }

  let redis: BackendHealth = 'disabled';
  if (isRedisUrl(redisUrl)) {
    if (!redisPub) {
      redis = 'error: not initialized';
    } else {
      try {
        await redisPub.ping();
        redis = 'ok';
      } catch (e: any) {
        redis = `error: ${e?.message ?? e}`;
      }
    }
  }

  return { instanceId, postgres, redis };
}

export function isClusterHealthy(status: ClusterStatus): boolean {
  const pgOk = status.postgres === 'ok' || status.postgres === 'disabled';
  const redisOk = status.redis === 'ok' || status.redis === 'disabled';
  return pgOk && redisOk;
}

export async function closeCluster(): Promise<void> {
  initialized = false;
  remoteHandlers.clear();
  try {
    if (redisSub) await redisSub.unsubscribe(YJS_CHANNEL).catch(() => {});
  } catch {
    /* ignore */
  }
  try {
    redisSub?.close?.();
  } catch {
    /* ignore */
  }
  try {
    redisPub?.close?.();
  } catch {
    /* ignore */
  }
  try {
    await pgClient?.close?.();
  } catch {
    /* ignore */
  }
  redisSub = null;
  redisPub = null;
  pgClient = null;
}
