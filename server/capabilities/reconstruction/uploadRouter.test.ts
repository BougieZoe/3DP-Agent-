/**
 * Photo intake tests: the per-request ceiling is not a storage policy on its own.
 *
 * A 48 MB limit per photo still lets one session id — or a stream of fresh session ids —
 * fill the host's disk, so these tests assert that the *session* and *process* budgets are
 * enforced, that a refusal leaves nothing behind, and that concurrent uploads cannot both
 * squeeze through the same check.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";

import express from "express";
import { afterEach, describe, expect, it } from "vitest";

import {
  createReconstructionUploadRouter,
  UPLOAD_SESSION_QUOTA_BYTES,
  UPLOAD_SESSION_QUOTA_FILES,
} from "./uploadRouter.js";
import type { UploadRouterOptions } from "./uploadRouter.js";

interface Harness {
  root: string;
  baseUrl: string;
  close: () => Promise<void>;
}

const open: Harness[] = [];

/** Explicit budgets everywhere: a developer's RECON_UPLOAD_* env must not decide these tests. */
async function harness(overrides: Partial<UploadRouterOptions> = {}): Promise<Harness> {
  const root = await mkdtemp(path.join(os.tmpdir(), "recon-upload-"));
  const app = express();
  app.use(
    "/v1/reconstructions/uploads",
    createReconstructionUploadRouter({
      rootDir: root,
      sessionQuotaBytes: UPLOAD_SESSION_QUOTA_BYTES,
      sessionQuotaFiles: UPLOAD_SESSION_QUOTA_FILES,
      totalQuotaBytes: 0, // off unless a test asks for it
      ...overrides
    })
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const harnessed: Harness = {
    root,
    baseUrl: `http://127.0.0.1:${port}/v1/reconstructions/uploads`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    },
  };
  open.push(harnessed);
  return harnessed;
}

afterEach(async () => {
  while (open.length > 0) {
    const harnessed = open.pop()!;
    await harnessed.close();
  }
});

function upload(
  baseUrl: string,
  body: Buffer,
  options: { session?: string; name?: string } = {}
): Promise<Response> {
  return fetch(baseUrl, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-file-name": options.name ?? "photo.jpg",
      ...(options.session ? { "x-session-id": options.session } : {}),
    },
    body,
  });
}

async function storedFiles(root: string, session: string): Promise<string[]> {
  return readdir(path.join(root, "uploads", session)).catch(() => [] as string[]);
}

