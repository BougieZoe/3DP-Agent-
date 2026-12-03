/**
 * Photo intake for the reconstruction capability.
 *
 * `POST /v1/reconstructions` takes image *paths* — deliberately, because the control plane
 * must not own blob storage and a job must be reproducible from its request. A browser,
 * however, only has bytes. This router is the one place those bytes become paths, and it
 * does nothing else: no image decoding, no resizing, no "enhancement". Whatever the phone
 * wrote is what the engine gets, so a bad reconstruction can always be traced back to the
 * actual pixels that were submitted.
 *
 * Uploads land under `<recon data dir>/uploads/<session>/<name>` — inside the same tree the
 * provider copies from, so a submitted job survives a restart and can be re-run.
 *
 * Because this is the only endpoint an untrusted client can push bytes through, every write is
 * bounded per photo, per session and per process. See the contract doc §2.5 for the budgets and
 * for the limits of that accounting (single process, no refunds).
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import express, { type Request, type Response, type Router } from "express";

/** Extensions the v1 providers (Apple Object Capture, COLMAP/Meshroom) accept as input. */
export const UPLOAD_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
  ".webp",
] as const;

/** 48 MB per photo: a modern phone HEIC/JPEG is 2–8 MB, so this is a generous ceiling. */
export const UPLOAD_LIMIT_BYTES = 48 * 1024 * 1024;

/**
 * Per-session ceilings. A single 48 MB photo is generous; *no* ceiling on the session total
 * means one session id, sent often enough, is an unbounded write to the host's disk. A real
 * capture session is tens of photos, so 512 MB / 200 files leaves room without inviting that.
 */
export const UPLOAD_SESSION_QUOTA_BYTES = 512 * 1024 * 1024;
export const UPLOAD_SESSION_QUOTA_FILES = 200;

/**
 * Ceiling across every session. Without it the session quota is only a speed bump: omit
 * `x-session-id` and each request mints a fresh session directory. 0 disables the check.
 */
export const UPLOAD_TOTAL_QUOTA_BYTES = 4 * 1024 * 1024 * 1024;

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** Bytes and file count currently held under a directory tree. Missing directories are empty. */
async function measureTree(dir: string): Promise<{ bytes: number; files: number }> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { bytes: 0, files: 0 };
    throw err;
  }

  let bytes = 0;
  let files = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await measureTree(full);
      bytes += nested.bytes;
      files += nested.files;
      continue;
    }
    if (!entry.isFile()) continue;
    const stat = await fs.stat(full).catch(() => null);
    if (!stat) continue;
    bytes += stat.size;
    files += 1;
  }
  return { bytes, files };
}

/** Keep only a basename, drop anything that could climb out of the upload directory. */
function safeName(raw: string): string {
  const base = path.basename(raw).replace(/[^\w.\- ]+/g, "_").trim();
  return base.length > 0 ? base.slice(-120) : "photo.jpg";
}

function sessionId(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (/^[A-Za-z0-9_-]{6,64}$/.test(value)) return value;
  return crypto.randomUUID();
}

export interface UploadRouterOptions {
  /** Root of the reconstruction data tree (same one jobs live in). */
  rootDir: string;
  /** Bytes one session may hold in total. Overrides RECON_UPLOAD_SESSION_QUOTA_BYTES. */
  sessionQuotaBytes?: number;
  /** Files one session may hold. Overrides RECON_UPLOAD_SESSION_QUOTA_FILES. */
  sessionQuotaFiles?: number;
  /** Bytes every session may hold in total; 0 disables. Overrides RECON_UPLOAD_TOTAL_QUOTA_BYTES. */
  totalQuotaBytes?: number;
}

interface StoredUpload {
  target: string;
  finalName: string;
}

type QuotaRefusal =
  | { kind: "session_bytes"; used: number; limit: number }
  | { kind: "session_files"; used: number; limit: number }
  | { kind: "total_bytes"; used: number; limit: number }
  | { kind: "stored"; upload: StoredUpload };

