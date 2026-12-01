---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 60511e479f736a9399334d56570e10ac_f8ae9f65eca411f1961f525400f8a581
    ReservedCode1: YvNZTyflozl95Ds800lW3wHFRZUAuVJC0R7s3uzgMv7WBjyvaXD3QgR1ZORPje9rIFPlMIv/kzGKlrwWj/P6wY9aqYuGe+XJlrkJvP5t20WnkGLLKzfk3mUonOzJB1/oZt9+GnW9IX5HzodVkZAjgcZaIBwhH9B+xITHowSLVKRkW57NT6hhOV3h1lc=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 60511e479f736a9399334d56570e10ac_f8ae9f65eca411f1961f525400f8a581
    ReservedCode2: YvNZTyflozl95Ds800lW3wHFRZUAuVJC0R7s3uzgMv7WBjyvaXD3QgR1ZORPje9rIFPlMIv/kzGKlrwWj/P6wY9aqYuGe+XJlrkJvP5t20WnkGLLKzfk3mUonOzJB1/oZt9+GnW9IX5HzodVkZAjgcZaIBwhH9B+xITHowSLVKRkW57NT6hhOV3h1lc=
---

# CAD Engine License Matrix

Measured 2026-11-30 from PyPI metadata, GitHub license endpoints and upstream
`COPYING` / `LICENSE` files. Re-verify before any dependency upgrade.

## Matrix

| Component | Version | License | Source of truth | Contagion | Verdict |
| --- | --- | --- | --- | --- | --- |
| build123d | 0.13.0 | Apache-2.0 | PyPI `license` + classifier | None | Adopt |
| cadquery-ocp-novtk | 8.0.1.1 | Apache-2.0 (binding) | PyPI `license` + classifier | None on the binding, LGPL on the wrapped OCCT | Adopt via subprocess |
| OpenCascade (OCCT) | 7.9.x | LGPL-2.1 | `Open-Cascade-SAS/OCCT` license endpoint, `LICENSE_LGPL_21.txt` | Weak, file-level | Adopt unmodified, dynamic link only |
| pythonocc-core | 0.16 | LGPL | PyPI `license` field | Weak, file-level | Fallback only |
| OpenSCAD | master | GPL-2.0 | `COPYING` — GPL v2 text with a CGAL linkage exception | Strong, process-wide | Subprocess only |
| nTop | closed | Proprietary | vendor | N/A | Not adopted |

## Findings that matter

**OpenSCAD is GPL-2.0, not LGPL.** GitHub's license endpoint reports
`NOASSERTION` because `COPYING` opens with a CGAL exception clause, but the body
is GNU GPL Version 2. Importing or linking OpenSCAD code into the application
would place the combined work under GPL-2.0. Calling the `openscad` binary as an
external process is mere aggregation under the GPL's own terms and does not
propagate. Rule: **the OpenSCAD binary may be spawned, never imported.**

**OCCT is LGPL-2.1.** Dynamic linking with an unmodified OCCT is permitted for a
closed-source product, provided recipients can relink against a modified OCCT.
Modifying OCCT source triggers publication obligations for those modifications.
Rule: **never patch OCCT in-tree; vendor the unmodified build.**

**`cadquery-ocp-novtk` reports Apache-2.0.** That covers the Python binding. The
bundled `libTK*.dylib` files are OCCT builds and remain LGPL-2.1. The wheel's
metadata is not a blanket Apache grant over the geometry kernel. Rule: **treat
the distribution as Apache-2.0 binding plus LGPL-2.1 kernel.**

## Boundary rules

1. Every engine runs in a subprocess. No engine library is imported into the
   Node process.
2. `EngineIdentity.invocation` records how the engine was reached. A job that
   cannot state its invocation mode is malformed.
3. `EngineIdentity.license` records the SPDX id actually in force for that
   execution.
4. Adding a GPL-family engine requires an explicit owner decision and a written
   justification in `docs/architecture/`. Absence of a decision means the
   default prohibition applies.

## Re-verification commands

```bash
curl -s https://pypi.org/pypi/build123d/json | jq -r '.info.license'
curl -s https://pypi.org/pypi/cadquery-ocp-novtk/json | jq -r '.info.license'
curl -s https://api.github.com/repos/Open-Cascade-SAS/OCCT | jq -r '.license.spdx_id'
curl -s https://raw.githubusercontent.com/OpenSCAD/OpenSCAD/master/COPYING | head -20
```
*（内容由AI生成，仅供参考）*