describe("photo intake", () => {
  it("stores the exact bytes it was given and reports where they went", async () => {
    const { baseUrl, root } = await harness();
    const response = await upload(baseUrl, Buffer.alloc(1024, 7), { session: "session-abc" });

    expect(response.status).toBe(201);
    const body = (await response.json()) as { path: string; bytes: number; file_name: string };
    expect(body.bytes).toBe(1024);
    expect(body.path).toBe(path.join(root, "uploads", "session-abc", body.file_name));
    expect(await storedFiles(root, "session-abc")).toEqual([body.file_name]);
  });

  it("refuses an empty body instead of writing a zero-byte photo", async () => {
    const { baseUrl, root } = await harness();
    const response = await upload(baseUrl, Buffer.alloc(0), { session: "session-abc" });

    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("UPLOAD_EMPTY");
    expect(await storedFiles(root, "session-abc")).toEqual([]);
  });

  it("refuses a file type the engines cannot read", async () => {
    const { baseUrl } = await harness();
    const response = await upload(baseUrl, Buffer.alloc(8, 1), { session: "session-abc", name: "notes.pdf" });

    expect(response.status).toBe(415);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      "UPLOAD_UNSUPPORTED_TYPE"
    );
  });

  it("stops a session at its byte budget and writes nothing on the refusal", async () => {
    const { baseUrl, root } = await harness({ sessionQuotaBytes: 10 });

    expect((await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-abc" })).status).toBe(201);
    const refused = await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-abc" });

    expect(refused.status).toBe(413);
    const body = (await refused.json()) as {
      error: { code: string };
      quota: { kind: string; used: number; limit: number };
    };
    expect(body.error.code).toBe("UPLOAD_SESSION_QUOTA_EXCEEDED");
    expect(body.quota).toEqual({ kind: "bytes", used: 6, limit: 10 });
    // The refused photo is not on disk: quota enforcement is not "write then delete".
    expect(await storedFiles(root, "session-abc")).toHaveLength(1);
  });

  it("allows a session to land exactly on its budget", async () => {
    const { baseUrl } = await harness({ sessionQuotaBytes: 12 });

    expect((await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-abc" })).status).toBe(201);
    expect((await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-abc" })).status).toBe(201);
    expect((await upload(baseUrl, Buffer.alloc(1, 1), { session: "session-abc" })).status).toBe(413);
  });

  it("stops a session at its photo count", async () => {
    const { baseUrl } = await harness({ sessionQuotaFiles: 2 });

    expect((await upload(baseUrl, Buffer.alloc(4, 1), { session: "session-abc" })).status).toBe(201);
    expect((await upload(baseUrl, Buffer.alloc(4, 1), { session: "session-abc" })).status).toBe(201);
    const refused = await upload(baseUrl, Buffer.alloc(4, 1), { session: "session-abc" });

    expect(refused.status).toBe(413);
    const body = (await refused.json()) as { error: { code: string }; quota: { kind: string } };
    expect(body.error.code).toBe("UPLOAD_SESSION_QUOTA_EXCEEDED");
    expect(body.quota.kind).toBe("files");
  });

  it("keeps sessions independent, so one full session does not block another", async () => {
    const { baseUrl } = await harness({ sessionQuotaBytes: 10 });

    expect((await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-one" })).status).toBe(201);
    expect((await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-two" })).status).toBe(201);
  });

  it("holds the process-wide budget, so minting fresh sessions does not reset the limit", async () => {
    const { baseUrl, root } = await harness({ totalQuotaBytes: 10 });

    expect((await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-one" })).status).toBe(201);
    const refused = await upload(baseUrl, Buffer.alloc(6, 1), { session: "session-two" });

    expect(refused.status).toBe(507);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "UPLOAD_STORAGE_QUOTA_EXCEEDED"
    );
    expect(await storedFiles(root, "session-two")).toEqual([]);
  });

  it("counts photos already on disk when the process starts measuring late", async () => {
    const first = await harness({ totalQuotaBytes: 10 });
    expect((await upload(first.baseUrl, Buffer.alloc(6, 1), { session: "session-one" })).status).toBe(201);

    // A second router over the same tree starts with no counter of its own; it must read
    // what is already there rather than believe the budget is untouched.
    const second = express();
    second.use(
      "/v1/reconstructions/uploads",
      createReconstructionUploadRouter({
        rootDir: first.root,
        sessionQuotaBytes: UPLOAD_SESSION_QUOTA_BYTES,
        sessionQuotaFiles: UPLOAD_SESSION_QUOTA_FILES,
        totalQuotaBytes: 10,
      })
    );
    const server = http.createServer(second);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const refused = await upload(`http://127.0.0.1:${port}/v1/reconstructions/uploads`, Buffer.alloc(6, 1), {
        session: "session-two",
      });
      expect(refused.status).toBe(507);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("refuses the over-quota photo when two uploads race for the last slot", async () => {
    const { baseUrl, root } = await harness({ sessionQuotaFiles: 1 });

    const [left, right] = await Promise.all([
      upload(baseUrl, Buffer.alloc(4, 1), { session: "session-abc" }),
      upload(baseUrl, Buffer.alloc(4, 2), { session: "session-abc" }),
    ]);

    const statuses = [left.status, right.status].sort();
    expect(statuses).toEqual([201, 413]);
    // Both requests observed the same empty directory; only one of them may have written.
    expect(await storedFiles(root, "session-abc")).toHaveLength(1);
  });

  it("leaves the budgets off when they are set to zero", async () => {
    const { baseUrl } = await harness({ sessionQuotaBytes: 0, sessionQuotaFiles: 0, totalQuotaBytes: 0 });

    for (let index = 0; index < 3; index += 1) {
      expect((await upload(baseUrl, Buffer.alloc(1024, 1), { session: "session-abc" })).status).toBe(201);
    }
  });
});