export function createReconstructionUploadRouter(options: UploadRouterOptions): Router {
  const router = express.Router();
  const uploadsRoot = path.join(options.rootDir, "uploads");
  const sessionQuotaBytes = options.sessionQuotaBytes ?? envNumber("RECON_UPLOAD_SESSION_QUOTA_BYTES", UPLOAD_SESSION_QUOTA_BYTES);
  const sessionQuotaFiles = options.sessionQuotaFiles ?? envNumber("RECON_UPLOAD_SESSION_QUOTA_FILES", UPLOAD_SESSION_QUOTA_FILES);
  const totalQuotaBytes = options.totalQuotaBytes ?? envNumber("RECON_UPLOAD_TOTAL_QUOTA_BYTES", UPLOAD_TOTAL_QUOTA_BYTES);

  // Every upload measures, decides and writes under one lock. Check-then-write without it
  // lets concurrent requests all observe "below quota" and all write — the exact hole that
  // a per-request limit leaves open. Uploads are bursts of tens of photos, so serialising
  // them costs milliseconds; correctness here is worth more than that.
  let queue: Promise<unknown> = Promise.resolve();
  // Bytes held across all sessions. Measured on first use, then kept by delta.
  let totalBytes: number | null = null;

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  function refuse(res: Response, refusal: Exclude<QuotaRefusal, { kind: "stored" }>): void {
    if (refusal.kind === "session_files") {
      res.status(413).json({
        error: {
          code: "UPLOAD_SESSION_QUOTA_EXCEEDED",
          message:
            `This session already holds ${refusal.used} of ${refusal.limit} photos. ` +
            "Start a new capture session, or submit what you have.",
        },
        quota: { kind: "files", used: refusal.used, limit: refusal.limit },
      });
      return;
    }
    if (refusal.kind === "session_bytes") {
      res.status(413).json({
        error: {
          code: "UPLOAD_SESSION_QUOTA_EXCEEDED",
          message:
            `This session already holds ${refusal.used} bytes of a ${refusal.limit} byte budget. ` +
            "Start a new capture session, or submit what you have.",
        },
        quota: { kind: "bytes", used: refusal.used, limit: refusal.limit },
      });
      return;
    }
    res.status(507).json({
      error: {
        code: "UPLOAD_STORAGE_QUOTA_EXCEEDED",
        message:
          `Upload storage holds ${refusal.used} bytes of a ${refusal.limit} byte budget. ` +
          "Free space or raise RECON_UPLOAD_TOTAL_QUOTA_BYTES.",
      },
      quota: { kind: "total_bytes", used: refusal.used, limit: refusal.limit },
    });
  }

  router.post(
    "/",
    // Raw body, any content type: the browser sends the file's own bytes, and the content
    // type it reports is not worth trusting for an extension we set from the filename.
    express.raw({ type: () => true, limit: UPLOAD_LIMIT_BYTES }),
    async (req: Request, res: Response) => {
      const body = req.body as unknown;
      if (!Buffer.isBuffer(body) || body.length === 0) {
        res.status(400).json({
          error: {
            code: "UPLOAD_EMPTY",
            message: "Body must be the image bytes. Send the file itself, not a JSON envelope.",
          },
        });
        return;
      }

      const rawName = String(req.header("x-file-name") ?? "");
      const name = safeName(decodeURIComponent(rawName || "photo.jpg"));
      const ext = path.extname(name).toLowerCase();
      if (!UPLOAD_EXTENSIONS.includes(ext as (typeof UPLOAD_EXTENSIONS)[number])) {
        res.status(415).json({
          error: {
            code: "UPLOAD_UNSUPPORTED_TYPE",
            message:
              `"${ext || "(no extension)"}" is not a photo type the engines accept. ` +
              `Supported: ${UPLOAD_EXTENSIONS.join(", ")}.`,
          },
        });
        return;
      }

      const session = sessionId(req.header("x-session-id"));
      const dir = path.join(uploadsRoot, session);
      try {
        const outcome = await serialize<QuotaRefusal>(async () => {
          const held = await measureTree(dir);
          if (sessionQuotaFiles > 0 && held.files >= sessionQuotaFiles) {
            return { kind: "session_files", used: held.files, limit: sessionQuotaFiles };
          }
          if (sessionQuotaBytes > 0 && held.bytes + body.length > sessionQuotaBytes) {
            return { kind: "session_bytes", used: held.bytes, limit: sessionQuotaBytes };
          }
          if (totalQuotaBytes > 0) {
            if (totalBytes === null) totalBytes = (await measureTree(uploadsRoot)).bytes;
            // `held.bytes` is already inside the total, so this photo is the only delta.
            if (totalBytes + body.length > totalQuotaBytes) {
              return { kind: "total_bytes", used: totalBytes, limit: totalQuotaBytes };
            }
          }

          await fs.mkdir(dir, { recursive: true });
          // Collide-safe: two identical filenames in one session must both survive, because
          // they may be two different views of the same part.
          const stamp = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
          const finalName = `${path.basename(name, ext)}-${stamp}${ext}`;
          const target = path.join(dir, finalName);
          await fs.writeFile(target, body);
          if (totalBytes !== null) totalBytes += body.length;
          return { kind: "stored", upload: { target, finalName } };
        });

        if (outcome.kind !== "stored") {
          refuse(res, outcome);
          return;
        }

        res.status(201).json({
          path: outcome.upload.target,
          bytes: body.length,
          session_id: session,
          file_name: outcome.upload.finalName,
        });
      } catch (err) {
        res.status(500).json({
          error: {
            code: "UPLOAD_WRITE_FAILED",
            message: `Could not store the upload: ${(err as Error).message}`,
          },
        });
      }
    }
  );

  return router;
}
