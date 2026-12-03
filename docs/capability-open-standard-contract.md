---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 60511e479f736a9399334d56570e10ac_1bed2c6ce95211f1a20652540072b1e8
    ReservedCode1: 57d7jN8iqvCC3xTYE7tLYj3mog/mjao+EN+08ORtXuPWHVkuU8cMYU370iI9mRETzgEHq+QivV0fsPPG50v9Qg4EK1xTNjPho2Q6WVqz9tEkqxPmsoreO/9wfqqYCRROh3gGn0vIHentwtCpBlu7ZOUjek25Rqao31P78iMiZ1ghXOxrayE/wq6Nsw0=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 60511e479f736a9399334d56570e10ac_1bed2c6ce95211f1a20652540072b1e8
    ReservedCode2: 57d7jN8iqvCC3xTYE7tLYj3mog/mjao+EN+08ORtXuPWHVkuU8cMYU370iI9mRETzgEHq+QivV0fsPPG50v9Qg4EK1xTNjPho2Q6WVqz9tEkqxPmsoreO/9wfqqYCRROh3gGn0vIHentwtCpBlu7ZOUjek25Rqao31P78iMiZ1ghXOxrayE/wq6Nsw0=
---

# 3DP Agent Capability Open Standard — Contract v0.1

> **Positioning.** This is not "a feature we use internally". It is a capability that other
> companies can **rent, integrate, or embed**. The first principle is borrowed from how AWS,
> Azure, GCP and Alibaba Cloud were built: **the external contract exists before the internal
> implementation**. Every capability in this repo is treated as a standalone product from its
> very first line of code.

Status: `v0.1` — draft, pre-release. Nothing in this document is externally published yet, so
breaking changes are still allowed. Once `v1` is published, see §1.7.

Scope of this revision: **Photo-to-CAD** is the first capability used to prove the model end to
end. The rules apply to every capability added afterwards.

---

## 1. The six hard rules and what they mean here

| # | Cloud-vendor principle | Concrete meaning in 3DP Agent | Anti-pattern to avoid |
|---|---|---|---|
| 1 | API-first; control plane / data plane separation | The reconstruction capability exposes exactly one contract entry point. The control plane (submit, status, quota, billing) is decoupled from the data plane (which machine actually runs Meshroom). | Frontend calling a local script directly; UI hard-coupled to one engine. |
| 2 | Long-running task model (submit → poll / webhook) | Photo-to-CAD is inherently a minutes-long task. It must be modelled as a Job with event callbacks — never a synchronous blocking request. | A single `POST` that hangs for 90 seconds waiting for a result. |
| 3 | Multi-tenancy; usage record is the billing unit | Every request carries `tenant_id` / `workspace_id`. Every reconstruction emits one usage record (engine, wall time, image count, output bytes). | Logs only, no billable fact. |
| 4 | Standard protocols, no invented private protocols | OpenAPI 3.1 describes the contract; REST + JSON; events follow CloudEvents 1.0 semantics; auth uses OAuth2 / OIDC token exchange. | A bespoke interface only callable by our own SDK. |
| 5 | Embeddable and white-labellable | Two embedding forms: Web Component and iframe. Theme and language are injected by the host. Auth goes through token exchange, never a shared cookie. | Customers can only jump to a full-page redirect of our site. |
| 6 | Data sovereignty and portability | Storage behind an S3-compatible abstraction. All outputs in open formats (STEP / STL / 3MF / GLB). Customers can take away every intermediate and result. | Proprietary format lock-in; customer data cannot leave. |

### 1.7 Engineering discipline: **compatible means committed**

Once `v1` is published externally:

- A breaking change is **only** allowed in a new major version (`v2`). `v1` keeps working.
- `v1` is retained for **at least 12 months** after `v2` ships.
- Deprecation requires advance notice (a `Deprecation` / `Sunset` header plus a changelog entry).
- Additive changes are allowed in-place, but fields are only ever **added** — never removed,
  never retyped, never repurposed. Consumers must ignore unknown fields, and we must never
  depend on consumers failing on unknown fields.

