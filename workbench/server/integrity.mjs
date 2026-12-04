import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function sha256File(file) {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex').toUpperCase();
}

async function hashHandle(handle, signal) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  while (true) {
    signal.throwIfAborted();
    const {bytesRead} = await handle.read(buffer, 0, buffer.length, position);
    if (!bytesRead) return hash.digest('hex').toUpperCase();
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
}

const verifiedMedia = new Set(), verifyingMedia = new Map();

export async function verifyMedia(handle, canonicalPath, stat, expected, signal) {
  if (stat.size < 256 * 1024 || Date.now() - stat.mtimeMs <= 100) return await hashHandle(handle, signal) === expected;
  const key = JSON.stringify([canonicalPath, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, expected]);
  while (verifyingMedia.has(key)) {
    signal.throwIfAborted();
    let abort;
    const disconnected = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, {once:true});
    });
    try { return await Promise.race([verifyingMedia.get(key), disconnected]); }
    catch (error) {
      if (error.name !== 'AbortError') throw error;
      signal.throwIfAborted(); // The shared reader disconnected. Take over using our own handle.
    } finally { signal.removeEventListener('abort',abort); }
  }
  if (verifiedMedia.has(key)) return true;
  const verification = hashHandle(handle, signal).then(digest => {
    if (digest !== expected) return false;
    verifiedMedia.add(key);
    if (verifiedMedia.size > 128) verifiedMedia.delete(verifiedMedia.values().next().value);
    return true;
  }).finally(() => verifyingMedia.delete(key));
  verifyingMedia.set(key, verification);
  return verification;
}

export function resolveInside(root, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.includes('\0') || path.isAbsolute(relativePath)) {
    throw new Error('PATH_NOT_RELATIVE');
  }
  const absoluteRoot = path.resolve(root);
  const resolved = path.resolve(absoluteRoot, relativePath);
  const prefix = `${absoluteRoot}${path.sep}`;
  if (resolved !== absoluteRoot && !resolved.startsWith(prefix)) throw new Error('PATH_OUTSIDE_ROOT');
  return resolved;
}

export function stripAnsi(value) {
  return String(value || '').replace(/\u001b\[[0-9;]*m/g, '');
}
