---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 60511e479f736a9399334d56570e10ac_f12a3541eca411f1a20652540072b1e8
    ReservedCode1: 61Y6LdoirFZ7ECgvbT3lSTM2ZtZECzd+B7U7wf+5A7YFICLhlaux8SueHVMV/4Ko3m8iVkJx8aJ2SZQUrkljLhmlhvn0pROiz3/hDpVsiyR6QRpdXcq+VwXiusgOBqkQfLCyqR/gRo5h51gtwHWoHfbWuP1WouslKIo5B1Q5WEKMO1aKTqmTdKJ+nIQ=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 60511e479f736a9399334d56570e10ac_f12a3541eca411f1a20652540072b1e8
    ReservedCode2: 61Y6LdoirFZ7ECgvbT3lSTM2ZtZECzd+B7U7wf+5A7YFICLhlaux8SueHVMV/4Ko3m8iVkJx8aJ2SZQUrkljLhmlhvn0pROiz3/hDpVsiyR6QRpdXcq+VwXiusgOBqkQfLCyqR/gRo5h51gtwHWoHfbWuP1WouslKIo5B1Q5WEKMO1aKTqmTdKJ+nIQ=
---

# CAD Capability Contract v1

External contract for CAD capabilities exposed by 3DP Agent.
Implementation: `shared/domain/cad/v1/`.

## 1. Scope

This contract defines how an external consumer — a first-party UI, a partner
service, or an embedded white-label instance — submits CAD work and receives
artifacts. It is independent of which engine performs the work.

Three guarantees:

1. A caller written against v1 keeps working across engine swaps.
2. Every long-running operation is addressable, pollable and cancellable.
3. Every returned file is verifiable and has a stated lifetime.

## 2. Surface

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/cad/v1/capabilities` | GET | Enumerate capabilities and measured availability |
| `/api/cad/v1/generate` | POST | Submit a generation request |
| `/api/cad/v1/edit` | POST | Submit a parametric edit against an existing model |
| `/api/cad/v1/jobs/:jobId` | GET | Poll job state, progress and outputs |
| `/api/cad/v1/jobs/:jobId/cancel` | POST | Request cancellation |
| `/api/cad/v1/artifacts/:sha256` | GET | Fetch an artifact by content address |
| `/api/cad/v1/health` | GET | Liveness of the gateway itself |

Version pinning: send `x-cad-contract-version: v1`. Absent header resolves to
the current version. An unknown version returns `UNSUPPORTED_CONTRACT_VERSION`.

## 3. Artifact reference

An artifact is never a bare URL. It is an `ArtifactRef` with mandatory
integrity and lifetime metadata:

```text
role        primary | sidecar
format      step-ap214 | binary-stl | ascii-stl | gltf-binary | 3mf | gcode | json-report
units       mm
location    ArtifactTransport
sizeBytes   integer
sha256      64 lowercase hex
mediaType   MIME type
retention   job-scoped | session | persistent
```

`ArtifactTransport` is an exhaustive union with no implicit case:

```text
inline   { encoding: 'base64', bytes }     payload in the response
remote   { url, expiresAt }                https only, deadline mandatory
local    { path, devOnly: true }           dev/debug only, literal-typed
```

Design constraints enforced by `validateArtifactRef`:

- `inline` requires the payload in `bytes`; the caller never infers it.
- `remote` requires `https` and a parseable `expiresAt`.
- `local` requires the literal `devOnly: true`, so a production path cannot
  accept a filesystem path without an explicit widening.
- `sha256` and `sizeBytes` are mandatory on every transport, enabling
  integrity verification, deduplication and pre-download quota checks.

Derived formats (`binary-stl`, `gltf-binary`, `3mf`, `gcode`) are tessellations.
`step-ap214` is the only re-editable source. Use `isEditableArtifact` rather
than comparing format strings at call sites.

`json-report` carries structured findings rather than geometry, so `units` is
not meaningful for it and it must never be fed back into an edit. It exists so
analysis capabilities such as `cad.analyze.printability` can declare a real
output instead of an empty `produces` list.

## 4. Jobs

Any work that cannot complete inside a request timeout runs as a job.

State machine:

```text
queued ──▶ running ──▶ succeeded ──▶ expired
   │           ├────▶ failed ──────▶ expired
   └───────────┴────▶ cancelled ───▶ expired
