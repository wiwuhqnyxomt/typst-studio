/**
 * Password hashing, token generation and TOTP.
 * Strongly-typed TypeScript implementation.
 */
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';

const scryptAsync = promisify(crypto.scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function newId(prefix = ''): string {
  // 22 chars, URL-safe, same shape as the ids used by the editor
  return prefix + crypto.randomBytes(16).toString('base64url').slice(0, 22);
}

/** scrypt password hashing. Async so a request never blocks the event loop for ~30 ms. */
export async function hashPasswordAsync(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scryptAsync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return { hash: hash.toString('hex'), salt };
}

/** scrypt password verification, constant-time in the digest. */
export async function verifyPasswordAsync(password: string, hash?: string | null, salt?: string | null): Promise<boolean> {
  if (!hash || !salt) return false;
  const candidate = await scryptAsync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

/** Opaque random token; only its hash is stored. */
export function newToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256(value: string | Buffer): string {
  const bunCrypto = (globalThis as any).Bun?.CryptoHasher;
  if (bunCrypto) {
    return new bunCrypto('sha256').update(value).digest('hex');
  }
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function constantTimeEquals(a: unknown, b: unknown): boolean {
  const ab = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// ---- TOTP (RFC 6238) ----

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str: string): Buffer {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function newTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function totpCode(secret: string, at = Date.now(), step = 30, digits = 6): string {
  const counter = Math.floor(at / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const digest = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const num = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(num % 10 ** digits).padStart(digits, '0');
}

/** Accepts the current step and ±1 step (30s clock drift). */
export function verifyTotp(secret?: string | null, code?: string | null, window = 1): boolean {
  if (!secret || !/^\d{6}$/.test(String(code ?? ''))) return false;
  const now = Date.now();
  for (let i = -window; i <= window; i++) {
    if (constantTimeEquals(totpCode(secret, now + i * 30_000), code)) return true;
  }
  return false;
}

export function otpauthUrl(secret: string, account: string, issuer = 'Typst'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
    + `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function backupCodes(count = 8): string[] {
  return Array.from({ length: count }, () => crypto.randomBytes(5).toString('hex').toUpperCase());
}

const ENC_PREFIX = 'enc:v1:';

function encryptionKey(): Buffer {
  return crypto.createHash('sha256').update(config.secret).digest();
}

/** Encrypts a sensitive token using AES-256-GCM with a key derived from `config.secret`. */
export function encryptSecret(plaintext?: string | null): string | null {
  if (!plaintext) return plaintext ?? null;
  if (plaintext.startsWith(ENC_PREFIX)) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

/** Decrypts a token encrypted by `encryptSecret`, passing through legacy plaintext values. */
export function decryptSecret(value?: string | null): string | null {
  if (!value) return value ?? null;
  if (!value.startsWith(ENC_PREFIX)) return value;
  try {
    const [ivB64, tagB64, dataB64] = value.slice(ENC_PREFIX.length).split('.');
    if (!ivB64 || !tagB64 || !dataB64) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
