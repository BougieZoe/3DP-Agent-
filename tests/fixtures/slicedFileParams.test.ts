import { describe, it, expect } from 'vitest';
import type { SlicedFilePrintSettings } from '@/analysis/slicedFileParams';
import { parsePrintSettingsFromFile } from '@/analysis/slicedFileParams';

// ---------------------------------------------------------------------------
// Helpers – minimal valid .3mf builder using only built-in Node modules
// ---------------------------------------------------------------------------

function crc32(buf: Buffer): number {
  const z = require('zlib');
  return ((z.crc32(buf) >>> 0) & 0xffffffff);
}

/** Build a minimal valid .3mf (ZIP) synchronously – no Blob / no async. */
function buildThreeMf(entries: Array<{ name: string; content: string }>): ArrayBuffer {
  interface EntryMeta {
    name: string;
    uncompressedSize: number;
    compressedData: Buffer;
    crc: number;
    localOffset: number;
  }
  const parts: Buffer[] = []; // will hold all chunks concatenated at end
  let pos = 0;
  const metas: EntryMeta[] = [];
  for (const e of entries) {
    const raw = Buffer.from(e.content, 'utf-8');
    const compressed = require('zlib').deflateRawSync(raw, { level: 9 });
    const nameBuf = Buffer.from(e.name);
    const localHdr = Buffer.alloc(30 + nameBuf.length);
    let o = 0;
    localHdr.writeUInt32LE(0x04034b50, o); o += 4;       // local file header sig
    localHdr.writeUInt16LE(20, o); o += 2;               // version needed
    localHdr.writeUInt16LE(0, o); o += 2;                // flags
    localHdr.writeUInt16LE(8, o); o += 2;                // deflated
    localHdr.writeUInt16LE(0, o); o += 2;                // last mod time
    localHdr.writeUInt16LE(0, o); o += 2;                // last mod date
    localHdr.writeUInt32LE(crc32(raw), o); o += 4;        // CRC-32
    localHdr.writeUInt32LE(compressed.length, o); o += 4; // compressed size
    localHdr.writeUInt32LE(raw.length, o); o += 4;        // uncompressed size
    localHdr.writeUInt16LE(nameBuf.length, o); o += 2;   // filename length
    localHdr.writeUInt16LE(0, o);                        // extra length
    nameBuf.copy(localHdr, 30);                          // filename bytes follow the header
    parts.push(localHdr, compressed);
    metas.push({
      name: e.name,
      uncompressedSize: raw.length,
      compressedData: compressed,
      crc: crc32(raw),
      localOffset: pos,
    });
    pos += localHdr.length + compressed.length;
  }

  const cdEntries: Buffer[] = [];
  for (const m of metas) {
    const hdr = Buffer.alloc(46);
    let o = 0;
    hdr.writeUInt32LE(0x02014b50, o); o += 4;            // central dir signature
    hdr.writeUInt16LE(20, o); o += 2;                    // version made by
    hdr.writeUInt16LE(20, o); o += 2;                    // version needed
    hdr.writeUInt16LE(0, o); o += 2;                     // flags
    hdr.writeUInt16LE(8, o); o += 2;                     // deflated
    hdr.writeUInt16LE(0, o); o += 2;                     // last mod time
    hdr.writeUInt16LE(0, o); o += 2;                     // last mod date
    hdr.writeUInt32LE(m.crc, o); o += 4;                 // CRC-32
    hdr.writeUInt32LE(m.compressedData.length, o); o += 4;// compressed size
    hdr.writeUInt32LE(m.uncompressedSize, o); o += 4;     // uncompressed size
    hdr.writeUInt16LE(m.name.length, o); o += 2;          // filename length
    hdr.writeUInt16LE(0, o); o += 2;                      // extra length
    hdr.writeUInt16LE(0, o); o += 2;                      // comment length
    hdr.writeUInt16LE(0, o); o += 2;                      // disk start
    hdr.writeUInt16LE(0, o); o += 2;                      // internal attrs
    hdr.writeUInt32LE(0, o); o += 4;                       // external attrs
    hdr.writeUInt32LE(m.localOffset, o); o += 4;          // offset of local header
    cdEntries.push(Buffer.concat([hdr, Buffer.from(m.name)]));
  }

  const cdTotalLen = cdEntries.reduce((s, b) => s + b.length, 0);
  const eocdr = Buffer.alloc(22);
  let p = 0;
  eocdr.writeUInt32LE(0x06054b50, p); p += 4;           // EOCDR signature
  eocdr.writeUInt16LE(0, p); p += 2;                     // disk number
  eocdr.writeUInt16LE(0, p); p += 2;                     // CD starts at disk
  eocdr.writeUInt16LE(metas.length, p); p += 2;          // entries on this disk
  eocdr.writeUInt16LE(metas.length, p); p += 2;          // total entries
  eocdr.writeUInt32LE(cdTotalLen, p); p += 4;            // size of CD
  eocdr.writeUInt32LE(pos, p); p += 4;                   // offset of CD
  eocdr.writeUInt16LE(0, p);                             // comment length
  const zipBytes = Buffer.concat([...parts, ...cdEntries, eocdr]);
  return zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength);
}