This rule is repeated in `AGENTS.md` because it is a **commitment**, not a preference: an agent
that "cleans up" a published field name silently breaks customers.

---

## 2. v1 contract draft — Photo-to-CAD

### 2.1 Submit a reconstruction job

```
POST /v1/reconstructions
Authorization: Bearer <oidc-token>
Idempotency-Key: <client-generated-uuid>
Content-Type: application/json

{
  "tenant_id": "local",
  "workspace_id": "ws_123",
  "input": {
    "images": [
      { "asset_id": "ast_001", "role": "overview" },
      { "asset_id": "ast_002", "role": "detail" }
    ],
    "scale_reference": { "kind": "known_dimension", "known_mm": 120.5, "axis": "x" }
  },
  "output": { "formats": ["step", "stl", "glb"], "units": "mm" },
  "engine_hint": "meshroom",
  "webhook_url": "https://customer.example/hooks/3dp"
}

→ 202 Accepted
{ "job_id": "job_9f3", "status": "queued", "created_at": "2026-11-26T10:00:00Z" }
```

- `tenant_id` / `workspace_id` are optional on the wire; when absent the server fills them with
  `local`. They are never `null` in stored records.
- `engine_hint` is advisory only; the server may ignore it.
- Replaying the same `Idempotency-Key` returns the original job instead of starting a second
  reconstruction.

### 2.2 Poll a job

```
GET /v1/reconstructions/job_9f3
→ 200

{
  "job_id": "job_9f3",
  "status": "running",
  "progress": { "stage": "dense_reconstruction", "percent": 62 },
  "engine": { "provider": "meshroom", "version": "2023.3.0" },
  "outputs": [],
  "usage": { "gpu_seconds": 84, "images": 12 }
}
```

`status` ∈ `queued | running | succeeded | failed | cancelled`.

#### 2.2.0 Scale is calibrated against the caller's own length, or not claimed at all

Photogrammetry reconstructs up to similarity: the shape is right, the size is arbitrary. v1
therefore treats `scale_reference` as a geometry correction applied after reconstruction, not
as an engine hint — which is why it behaves identically for every provider.

