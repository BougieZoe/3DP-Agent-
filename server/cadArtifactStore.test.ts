/**
 * Tests for artifact materialization.
 *
 * The point under test is that a payload produced on the engine host's disk
 * becomes retrievable by hash, and that a shareable URL is only emitted when an
 * https origin exists — the contract rejects anything else.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LocalContentAddressedStore,
  buildArtifactUrl,
  resolveArtifactOrigin,
} from './cadArtifactStore';

const ORIGINAL_ENV = { ...process.env };

let workDir = '';
let store: LocalContentAddressedStore;

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'cad-artifacts-test-'));
  store = new LocalContentAddressedStore({ root: path.join(workDir, 'store') });
});

afterEach(async () => {
  process.env = { ...ORIGINAL_ENV };
  await rm(workDir, { recursive: true, force: true });
});

async function makeSource(name: string, content: string): Promise<string> {
  const filePath = path.join(workDir, name);
  await writeFile(filePath, content, 'utf8');
  return filePath;
}

describe('LocalContentAddressedStore', () => {
  it('stores by content hash and reads the same bytes back', async () => {
    const payload = 'ISO-10303-21;\nHEADER;\nENDSEC;\n';
    const sourcePath = await makeSource('part.step', payload);

    const result = await store.materialize({ sourcePath, mediaType: 'application/step' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const expected = createHash('sha256').update(Buffer.from(payload)).digest('hex');
    expect(result.artifact.sha256).toBe(expected);
    expect(result.artifact.sizeBytes).toBe(Buffer.byteLength(payload));
    expect(result.artifact.deduped).toBe(false);

    const readBack = await store.read(result.artifact.sha256);
    expect(readBack).not.toBeNull();
    expect(readBack?.mediaType).toBe('application/step');
    expect(readBack?.bytes.toString('utf8')).toBe(payload);
  });

  it('dedupes identical payloads instead of copying twice', async () => {
    const sourcePath = await makeSource('dup.step', 'SAME-BYTES');
    const first = await store.materialize({ sourcePath, mediaType: 'application/step' });
    const second = await store.materialize({ sourcePath, mediaType: 'application/step' });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.artifact.sha256).toBe(first.artifact.sha256);
    expect(second.artifact.deduped).toBe(true);
  });

  it('rejects a missing source instead of inventing an artifact', async () => {
    const result = await store.materialize({
      sourcePath: path.join(workDir, 'does-not-exist.step'),
      mediaType: 'application/step',
    });
    expect(result.ok).toBe(false);
  });

  it('rejects an empty source', async () => {
    const sourcePath = await makeSource('empty.step', '');
    const result = await store.materialize({ sourcePath, mediaType: 'application/step' });
    expect(result.ok).toBe(false);
  });

  it('stops serving a payload after its deadline', async () => {
    const sourcePath = await makeSource('short.step', 'EXPIRING');
    const result = await store.materialize({
      sourcePath,
      mediaType: 'application/step',
      ttlMs: 1,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await store.read(result.artifact.sha256)).toBeNull();

    const pruned = await store.prune();
    expect(pruned).toBe(1);
  });

  it('rejects malformed hashes without touching the filesystem', async () => {
    expect(await store.read('../../etc/passwd')).toBeNull();
    expect(await store.read('ABC')).toBeNull();
  });
});

describe('shareable origin resolution', () => {
  it('returns null when no origin is configured', () => {
    delete process.env.CAD_ARTIFACT_PUBLIC_BASE_URL;
    expect(resolveArtifactOrigin()).toBeNull();
    expect(buildArtifactUrl('a'.repeat(64))).toBeNull();
  });

  it('refuses a non-https origin, because the contract requires https', () => {
    process.env.CAD_ARTIFACT_PUBLIC_BASE_URL = 'http://localhost:3001';
    expect(resolveArtifactOrigin()).toBeNull();
    expect(buildArtifactUrl('a'.repeat(64))).toBeNull();
  });

  it('builds a versioned artifact URL from an https origin', () => {
    process.env.CAD_ARTIFACT_PUBLIC_BASE_URL = 'https://cad.example.com/';
    const sha256 = 'b'.repeat(64);
    expect(resolveArtifactOrigin()).toBe('https://cad.example.com');
    expect(buildArtifactUrl(sha256)).toBe(
      `https://cad.example.com/api/cad/v1/artifacts/${sha256}`,
    );
  });

  it('ignores an unparsable origin', () => {
    process.env.CAD_ARTIFACT_PUBLIC_BASE_URL = 'not a url';
    expect(resolveArtifactOrigin()).toBeNull();
  });
});
