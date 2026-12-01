/**
 * CAD Capability Registry (L1).
 *
 * Single source of truth for what CAD capabilities exist and whether their
 * backing engine is actually usable. Availability is measured by probing the
 * engine, never declared. An unprobeable engine is reported as unavailable.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  CapabilityDescriptor,
  CapabilityLimits,
  CapabilityAvailability,
} from '../shared/domain/cad/v1';
import { validateDescriptor } from '../shared/domain/cad/v1';
import {
  SANDBOX_CPU_S,
  SANDBOX_FILE_KB,
  SANDBOX_MEM_KB,
} from './cadSandbox';

const execFileAsync = promisify(execFile);

/** Mirrors the sandbox ceilings so discovery and enforcement cannot drift. */
export const CAD_LIMITS: CapabilityLimits = {
  memoryMiB: Math.round(SANDBOX_MEM_KB / 1024),
  cpuSeconds: SANDBOX_CPU_S,
  outputBytes: SANDBOX_FILE_KB * 1024,
  inputBytes: 2 * 1024 * 1024,
};

const PROBE_TIMEOUT_MS = 15_000;
const PROBE_CACHE_MS = 60_000;

interface ProbeResult {
  availability: CapabilityAvailability;
  cachedAt: number;
}

const probeCache = new Map<string, ProbeResult>();

function resolvePython(): string {
  if (process.env.CAD_BRIDGE_PYTHON) return process.env.CAD_BRIDGE_PYTHON;
  const venv = path.join(process.cwd(), '.cad-bridge', '.venv', 'bin', 'python');
  return existsSync(venv) ? venv : 'python3';
}

async function probePythonPackage(
  moduleName: string,
): Promise<CapabilityAvailability> {
  const checkedAt = new Date().toISOString();
  const script =
    `import importlib.metadata as m, sys\n` +
    `try:\n` +
    `    print(m.version(${JSON.stringify(moduleName)}))\n` +
    `except Exception:\n` +
    `    sys.exit(2)\n`;
  try {
    const { stdout } = await execFileAsync(resolvePython(), ['-c', script], {
      timeout: PROBE_TIMEOUT_MS,
    });
    const version = stdout.trim();
    if (!version) {
      return { status: 'unavailable', checkedAt, reason: 'probe returned no version' };
    }
    return { status: 'available', checkedAt, engineVersion: version };
  } catch (err) {
    const reason =
      err instanceof Error && 'code' in err && err.code === 2
        ? `${moduleName} is not installed`
        : `probe failed: ${err instanceof Error ? err.message : String(err)}`;
    return { status: 'unavailable', checkedAt, reason };
  }
}

