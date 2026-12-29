import type * as Font from '../core/Font.ts';
import type * as Wasm from './Wasm.ts';

const rawSessionMap = new WeakMap<Font.Session, Wasm.RawSession>();
const pendingDigestMap = new WeakMap<Uint8Array, string | null>();

export function register(session: Font.Session, raw: Wasm.RawSession): void {
  rawSessionMap.set(session, raw);
}

export function unregister(session: Font.Session): void {
  rawSessionMap.delete(session);
}

export function getRawSession(session: Font.Session): Wasm.RawSession {
  const raw = rawSessionMap.get(session);
  if (raw === undefined) {
    throw new Error('Font.Session has been disposed.');
  }
  return raw;
}

/**
 * Passes a precomputed digest (`string`) or skips eager hashing (`null`) for internal callers
 * invoking `Font.open(bytes)` / `Font.Session.open(bytes)` synchronously.
 */
export function setPendingDigest(fontBytes: Uint8Array, digest: string | null): void {
  pendingDigestMap.set(fontBytes, digest);
}

export function takePendingDigest(fontBytes: Uint8Array): string | null | undefined {
  if (!pendingDigestMap.has(fontBytes)) {
    return undefined;
  }
  const value = pendingDigestMap.get(fontBytes);
  pendingDigestMap.delete(fontBytes);
  return value;
}