- `known_dimension` — `known_mm` is the mesh extent along `axis` (`x` / `y` / `z`).
- `two_point` — `known_mm` is the distance between two mesh points.
- `reference_object` — the mesh is searched for a printed sheet of a standard size and that
  sheet's own long edge becomes the truth: `a4` is 297 x 210 mm (ISO 216), `card` is
  85.60 x 53.98 mm (ISO/IEC 7810 ID-1), selected by `spec_id` (omitted means "whichever
  known reference is found"). `known_mm` becomes optional here and only overrides a sheet
  that is not what it claims to be. Detection is purely geometric — normals, coplanarity,
  aspect ratio, rectangle fill — with no OCR, colour or texture matching, so it cannot read a
  label. A sheet that is folded, occluded beyond recognition, or absent fails with
  `REFERENCE_NOT_FOUND` instead of returning a guessed size, and the message carries the
  nearest candidate's ratios so the caller can see why it lost. The applied calibration is
  the same arithmetic as an explicit two-point reference between the detected long-edge
  endpoints and is reported as `source: two_point`.
- Anything else (notably `calibration_board`) returns `SCALE_REFERENCE_UNSUPPORTED`. Marker
  detection is unimplemented, and accepting the field while ignoring it would deliver a
  wrongly-sized part with millimetres written on it.
- A calibrated job reports `scale` (`source`, `known_mm`, `measured_mm`, `units`, `factor`,
  `applied_at`). A job without `scale` is at the engine's arbitrary scale and must not be
  read as millimetres.
- `known_mm` is always millimetres. The delivered mesh is numbered in `output.units`, and the
  two are reconciled in the same step: vertex multiplier is
  `(known_mm / measured_mm) / MM_PER_UNIT[units]` (`1` mm, `10` cm, `25.4` in). Calibration
  stays checkable after the fact — the mesh extent along `source` must equal
  `known_mm / MM_PER_UNIT[units]`. Applying only one of the two would hand back a part that is
  10x or 25.4x off while every field still looks correct, which is why `units` is reported
  next to `factor` rather than being left to the caller to remember.
- The engine's own mesh is kept beside the calibrated one (`*.unscaled.stl`), so a wrong
  `known_mm` is recoverable without re-running a multi-minute reconstruction.

#### 2.2.1 Outputs are open formats; STEP is derived, not emitted

Photogrammetry engines produce meshes (STL/GLB/OBJ/3MF). STEP is B-rep, so it can only be
*produced by conversion*, and conversion needs a CAD kernel that may not exist on the host. The
capability therefore separates the two kinds of output:

- **Engine outputs** — whatever the provider can emit; discoverable via `outputs` on
  `GET /v1/capabilities/reconstruction`.
- **Derived outputs** — `step`, advertised under `derived_outputs.step` with its availability
  and, when unavailable, the reason. A caller can decide *before* submitting whether to ask.

If STEP was requested and cannot be produced:

| When | Response |
|---|---|
| Kernel unavailable (known at submit) | `503 STEP_EXPORT_UNAVAILABLE`, no job created, nothing billable |
| Conversion fails after the engine finished | job `failed` with `STEP_EXPORT_FAILED`; the mesh outputs stay on the job and remain downloadable |

The second row is deliberate: reporting `succeeded` while the requested manufacturable format is
missing would be exactly the kind of comfortable lie this capability must never tell. Nothing
that was already produced is discarded.

### 2.3 Events (CloudEvents 1.0 semantics)

```json
{
  "specversion": "1.0",
  "type": "io.3dp.reconstruction.succeeded.v1",
  "source": "urn:3dp:capability:photo-to-cad",
  "id": "evt_77",
  "subject": "job_9f3",
  "data": {
    "outputs": [{ "format": "step", "asset_id": "ast_900" }],
    "usage": { "gpu_seconds": 131 }
  }
}
```

Event types always carry a `.v1` suffix. New fields may only be appended in a
backward-compatible way. `id` is stable per terminal transition, so a consumer that receives the
same event twice can drop the duplicate.

Delivery semantics in v0.1, stated precisely because they are easy to over-promise:

- **Callback targets are checked, not trusted.** `webhook_url` arrives from the caller and is
  dereferenced by this server, so it is treated as untrusted input:
  - At submit, non-HTTP(S) schemes, embedded credentials, IP literals and private-network names
    (`localhost`, `*.local`, `*.internal`, …) are refused with `400` and a `WEBHOOK_URL_*` code,
    before any job exists.
  - At delivery, the hostname is resolved and every returned address is checked. Loopback,
    RFC1918, link-local (which includes `169.254.169.254`), CGNAT, multicast, documentation and
    unspecified addresses are refused, and the outcome is recorded as a delivery error.
  - Refused targets produce no outbound request at all. A refusal is a delivery record, never a
    reason to change the job's status.
  - Redirects are never followed. A `3xx` is a failed delivery, not a hop to a host that skipped
    the check above.
  - Honest limit: the checked address is not pinned to the socket, so DNS rebinding is narrowed
    (every attempt re-resolves and re-checks all answers) rather than eliminated.
  - A self-hosted deployment that genuinely calls back into its own LAN can set
    `RECON_WEBHOOK_ALLOW_PRIVATE_TARGETS=1`. The default is closed.
- **One attempt per terminal transition.** `webhook_url` is accepted at submit, and the event is
  posted once when the job first reaches `succeeded` / `failed` / `cancelled`. Repeat polls do
  not re-deliver.
- **No automatic retry.** The outcome is recorded on the job as
  `webhook: { configured, last_delivery }`, and `last_delivery.status` is the honest answer.
  Durability belongs to the caller: polling `GET /v1/reconstructions/:job_id` is idempotent by
  construction, so a missed callback never loses the result.
- **A failed callback never fails the job.** The reconstruction did succeed; only the
  notification did not.
- **Signed, optionally.** `RECON_WEBHOOK_SECRET` enables an HMAC-SHA256 `x-3dp-signature`
  header computed over the raw body, so the receiver can reject forged events.
- **The URL is a bearer secret.** `webhook_url` is never echoed back by the API; only
  `webhook.configured` and the delivery record are visible.

### 2.4 Embedding

- `<tdp-workspace tenant="..." token="...">` Web Component, or an iframe plus a `postMessage`
  channel.
- The host enterprise signs short-lived tokens with its own IdP; we perform token exchange and
  share no cookies.
- Theme (brand colour, font) and language (the existing nine-locale i18n catalogue) are injected
  by the host.

### 2.5 Browser photo intake: a local helper, not a contract surface

The contract takes image *paths*; a browser only has bytes. `POST /v1/reconstructions/uploads`
is how those bytes become paths, and it is deliberately **not** part of the versioned contract —
it is a same-origin helper for this UI, with no tenant semantics and no stability promise.

It is still the one place an untrusted client can write to the host's disk, so it is bounded on
three axes:

| Budget | Default | Override | Refusal |
| --- | --- | --- | --- |
| Per photo | 48 MB | — | `413` from the body parser |
| Per session (bytes) | 512 MB | `RECON_UPLOAD_SESSION_QUOTA_BYTES` | `413 UPLOAD_SESSION_QUOTA_EXCEEDED` |
| Per session (files) | 200 | `RECON_UPLOAD_SESSION_QUOTA_FILES` | `413 UPLOAD_SESSION_QUOTA_EXCEEDED` |
| All sessions (bytes) | 4 GB | `RECON_UPLOAD_TOTAL_QUOTA_BYTES` | `507 UPLOAD_STORAGE_QUOTA_EXCEEDED` |

Setting a budget to `0` disables it. The session quota alone is not a storage policy: omitting
`x-session-id` mints a fresh directory per request, which is why the process-wide budget exists.

Known limits, stated rather than papered over:

- The total is measured once (on the first upload) and then kept by delta, in memory. A second
  process writing to the same `uploads/` tree is not accounted for, and a restart re-measures
  only what is still on disk.
- Everything is serialised behind one lock, so concurrent uploads cannot both pass the same
  check. That is correctness for a burst of tens of photos, not a throughput strategy.
- Deleting a session directory out from under a running process leaves the counter high until
  the next restart. The counter never refunds.
- A public deployment still wants request-rate limiting and a disk quota at the reverse proxy:
  these budgets bound *this* process, not the filesystem.

---

## 3. Engine adapter layer (Meshroom is not the architecture)

```ts
export interface ReconstructionProvider {
  readonly id: string;
  readonly version: string;
  capabilities(): ProviderCapabilities;
  submit(job: ReconstructionJob, ctx: JobContext): Promise<{ providerJobId: string }>;
  status(providerJobId: string): Promise<ProviderStatus>;
  cancel(providerJobId: string): Promise<void>;
  collect(providerJobId: string): Promise<ReconstructionOutput[]>;
}
```

- `meshroom` (AliceVision, MIT/BSD-family) is **one implementation**, run as a separate process.
- `apple` (Object Capture, macOS 12+) is a second implementation, also a separate process. It was
  added because Meshroom stopped shipping a macOS build and COLMAP's dense stereo needs CUDA, so
  on Apple silicon neither older option could actually turn photos into a mesh. Swapping it in
  changed no request, no response and no frontend code — which is the whole point of this layer.
- `colmap` (BSD-3) remains for CUDA hosts. Where its build has no GPU support it reports itself
  unavailable rather than accepting work it would abort halfway through.
- `scanruler` (occt-wasm) is another candidate.
- Changing the engine changes no external contract and no frontend code.

**Availability is measured, never assumed.** Every provider answers `GET /v1/capabilities/reconstruction`
from what it can verify on the host — binary present, toolchain present, GPU support present — and
reports `available: false` with a machine-readable reason otherwise. A missing engine is a 503
`ENGINE_NOT_AVAILABLE`, never a fabricated job, progress bar or output file.

**Licence boundary.** The contract layer contains no AGPL code. AGPL-licensed engines may only
be reached across a process boundary (CLI or HTTP) as an independent provider, so the licence
cannot propagate into the main product.

**Data-plane separability.** `RECON_PROVIDER` selects the implementation at boot. A local
provider runs the engine on this machine; a remote provider forwards the same job payload to an
external service. Because the job payload is already standard, moving the data plane off-box
requires no contract change. This machine defaults to `apple` on macOS (the only engine here that
can actually produce a mesh) and to `meshroom` elsewhere; `RECON_PROVIDER=colmap` remains
selectable for CUDA hosts. A platform default is a boot-time choice, not a silent fallback: the
selected engine still reports its own availability truthfully, and an unavailable engine refuses
the job with `ENGINE_NOT_AVAILABLE`.

---

## 4. Do now vs. deliberately later

**Do now — cheap now, impossible to retrofit later:**

1. Job model with versioned event type names (`*.v1`).
2. `tenant_id` / `workspace_id` present in every request context (defaulting to `local`).
3. Usage record persisted, even if it is only JSONL today.
4. Provider interface abstraction, even with a single Meshroom implementation.
5. `openapi.v1.yaml` kept in-repo and validated in CI.

**Explicitly later — placeholder in the contract only, no implementation:**

- Real multi-tenant isolation, quota limiting, billing integration.
- Cloud object storage, cross-region replication.
- White-label Web Component and IdP token exchange.

Recording a placeholder here is not permission to fake the capability. An endpoint that returns
a stub success is worse than an endpoint that is honestly absent.

---

## 5. Acceptance checklist

- [ ] `openapi.v1.yaml` lints clean and every schema carries an `example`.
- [ ] Contract tests: every provider implementation passes the same suite.
- [ ] A request without `tenant_id` defaults to `local` and never 500s.
- [ ] A replayed `Idempotency-Key` does not start a second reconstruction.
- [ ] All three output formats (STEP / STL / GLB) are downloadable without logging into our UI.
- [ ] Event redelivery is idempotent (same `id` processed once).
- [ ] Missing engine binary produces an explicit, machine-readable capability error — never a
      fabricated success.

---

## 6. Revision history

| Version | Date | Change |
|---|---|---|
| v0.1 | 2026-11-26 | Initial draft. Photo-to-CAD as first capability; six hard rules; provider abstraction; tenant field reservation. |
| v0.2 | 2026-11-26 | Added: STEP as a derived output with its own availability channel and two refusal paths; webhook delivery semantics (one attempt, no retry, signed, URL never echoed); `derived_outputs` on the capability descriptor. Additive only — no v1 field changed meaning. |
| v0.3 | 2026-11-26 | Added: `known_dimension` / `two_point` scale calibration applied as a post-reconstruction geometry correction, with `scale` reported on the job and the engine mesh preserved as `*.unscaled.stl`. `scale.units` ties the calibrated geometry to `output.units`, so a mesh is never numbered in one unit and labelled in another. `calibration_board` still returns `SCALE_REFERENCE_UNSUPPORTED` rather than being silently ignored. Additive only — the only new enum members are `scale_reference.kind` values, plus `scale.units`. |
| v0.4 | 2026-12-04 | Added: `scale_reference.kind=reference_object` with `spec_id` (`a4` / `card`), calibrating from a printed sheet of standard size detected in the mesh geometry; `REFERENCE_NOT_FOUND` added to the error codes. `known_mm` becomes optional for this kind only — it stays required by `known_dimension` and `two_point`, which OpenAPI cannot express conditionally, so it is documented per kind rather than in `required`. `calibration_board` still returns `SCALE_REFERENCE_UNSUPPORTED`. Additive only — no existing field changed meaning, though one published example had been showing the unsupported `calibration_board` kind and now shows `reference_object`. |
*（内容由AI生成，仅供参考）*