// ---------------------------------------------------------------------------
// Fixtures – four G-code dialect heads built programmatically (no template-literal encoding risk)
// ---------------------------------------------------------------------------

function joinLines(parts: string[]): string { return parts.join('\n'); }

const PRUSA_HEADER = joinLines([
  '; generated by PrusaSlicer 2.8.0 on 2026-12-09T10:00:00Z',
  '; filament_type = PLA',
  '; filament_diameter = 1.75',
  '; nozzle_diameter = 0.4',
  '; line_width = 0.4 mm',
  '; layer_height = 0.2 mm',
  '; infill_percent = 20',
]);

const ORCA_HEADER = joinLines([
  '; generated by OrcaSlicer 1.9.0',
  '[machine_settings]',
  '; nozzles = 0.4',
  '[layer_settings]',
  '; layer_height : 0.2',
  '; line_width : 0.4',
  '[infill_settings]',
  '; infill_percent : 20',
  '; top_layers = 4',
]);

const BAMBU_HEADER = joinLines([
  '; generated by BambuStudio 1.9.0',
  '[print_settings_data]',
  ';nozzle_diameter=0.4',
  ';line_width=0.4',
  ';layer_height=0.2',
  ';infill_percent=20',
  ';top_layers=4',
]);

const CURA_HEADER = joinLines([
  '; Generated with Cura_SteamEngine 5.x',
  '@type = object',
  '@version = 4',
  '@type = object',
  '@name = Layer Height',
  'value = 0.2',
  '@type = object',
  '@name = Line Width',
  'value = 0.4',
  '@type = object',
  '@name = Infill Density',
  'value = 20',
  '@type = object',
  '@name = Nozzle Diameter',
  'value = 0.4',
]);

// ---------------------------------------------------------------------------
// Cura 5.x tail fixtures – the parameters live in a single `;SETTING_3 {json}`
// line at EOF, after megabytes of toolpath, so a head-only read finds nothing.
// ---------------------------------------------------------------------------

const CURA_5_SETTINGS = {
  global: {
    machine_nozzle_size: 0.6,
    line_width: 0.62,
    layer_height: 0.28,
    infill_sparse_density: 25,
    // Deliberately different from `line_width`: per-feature widths must never be
    // mistaken for the extrusion width the thin-wall rule cares about.
    wall_line_width_0: 0.42,
    skin_line_width: 0.4,
  },
  extruder: { nozzle_offset_x: 0 },
};

/** Toolpath padding big enough to push the head window past its 64 KiB limit. */
function toolpathPadding(lineCount: number): string {
  const lines: string[] = [];
  for (let i = 0; i < lineCount; i += 1) {
    lines.push(`G1 X${(i % 180).toFixed(3)} Y${((i * 7) % 180).toFixed(3)} E0.0123`);
  }
  return lines.join('\n');
}

function cura5File(
  settings: unknown,
  opts?: { padding?: number; head?: string[]; truncateJson?: number },
): ArrayBuffer {
  const json = JSON.stringify(settings);
  const payload = opts?.truncateJson === undefined ? json : json.slice(0, opts.truncateJson);
  return new TextEncoder().encode(joinLines([
    ';FLAVOR:Marlin',
    ';TIME:3120',
    ';Generated with Cura_SteamEngine 5.4.0',
    ...(opts?.head ?? []),
    'M140 S60',
    toolpathPadding(opts?.padding ?? 3000),
    `;SETTING_3 ${payload}`,
  ]));
}

