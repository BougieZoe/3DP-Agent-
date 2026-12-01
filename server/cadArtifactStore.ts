/**
 * CAD Artifact Store — content-addressed materialization for contract v1.
 *
 * Purpose: capabilities must be able to hand back a *retrievable* payload.
 * Before materialization the STEP output only existed as a path on the engine
 * host's disk, which is unusable for any caller that is not that host.
 *
 * Design:
 *   - Addressing is by content hash. The same bytes are stored once, and the
 *     hash is computed from the file itself rather than trusted from upstream.
 *   - The store is an interface. `LocalContentAddressedStore` is the v1
 *     implementation; an object-storage backend can replace it without any
 *     change to the contract or to the gateway.
 *   - A shareable HTTP location is only produced when an https origin is
 *     configured. The contract forbids non-https remote URLs, so an
 *     unconfigured deployment degrades to `local` transport instead of
 *     emitting a URL that would fail validation.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Default lifetime of a materialized payload. */
const DEFAULT_TTL_MS = 60 * 60 * 1000;
/** Refuse to copy anything larger than this; STEP/STL beyond it is a bug. */
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;

export interface MaterializedArtifact {
  sha256: string;
  sizeBytes: number;
  mediaType: string;
  /** Epoch millis after which the payload may be evicted. */
  expiresAtMs: number;
  /** Absolute path inside the store. */
  storedPath: string;
  /** True when this call created the object rather than reusing one. */
  deduped: boolean;
}

export type MaterializeResult =
  | { ok: true; artifact: MaterializedArtifact }
  | { ok: false; reason: string };

export interface ArtifactStore {
  materialize(input: {
    sourcePath: string;
    mediaType: string;
    ttlMs?: number;
  }): Promise<MaterializeResult>;
  read(sha256: string): Promise<{ bytes: Buffer; mediaType: string } | null>;
  prune(nowMs?: number): Promise<number>;
}

interface StoredMeta {
  sha256: string;
  sizeBytes: number;
  mediaType: string;
  storedAtMs: number;
  expiresAtMs: number;
}

export class LocalContentAddressedStore implements ArtifactStore {
  private readonly root: string;
  private readonly maxBytes: number;

  constructor(options: { root?: string; maxBytes?: number } = {}) {
    this.root =
      options.root ??
      process.env.CAD_ARTIFACT_DIR ??
      path.join(process.cwd(), '.cad-artifacts');
    this.maxBytes =
      options.maxBytes ??
      (Number.parseInt(process.env.CAD_ARTIFACT_MAX_BYTES ?? '', 10) || DEFAULT_MAX_BYTES);
  }

  private blobPath(sha256: string): string {
    return path.join(this.root, sha256.slice(0, 2), `${sha256}.bin`);
  }

  private metaPath(sha256: string): string {
    return path.join(this.root, sha256.slice(0, 2), `${sha256}.json`);
  }

  async materialize(input: {
    sourcePath: string;
    mediaType: string;
    ttlMs?: number;
  }): Promise<MaterializeResult> {
    const { sourcePath, mediaType } = input;
    const ttlMs = input.ttlMs ?? resolveTtlMs();

    let info;
    try {
      info = await stat(sourcePath);
    } catch {
      return { ok: false, reason: `source not found: ${path.basename(sourcePath)}` };
    }
    if (!info.isFile()) {
      return { ok: false, reason: `source is not a regular file: ${path.basename(sourcePath)}` };
    }
    if (info.size === 0) {
      return { ok: false, reason: `source is empty: ${path.basename(sourcePath)}` };
    }
    if (info.size > this.maxBytes) {
      return {
        ok: false,
        reason: `source exceeds ${this.maxBytes} bytes: ${path.basename(sourcePath)}`,
      };
    }

    const { sha256, sizeBytes } = await hashFile(sourcePath);
    const blob = this.blobPath(sha256);
    const meta = this.metaPath(sha256);
    const nowMs = Date.now();
    const expiresAtMs = nowMs + ttlMs;

    await mkdir(path.dirname(blob), { recursive: true });

    let deduped = true;
    try {
      await stat(blob);
    } catch {
      deduped = false;
      await copyFile(sourcePath, blob);
    }

    const record: StoredMeta = {
      sha256,
      sizeBytes,
      mediaType,
      storedAtMs: nowMs,
      expiresAtMs,
    };
    await writeFile(meta, JSON.stringify(record), 'utf8');

    return {
      ok: true,
      artifact: { sha256, sizeBytes, mediaType, expiresAtMs, storedPath: blob, deduped },
    };
  }

  async read(sha256: string): Promise<{ bytes: Buffer; mediaType: string } | null> {
    if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
    let record: StoredMeta;
    try {
      record = JSON.parse(await readFile(this.metaPath(sha256), 'utf8')) as StoredMeta;
    } catch {
      return null;
    }
    if (record.expiresAtMs <= Date.now()) return null;
    try {
      return { bytes: await readFile(this.blobPath(sha256)), mediaType: record.mediaType };
    } catch {
      return null;
    }
  }

  async prune(nowMs: number = Date.now()): Promise<number> {
    let removed = 0;
    let shards: string[];
    try {
      shards = await readdir(this.root);
    } catch {
      return 0;
    }
    for (const shard of shards) {
      const dir = path.join(this.root, shard);
      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.endsWith('.json')) continue;
        const metaFile = path.join(dir, entry);
        try {
          const record = JSON.parse(await readFile(metaFile, 'utf8')) as StoredMeta;
          if (record.expiresAtMs > nowMs) continue;
          await unlink(metaFile);
          await unlink(path.join(dir, `${record.sha256}.bin`)).catch(() => undefined);
          removed += 1;
        } catch {
          await unlink(metaFile).catch(() => undefined);
        }
      }
    }
    return removed;
  }
}

async function hashFile(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of createReadStream(filePath)) {
    const buffer = chunk as Buffer;
    sizeBytes += buffer.byteLength;
    hash.update(buffer);
  }
  return { sha256: hash.digest('hex'), sizeBytes };
}

function resolveTtlMs(): number {
  const parsed = Number.parseInt(process.env.CAD_ARTIFACT_TTL_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TTL_MS;
}

/**
 * Public origin used to build shareable artifact URLs.
 *
 * Returns null unless an https origin is configured: the v1 contract rejects
 * non-https remote locations, and silently emitting an unreachable URL would
 * be worse than reporting the honest `local` transport.
 */
export function resolveArtifactOrigin(): string | null {
  const raw = (process.env.CAD_ARTIFACT_PUBLIC_BASE_URL ?? '').trim();
  if (raw.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  return raw.replace(/\/+$/, '');
}

/** Builds the retrievable URL for a stored object, or null without an origin. */
export function buildArtifactUrl(sha256: string): string | null {
  const origin = resolveArtifactOrigin();
  return origin === null ? null : `${origin}/api/cad/v1/artifacts/${sha256}`;
}

let defaultStore: LocalContentAddressedStore | null = null;

export function getArtifactStore(): ArtifactStore {
  if (defaultStore === null) defaultStore = new LocalContentAddressedStore();
  return defaultStore;
}

/** Test hook. */
export function setArtifactStore(store: ArtifactStore | null): void {
  defaultStore = store as LocalContentAddressedStore | null;
}