async function probeBinary(
  binaryName: string,
  args: string[],
): Promise<CapabilityAvailability> {
  const checkedAt = new Date().toISOString();
  try {
    const { stdout, stderr } = await execFileAsync(binaryName, args, {
      timeout: PROBE_TIMEOUT_MS,
    });
    const match = `${stdout}\n${stderr}`.match(/\d+\.\d+(\.\d+)?/);
    if (!match) {
      return { status: 'unavailable', checkedAt, reason: 'probe returned no version' };
    }
    return { status: 'available', checkedAt, engineVersion: match[0] };
  } catch (err) {
    return {
      status: 'unavailable',
      checkedAt,
      reason: `binary unavailable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function cachedProbe(
  engineKey: string,
  probe: () => Promise<CapabilityAvailability>,
): Promise<CapabilityAvailability> {
  const hit = probeCache.get(engineKey);
  if (hit && Date.now() - hit.cachedAt < PROBE_CACHE_MS) {
    return hit.availability;
  }
  const availability = await probe();
  probeCache.set(engineKey, { availability, cachedAt: Date.now() });
  return availability;
}

/** Engine probes keyed by engine name. Extend when a new engine is adopted. */
const ENGINE_PROBES: Record<string, () => Promise<CapabilityAvailability>> = {
  build123d: () => cachedProbe('build123d', () => probePythonPackage('build123d')),
  occt: () => cachedProbe('occt', () => probePythonPackage('cadquery-ocp-novtk')),
  openscad: () => cachedProbe('openscad', () => probeBinary('openscad', ['--version'])),
};

interface RegistryEntry {
  id: string;
  version: string;
  summary: string;
  mode: 'sync' | 'job';
  produces: CapabilityDescriptor['produces'];
  consumes: CapabilityDescriptor['consumes'];
  engineName: string;
}

const REGISTRY: RegistryEntry[] = [
  {
    id: 'cad.generate.step',
    version: '1.0.0',
    summary: 'Author B-rep geometry from a natural-language prompt and return STEP plus a mesh sidecar.',
    mode: 'job',
    produces: ['step-ap214', 'binary-stl'],
    consumes: [],
    engineName: 'build123d',
  },
  {
    id: 'cad.edit.step',
    version: '1.0.0',
    summary: 'Apply a parametric edit to an existing STEP model and return the new revision.',
    mode: 'job',
    produces: ['step-ap214', 'binary-stl'],
    consumes: ['step-ap214'],
    engineName: 'build123d',
  },
  {
    id: 'cad.analyze.printability',
    version: '1.0.0',
    summary: 'Run manufacturability analysis over a mesh and return structured findings.',
    mode: 'sync',
    produces: ['json-report'],
    consumes: ['binary-stl', 'ascii-stl', '3mf'],
    engineName: 'occt',
  },
  {
    id: 'cad.mesh.convert',
    version: '1.0.0',
    summary: 'Convert between B-rep and mesh formats using an external engine binary.',
    mode: 'sync',
    produces: ['binary-stl', 'gltf-binary', '3mf'],
    consumes: ['step-ap214', 'binary-stl'],
    engineName: 'openscad',
  },
];

/** Absolute path to the OpenSCAD binary, when present. Subprocess use only. */
/**
 * Capabilities that are declared in v1 but have no routed executor yet.
 *
 * Discovery must not advertise what the gateway cannot serve: a caller that
 * sees `available` here would send a request that 404s. These entries keep their
 * descriptor (the contract shape is published) while reporting unavailable with
 * the real reason, so `isUsable` is false until an executor is wired up.
 */
const UNROUTED_CAPABILITIES: ReadonlySet<string> = new Set([
  'cad.analyze.printability',
  'cad.mesh.convert',
]);

export function resolveOpenscadBinary(): string | null {
  const fromEnv = process.env.OPENSCAD_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates = [
    '/opt/homebrew/bin/openscad',
    '/usr/local/bin/openscad',
    '/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD',
    path.join(os.homedir(), '.agents', 'skills', 'cad', 'bin', 'openscad'),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** Materializes every registry entry with freshly probed availability. */
export async function listCapabilities(): Promise<CapabilityDescriptor[]> {
  const probes = new Map<string, CapabilityAvailability>();
  for (const [engine, probe] of Object.entries(ENGINE_PROBES)) {
    probes.set(engine, await probe());
  }

  return REGISTRY.map((entry) => {
    let availability =
      probes.get(entry.engineName) ??
      ({
        status: 'unavailable',
        checkedAt: new Date().toISOString(),
        reason: `no probe registered for engine ${entry.engineName}`,
      } as CapabilityAvailability);

    if (entry.engineName === 'openscad' && availability.status === 'available') {
      if (!resolveOpenscadBinary()) {
        availability = {
          status: 'unavailable',
          checkedAt: new Date().toISOString(),
          reason: 'openscad is installed but no binary path is resolvable',
        };
      }
    }

    if (UNROUTED_CAPABILITIES.has(entry.id)) {
      // The engine may well be installed; what is missing is the route. Discovery
      // reports the real blocker so no caller is sent to a 404.
      availability = {
        status: 'unavailable',
        checkedAt: new Date().toISOString(),
        reason: `no executor is routed for ${entry.id} in v1`,
      };
    }

    return {
      id: entry.id,
      version: entry.version,
      contractVersion: 'v1',
      summary: entry.summary,
      mode: entry.mode,
      produces: entry.produces,
      consumes: entry.consumes,
      limits: CAD_LIMITS,
      engineName: entry.engineName,
      availability,
      supportedContractVersions: ['v1'],
    } satisfies CapabilityDescriptor;
  });
}

/** Looks up one capability, or `null` when the id is not registered. */
export async function getCapability(
  id: string,
): Promise<CapabilityDescriptor | null> {
  const all = await listCapabilities();
  return all.find((c) => c.id === id) ?? null;
}

/** Registry self-check. Returns human-readable violations, empty when sound. */
export async function auditRegistry(): Promise<string[]> {
  const all = await listCapabilities();
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const descriptor of all) {
    if (seen.has(descriptor.id)) problems.push(`duplicate capability id: ${descriptor.id}`);
    seen.add(descriptor.id);
    const violation = validateDescriptor(descriptor);
    if (violation) problems.push(`${descriptor.id}: ${violation}`);
  }
  return problems;
}

/** Test hook: clears the probe cache so availability is re-measured. */
export function resetProbeCache(): void {
  probeCache.clear();
}