// A real-ish .3mf containing a slicer config part with known parameters
const THREE_MF_FIXTURE = buildThreeMf([
  {
    name: '[Content_Types].xml',
    content: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="model/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Override PartName="/Metadata/PrusaSlicer_config.config" ContentType="text/plain"/></Types>',
  },
  {
    name: 'Metadata/PrusaSlicer_config.config',
    content: `[print_settings_data]
nozzle_diameter = 0.4
line_width = 0.4
layer_height = 0.2
infill_percent = 20
top_layers = 4
`,
  },
]);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('parsePrintSettingsFromFile', () => {
  function expectParsed(settings: SlicedFilePrintSettings | null, opts?: Partial<SlicedFilePrintSettings>) {
    if (!settings) throw new Error('expected parsed result');
    expect(typeof settings.sourceDetail).toBe('string');
    if (opts?.source !== undefined) expect(settings.source).toBe(opts.source);
    if (opts?.nozzleDiameterMm !== undefined) expect(settings.nozzleDiameterMm).toBeCloseTo(opts.nozzleDiameterMm!, 4);
    if (opts?.lineWidthMm !== undefined) expect(settings.lineWidthMm).toBeCloseTo(opts.lineWidthMm!, 4);
    if (opts?.layerHeightMM !== undefined) expect(settings.layerHeightMM).toBeCloseTo(opts.layerHeightMM!, 4);
    if (opts?.infillPercent !== undefined) expect(settings.infillPercent).toBeCloseTo(opts.infillPercent!, 4);
  }

  describe('four G-code dialects', () => {
    it('extracts from PrusaSlicer head', () => {
      expectParsed(parsePrintSettingsFromFile(new TextEncoder().encode(PRUSA_HEADER), 'test.gcode'), {
        source: 'gcode',
        nozzleDiameterMm: 0.4,
        lineWidthMm: 0.4,
        layerHeightMM: 0.2,
        infillPercent: 20,
      });
    });

    it('extracts from OrcaSlicer head', () => {
      expectParsed(parsePrintSettingsFromFile(new TextEncoder().encode(ORCA_HEADER), 'test.gcode'), {
        source: 'gcode',
        nozzleDiameterMm: 0.4,
        lineWidthMm: 0.4,
        layerHeightMM: 0.2,
        infillPercent: 20,
      });
    });

    it('extracts from BambuStudio head', () => {
      expectParsed(parsePrintSettingsFromFile(new TextEncoder().encode(BAMBU_HEADER), 'test.gcode'), {
        source: 'gcode',
        nozzleDiameterMm: 0.4,
        lineWidthMm: 0.4,
        layerHeightMM: 0.2,
        infillPercent: 20,
      });
    });

    it('extracts from Cura head', () => {
      expectParsed(parsePrintSettingsFromFile(new TextEncoder().encode(CURA_HEADER), 'test.gcode'), {
        source: 'gcode',
        nozzleDiameterMm: 0.4,
        lineWidthMm: 0.4,
        layerHeightMM: 0.2,
        infillPercent: 20,
      });
    });
  });

  describe('unit normalisation edge-cases', () => {
    it('converts micrometre-width value 400 -> 0.4 mm', () => {
      const buf = new TextEncoder().encode('; line_width = 400\n; layer_height = 0.2\n');
      const s = parsePrintSettingsFromFile(buf, 'a.gcode');
      expect(s!.lineWidthMm).toBeCloseTo(0.4, 4);
    });

    it('accepts fraction-form percentage 0.2 -> 20%', () => {
      const buf = new TextEncoder().encode('; infill_percent = 0.2\n');
      const s = parsePrintSettingsFromFile(buf, 'a.gcode');
      expect(s!.infillPercent).toBeCloseTo(20, 4);
    });
  });

  describe('.3mf slice-engine detection', () => {
    it('parses a real .3mf fixture and returns source 3mf', () => {
      const s = parsePrintSettingsFromFile(THREE_MF_FIXTURE, 'model.3mf');
      expectParsed(s, {
        source: '3mf',
        nozzleDiameterMm: 0.4,
        lineWidthMm: 0.4,
        layerHeightMM: 0.2,
        infillPercent: 20,
      });
    });
  });

  describe('Cura 5.x tail ;SETTING_3 block', () => {
    it('reads parameters that only exist in the tail window', () => {
      const s = parsePrintSettingsFromFile(cura5File(CURA_5_SETTINGS), 'benchy.gcode');
      expectParsed(s, {
        source: 'gcode',
        nozzleDiameterMm: 0.6,
        lineWidthMm: 0.62,
        layerHeightMM: 0.28,
        infillPercent: 25,
      });
      expect(s!.sourceDetail).toMatch(/tail/);
    });

    it('takes global line width, not the per-feature widths next to it', () => {
      const s = parsePrintSettingsFromFile(cura5File(CURA_5_SETTINGS), 'benchy.gcode');
      // wall_line_width_0 (0.42) and skin_line_width (0.4) are in the same JSON.
      expect(s!.lineWidthMm).toBeCloseTo(0.62, 4);
    });

    it('lets a human-readable header value win over the tail JSON', () => {
      const s = parsePrintSettingsFromFile(
        cura5File(CURA_5_SETTINGS, { head: [';Layer height: 0.30'] }),
        'benchy.gcode',
      );
      expect(s!.layerHeightMM).toBeCloseTo(0.3, 4);
      // ...while the fields the header never states still come from the tail.
      expect(s!.nozzleDiameterMm).toBeCloseTo(0.6, 4);
    });

    it('finds the tail block in a file small enough to fit one window', () => {
      const s = parsePrintSettingsFromFile(cura5File(CURA_5_SETTINGS, { padding: 5 }), 'tiny.gcode');
      expect(s!.nozzleDiameterMm).toBeCloseTo(0.6, 4);
      expect(s!.infillPercent).toBeCloseTo(25, 4);
    });

    it('returns null when the tail JSON is cut off', () => {
      const buf = cura5File(CURA_5_SETTINGS, { truncateJson: 40 });
      expect(parsePrintSettingsFromFile(buf, 'broken.gcode')).toBeNull();
    });
  });

  describe('graceful degradation / null returns', () => {
    it('returns null when no recognised param lines exist', () => {
      expect(parsePrintSettingsFromFile(new TextEncoder().encode('; just a comment'), 'a.gcode')).toBeNull();
    });

    it('returns null when extension does not match gcode/3mf', () => {
      expect(parsePrintSettingsFromFile(new TextEncoder().encode('hello'), 'stl')).toBeNull();
    });

    it('returns null when given an empty buffer', () => {
      expect(parsePrintSettingsFromFile(new ArrayBuffer(0), 'a.gcode')).toBeNull();
    });
  });
});
