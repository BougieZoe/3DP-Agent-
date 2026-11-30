---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 60511e479f736a9399334d56570e10ac_f5c3ca0eeca411f1a20652540072b1e8
    ReservedCode1: bg8XJzEFtuUCyvRRzJd0v7aBS9jKtBWuZhnVHeAF/kFee3zHHAn7chybmQcOzeYr0LPZl+QPxJ+8cVOsISpG2FN+s/BtjDNBlGmFZoe5zZWamtPb+ZQRWjwg6n0xt8TKw2CwnsHYmmN/nA9CyinWBrm9W1OLLUkHdjDMwXD2DZhp1zSu8+DqjJWIW58=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 60511e479f736a9399334d56570e10ac_f5c3ca0eeca411f1a20652540072b1e8
    ReservedCode2: bg8XJzEFtuUCyvRRzJd0v7aBS9jKtBWuZhnVHeAF/kFee3zHHAn7chybmQcOzeYr0LPZl+QPxJ+8cVOsISpG2FN+s/BtjDNBlGmFZoe5zZWamtPb+ZQRWjwg6n0xt8TKw2CwnsHYmmN/nA9CyinWBrm9W1OLLUkHdjDMwXD2DZhp1zSu8+DqjJWIW58=
---

# CAD Red Lines

Non-negotiable constraints for the CAD capability. Violating any item is a
defect, not a trade-off.

## R1 — Engine license boundary

- OpenSCAD is GPL-2.0. It may be spawned as an external binary. It must never be
  imported, linked, or vendored into application code.
- OCCT is LGPL-2.1. Link dynamically against an unmodified build. Never patch
  OCCT in-tree.
- `cadquery-ocp-novtk` metadata says Apache-2.0; the bundled OCCT libraries are
  still LGPL-2.1. Do not represent the kernel as permissively licensed.
- Every engine invocation runs in a subprocess and records
  `EngineIdentity.invocation` and `EngineIdentity.license`.
- Adding any GPL-family engine requires an explicit owner decision recorded in
  `docs/architecture/`. Silence is a prohibition.

Reference: `docs/architecture/CAD_LICENSE_MATRIX.md`.

## R2 — Contract compatibility

- v1 routes are mounted at `/api/cad/v1`. Existing field names, types and
  semantics are frozen.
- Breaking changes open a new version. The superseded version stays served for
  twelve months with a dated deprecation notice.
- Removed capability means removed route. Never repurpose an existing route for
  different semantics.
- `contractVersion` is written into every `JobRecord` at acceptance time.

Reference: `docs/architecture/CAD_CAPABILITY_CONTRACT_V1.md`.

## R3 — Artifact integrity

- Every artifact carries `sha256`, `sizeBytes`, `mediaType` and `retention`.
  No exceptions, including inline payloads.
- `local` transport requires the literal `devOnly: true` and must never reach a
  persisted record or a production response.
- `remote` transport requires `https` and a parseable `expiresAt`.
- A derived format (`stl`, `glb`, `3mf`, `gcode`) is never treated as an
  editable source. Only `step-ap214` is re-editable.

## R4 — Sandbox

- The static source scan and the `ulimit` wrapper are permanent. Removing,
  weakening, or bypassing either is a red-line violation.
- Current ceilings: 2 GB address space, 120 s CPU, 100 MB output files.
- A sandbox rejection returns `SANDBOX_VIOLATION` and is not retried.
- No engine may run with the caller's full process privileges.

## R5 — Honest availability

- No capability may report `available` without a measured `engineVersion`.
- An absent engine returns `ENGINE_NOT_AVAILABLE`. It must not fabricate a job,
  progress, outputs, or a health signal.
- `JobRecord.engine.version` is the version probed at execution time, never a
  static placeholder.
- Progress `percent` is monotonic. A decreasing percent is a defect.

## R6 — Branch and remote discipline

- `main` is read-only for this work. All changes live on a feature branch.
- No force-push. No rewriting published history.
- No push, tag, or release without an explicit instruction.

## R7 — Language and documentation hygiene

- All technical documents, code comments, docstrings, commit subjects and
  identifiers under `docs/`, `shared/`, `server/` and `client/` are written in
  English. UI copy stays in the product's locale and is the only exception.
- Documents record decisions, contracts and constraints. They do not record
  session narrative, personal commentary, or process history.
- No mixed-language sentences. One sentence, one language.

## R8 — Data hygiene

- Runtime output (`server/data/`, `.cad-bridge/runs/`, uploads, `work/`) is not
  version-controlled. Only schemas and fixtures are tracked.
- No credentials, keys or tokens in tracked files. Configuration is injected via
  environment variables.

## R9 — No engine credentials through the contract
- `engineConfig` exists only so a loopback desktop client can hand the local engine its LLM
  binding. It is not part of the public contract and cannot be relied on by external
  callers.
- The gateway forwards exactly `llm` and `llmCandidates` from that field and drops the
  rest. Adding a key to the allowlist requires a red-line review.
- A hosted deployment must ignore `engineConfig` and hold the binding server-side. API
  keys, tokens and provider secrets never travel in a browser payload to a non-loopback
  origin.
- Job records echo the engine identity (`name`, `version`, `license`, `invocation`) and
  never echo the configuration used to reach it.

## Enforcement

| Red line | Enforced by |
| --- | --- |
| R1 | `EngineIdentity` required on every job; license matrix review |
| R2 | `CAD_CONTRACT_VERSION`, route table, `resolveRequestVersion` |
| R3 | `validateArtifactRef`, `isDevOnlyArtifact`, artifact schema tests |
| R4 | `scanSourceSafety`, `createSandboxEnv`, `SANDBOX_*` constants |
| R5 | `validateDescriptor`, `isUsable`, `applyProgress` |
| R6 | review process |
| R7 | review process |
| R8 | `.gitignore`, review process |
| R9 | `ENGINE_CONFIG_KEYS` allowlist in `server/cadGateway.ts`, review process |
*（内容由AI生成，仅供参考）*
