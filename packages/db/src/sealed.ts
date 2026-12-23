import crypto from "node:crypto";

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface KeyRing {
  current: string;
  previous?: string | undefined;
}

function deriveKey(secret: string): Buffer {
  if (secret.length < 32) {
    throw new Error("FACTORY_ENCRYPTION_KEY must be at least 32 characters");
  }
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

export function keyIdOf(secret: string): string {
  return crypto.createHash("sha256").update(`kid:${secret}`, "utf8").digest("hex").slice(0, 12);
}

export function seal(key: string, aad: string, plaintext: string): string {
  const aesKey = deriveKey(key);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([iv, tag, encrypted]).toString("base64url");
  return `${VERSION}.${keyIdOf(key)}.${payload}`;
}

function tryOpenWithKey(key: string, aad: string, payloadB64: string): string {
  const raw = Buffer.from(payloadB64, "base64url");
  if (raw.length < IV_BYTES + TAG_BYTES) {
    throw new Error("sealed value is truncated");
  }
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(key), iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function openSealed(ring: KeyRing, aad: string, sealedValue: string): string {
  const parts = sealedValue.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION || !parts[1] || !parts[2]) {
    throw new Error("invalid sealed value format");
  }
  const [, kid, payload] = parts;
  const candidates = [ring.current, ...(ring.previous ? [ring.previous] : [])];
  const matched = candidates.find((k) => keyIdOf(k) === kid);
  if (matched) {
    return tryOpenWithKey(matched, aad, payload);
  }
  throw new Error(`no configured encryption key matches key id ${kid}`);
}

export function needsReseal(currentKey: string, sealedValue: string): boolean {
  const parts = sealedValue.split(".");
  return parts.length !== 3 || parts[0] !== VERSION || parts[1] !== keyIdOf(currentKey);
}

export function keyRingFromEnv(env: Record<string, string | undefined> = process.env): KeyRing {
  const current = env.FACTORY_ENCRYPTION_KEY;
  if (!current || current.length < 32) {
    throw new Error("FACTORY_ENCRYPTION_KEY must be set and at least 32 characters");
  }
  const previous = env.FACTORY_ENCRYPTION_KEY_PREVIOUS?.trim() || undefined;
  return { current, previous };
}