```

Transition legality is data (`JOB_TRANSITIONS`), not convention. An illegal
transition returns `ILLEGAL_JOB_TRANSITION`.

`JobRecord` carries:

- `id`, `capabilityId`, `contractVersion`
- `state`, `progress` (monotonic `percent`, updated on every transition)
- `engine` — name, exact version probed at execution time, license, and
  invocation mode. The recorded version is the one that actually ran; it is
  never a static placeholder.
- `outputs` — `ArtifactRef[]`, populated only on `succeeded`
- `error` — `CadErrorBody`, populated only on `failed`
- `idempotencyKey` — resubmitting the same key returns the same job
- `createdAt`, `updatedAt`, `expiresAt`

Submission returns `JobAccepted` with a `pollAfterMs` hint. Callers must not
poll faster than the hint.

## 5. Capabilities

`CapabilityDescriptor` makes a capability discoverable without documentation:

```text
id                          dotted, stable, e.g. cad.generate.step
version                     semantic version of behaviour
contractVersion             v1
summary                     one line
mode                        sync | job
produces / consumes         artifact formats
limits                      memoryMiB, cpuSeconds, outputBytes, inputBytes
engineName                  engine identity, version reported per execution
availability                available{engineVersion} | unavailable{reason}
supportedContractVersions   ['v1']
```

`availability` is measured, never declared. A descriptor claiming `available`
must report the probed `engineVersion`; otherwise `validateDescriptor` rejects
it. An engine that is not installed is reported as `unavailable` and its routes
return `ENGINE_NOT_AVAILABLE`. No capability may fabricate progress, outputs or
a health signal on behalf of an absent engine.

## 6. Errors

Errors are branchable by `code`. The full set lives in `CAD_ERROR_CODES`.
`retryable` is part of the payload; `RETRYABLE_ERROR_CODES` is the source of
truth. Callers must not parse `message`.

## 7. Versioning

`VersionChangeClass` governs what a change is allowed to do:

| Class | Examples | Version effect |
| --- | --- | --- |
| `additive` | new optional field, new error code, new capability | same version |
| `breaking` | field removal, semantic change, tightened validation | new major version |
| `editorial` | message text, documentation | same version |

Deprecation rule: a superseded version stays served for at least
`CAD_DEPRECATION_WINDOW_MONTHS` (12) months, carrying a dated notice in its
descriptor, before removal.

## 8. Resource limits

The executor enforces ceilings at the process boundary, not inside the code it
runs. Current values, mirrored in `CapabilityLimits`:

| Limit | Value | Enforced by |
| --- | --- | --- |
| Address space | 2 GB | `ulimit -v` in the sandbox wrapper |
| CPU wall clock | 120 s | `ulimit -t`, SIGKILL on expiry |
| Output bytes | 100 MB | `ulimit -f` |

`ulimit` is per-process and per-uid, does not survive a child re-exec that drops
limits, and cannot express memory bandwidth or GPU budgets. The gateway therefore
spends the advertised budget itself, in `server/cadLimits.ts`:

| Budget field | Checked at | Effect |
| --- | --- | --- |
| `inputBytes` | before a job exists | `413 RESOURCE_LIMIT_EXCEEDED`, with the budget echoed in `details` |
| `cpuSeconds` | engine call deadline | wall-clock deadline derived from the CPU budget (floor 1 s) |
| `outputBytes` | after artifacts are published, before `succeeded` | job fails with `RESOURCE_LIMIT_EXCEEDED` |
| `memoryMiB` | not re-checked | mirrors the sandbox ceiling; one source of truth, see `CAD_LIMITS` |

`cpuSeconds` is a CPU budget while the deadline is wall clock. Using one as the
other is the conservative direction: the deadline expires before the CPU budget
can be exhausted, so an engine can never run longer than its descriptor claims.
The JSON parser ceiling is derived from `CAD_LIMITS.inputBytes` so a body that is
too large to parse and a body that is too large to forward fail for the same
reason.

### Engine timing observations

`cpuSeconds` is an advertised ceiling, not a measured characteristic. Every engine
invocation in `server/cadGateway.ts` is wrapped by `timedEngineCall`
(`server/cadEngineTiming.ts`), which records wall-clock duration, outcome, and
whether the call consumed its deadline. `GET /api/cad/v1/ops/engine-timings`
exposes the per-capability aggregate: run counts, average, p50/p95 over the newest
50 samples, max, and timeout rate.

Two properties are deliberate. The read-out is not part of this contract — no
descriptor declares it, nothing client-facing depends on it, and it can be dropped
without a version bump. And the wrapper is observation only: it rethrows the
engine error unchanged, so the failure semantics and the deadline in force are
exactly what the sections above describe.

Changing `cpuSeconds` is a data decision. Read this endpoint after real jobs have
run before editing the table above.

## 9. Out of scope for v1

- Multi-tenant authentication and quota accounting.
- Server-sent events or websocket progress streaming.
- Cost accounting per artifact.
- Cross-region artifact replication.

All four are additive and reserved for v1.x without breaking this contract.

## 10. Implementation status

| Area | State | Note |
| --- | --- | --- |
| Contract types | implemented | `shared/domain/cad/v1/`, strict-mode clean |
| Version gate | implemented | rejects unknown `x-cad-contract-version` |
| Capability discovery | implemented | live probes; `available` carries the probed version |
| Job lifecycle | implemented | in-process store, monotonic progress, legal transitions enforced |
| Artifact addressing | implemented with config gate | content-addressed store; STEP/STL publish as `remote` when an https origin is configured, otherwise STEP degrades to `local` + `devOnly` |
| `cad.generate.step` | implemented via legacy adapter | folds `/api/cad/generate` into a job |
| `cad.edit.step` | implemented via legacy adapter | folds `/api/cad/generate/edit` into a job |
| `cad.analyze.printability` | declared, not routed | descriptor published, discovery reports `unavailable` with the real reason, so `isUsable` is false |
| `cad.mesh.convert` | declared, not routed | same as above; no executor exists in v1 |
| Limit enforcement | implemented | `server/cadLimits.ts`; input, deadline and output budgets are enforced, see §8 |
| Engine timing | implemented | `server/cadEngineTiming.ts`; per-capability durations at `GET /ops/engine-timings`, see §8 |
| Artifact pruning | implemented | `prune()` runs on a 10-minute timer in `server/index.ts`, unref'd so it never pins the process |
| Client SDK | implemented | `client/src/lib/cadClient.ts` is the only CAD transport in the UI |
| UI adoption | implemented | `contractAdapter` + `adapterChain`; contract preferred, legacy bridge as fallback |
| Job durability | not implemented | jobs are lost on restart; see §9 |

### Artifact materialization

`server/cadArtifactStore.ts` copies a payload out of the engine's run directory into a
content-addressed store and recomputes `sha256` and `sizeBytes` from the bytes on disk.
Upstream size/hash fields are advisory only, so a stale legacy manifest cannot poison the
contract.

| Variable | Default | Meaning |
| --- | --- | --- |
| `CAD_ARTIFACT_DIR` | `<cwd>/.cad-artifacts` | store root, gitignored |
| `CAD_ARTIFACT_PUBLIC_BASE_URL` | unset | https origin used to build shareable URLs; non-https values are ignored |
| `CAD_ARTIFACT_TTL_MS` | `3600000` | lifetime of a stored payload |
| `CAD_ARTIFACT_MAX_BYTES` | `536870912` | per-artifact size ceiling |

The store is an interface (`ArtifactStore`) with one local implementation. An
object-storage backend replaces it without touching the contract or the gateway.
`GET /api/cad/v1/artifacts/{sha256}` serves the same URL shape for every transport, so a
caller never branches on `inline` / `remote` / `local`.

### Client adoption

The UI reaches the contract through `client/src/design/generator/contractAdapter.ts`,
which implements the existing `GeneratorAdapter` lifecycle, so `generateDesign()` keeps
owning the poll budget and the inbound STL contract while the transport underneath it
becomes versioned. `adapterChain.ts` selects a generator at submit time and pins each job
to the adapter that accepted it: the contract is tried first, and a box without the v1
gateway falls through to the legacy bridge unchanged.

Two UI call sites moved off legacy endpoints:

| Was | Now |
| --- | --- |
| `GET /api/cad/generate/health` for engine readiness | `GET /api/cad/v1/capabilities`, gated on `cad.generate.step` |
| `GET /api/cad/generate/{runId}/step` for STEP download | `GET /api/cad/v1/jobs/{jobId}` → `readArtifact()`, falling back to the run-scoped endpoint |

Engine readiness is read from the capability registry rather than a bespoke health probe:
the registry is the contract's own answer to "can this host generate", and it names the
engine version that will actually run the job.

### Client-supplied engine configuration

The engine rejects a request carrying neither an LLM binding nor an explicit
`generatorSource`, so a desktop build has to hand the local server its LLM config. `POST
/api/cad/v1/generate` accepts that binding in an `engineConfig` field, and the gateway
lifts exactly two keys (`llm`, `llmCandidates`) out of it before forwarding to the engine.
Everything else in the field is dropped, so it cannot be used as a generic body override.

This is a loopback escape hatch, not a contract feature (see R9). A hosted deployment must
ignore `engineConfig` and hold the binding server-side; API keys do not belong in a
browser payload.

### Known deviations

1. **STEP transport depends on configuration.** Materialization runs unconditionally, but
   a shareable URL is only emitted when `CAD_ARTIFACT_PUBLIC_BASE_URL` is an https origin —
   the contract rejects anything else, and an unreachable URL would be worse than an honest
   `local`. Without that variable STEP stays `local` with `devOnly: true`, and clients
   outside the host must treat it as unavailable rather than as a path to read.
2. **Legacy field names.** The legacy payload carries STL bytes at the top level
   (`stlBase64`) while its `inline-bytes` artifact entry carries no bytes at all. The
   adapter resolves this; the v1 contract never exposes that split.
3. **Cancellation is cooperative.** In-flight Python execution is not interrupted; the
   job is marked `cancelled` and its outputs are dropped.
4. **Store retention is scheduled but coarse.** `prune()` runs every 10 minutes, which is
   shorter than the shortest TTL, so an expired payload is never served; expiry is still
   also enforced on read.
5. **STEP re-read targets the most recent job.** `downloadSTEP()` reads the STEP artifact
   of the last contract job. A failed re-read falls back to the run-scoped legacy endpoint
   and never fabricates a file.

### Transitional structure

`cadGateway` is a strangler façade: it owns the contract, and delegates execution to the
existing bridge through a single adapter (`callLegacyBridge`). Replacing that adapter with
an in-process executor is a non-breaking change, because no caller observes it.
*（内容由AI生成，仅供参考）*
