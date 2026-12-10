import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const DRAFT_KEY_PREFIX = 'specdrift:draft:';
const DEFAULT_TTL_MS = 15 * 60 * 1000; // 15 minutes

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function hashCanonicalPayload(payload) {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

export function constantTimeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Issues a single-use, time-bounded server-side draft token bound to the exact
 * canonical payload hash so an AI model cannot spoof confirmation with a bare boolean
 * or alter write parameters between preview and confirm.
 */
export async function createServerDraft({
  storage,
  kind,
  canonicalPayload,
  ttlMs = DEFAULT_TTL_MS,
  now = () => Date.now()
}) {
  if (!storage?.set) {
    throw new Error('Server-side storage adapter is required to issue confirmation drafts.');
  }
  const draftId = `${kind}-${randomUUID().slice(0, 8)}`;
  const confirmNonce = randomBytes(16).toString('hex');
  const draftHash = hashCanonicalPayload(canonicalPayload);
  const createdAtMs = now();
  const expiresAtMs = createdAtMs + ttlMs;

  const record = {
    draftId,
    kind,
    confirmNonce,
    draftHash,
    canonicalPayload,
    createdAt: new Date(createdAtMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    used: false
  };

  await storage.set(`${DRAFT_KEY_PREFIX}${draftId}`, record);
  return {
    draftId,
    confirmNonce,
    draftHash,
    expiresAt: record.expiresAt
  };
}

/**
 * Validates and atomically marks a server-side draft as consumed.
 * Rejects missing, expired, replayed, wrong-kind, wrong-nonce, or payload-tampered drafts.
 */
export async function consumeServerDraft({
  storage,
  kind,
  draftId,
  confirmNonce,
  expectedCanonicalPayload,
  now = () => Date.now()
}) {
  if (!storage?.get || !storage?.set) {
    throw new Error('Server-side storage adapter is required to verify confirmation drafts.');
  }
  const cleanId = String(draftId ?? '').trim();
  const cleanNonce = String(confirmNonce ?? '').trim();
  if (!cleanId || !cleanNonce) {
    throw new Error('Both draftId and confirmNonce from the preview step are required to confirm.');
  }

  const key = `${DRAFT_KEY_PREFIX}${cleanId}`;
  const record = await storage.get(key);
  if (!record) {
    throw new Error(`Draft "${cleanId}" not found. Request a fresh preview first.`);
  }
  if (record.kind !== kind) {
    throw new Error(`Draft "${cleanId}" is for "${record.kind}", not "${kind}".`);
  }
  if (record.used) {
    throw new Error(`Draft "${cleanId}" has already been used. Request a fresh preview if needed.`);
  }
  if (now() > Number(record.expiresAtMs ?? 0)) {
    throw new Error(`Draft "${cleanId}" has expired. Request a fresh preview.`);
  }
  if (!constantTimeEqual(cleanNonce, record.confirmNonce)) {
    throw new Error(`Invalid confirmNonce for draft "${cleanId}".`);
  }

  const expectedHash = hashCanonicalPayload(expectedCanonicalPayload);
  if (!constantTimeEqual(expectedHash, record.draftHash)) {
    throw new Error(`Draft "${cleanId}" payload mismatch: parameters changed since preview. Request a fresh preview.`);
  }

  const consumed = {
    ...record,
    used: true,
    usedAt: new Date(now()).toISOString()
  };
  await storage.set(key, consumed);
  return consumed;
}
