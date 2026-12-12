import { describe, expect, it } from 'vitest';
import { decodeGcodeBytes, prepareExport } from '../js/gcode/export.js';
import { BUILTIN_MACHINES } from '../js/gcode/machines.js';

const lowrider = BUILTIN_MACHINES.find((m) => m.id === 'lowrider-v4-fluidnc');
const a2l = BUILTIN_MACHINES.find((m) => m.id === 'bambu-a2l');
const dec = (b) => new TextDecoder().decode(b);

describe('prepareExport', () => {
  it('uses .nc for CNC and .gcode for FDM', () => {
    expect(prepareExport('G1 X1\n', lowrider, 'Plate').filename).toBe('Plate.nc');
    expect(prepareExport('G1 X1\n', a2l, 'Plate').filename).toBe('Plate.gcode');
    expect(prepareExport('G1 X1\n', a2l, 'Plate').mime).toBe('text/plain');
  });
  it('writes the text as UTF-8 bytes', () => {
    const r = prepareExport('G1 X1\n', lowrider, 'a');
    expect(r.bytes).toBeInstanceOf(Uint8Array);
    expect(dec(r.bytes)).toBe('G1 X1\n');
  });
  it('adds exactly one final newline when missing, nothing else', () => {
    expect(dec(prepareExport('G1 X1\nG1 X2', lowrider, 'a').bytes)).toBe('G1 X1\nG1 X2\n');
    expect(dec(prepareExport('G1 X1\n\n', lowrider, 'a').bytes)).toBe('G1 X1\n\n');
  });
  it('handles empty text', () => {
    expect(prepareExport('', lowrider, 'a').bytes.length).toBe(0);
  });
  it('keeps CRLF byte-exact when no lineEnding is set to crlf', () => {
    expect(dec(prepareExport('G1 X1\r\nG1 X2\r\n', lowrider, 'a').bytes)).toBe(
      'G1 X1\r\nG1 X2\r\n',
    );
    expect(dec(prepareExport('G1 X1\r\nG1 X2', lowrider, 'a').bytes)).toBe('G1 X1\r\nG1 X2\r\n');
    expect(dec(prepareExport('G1 X1\nG1 X2', lowrider, 'a').bytes)).toBe('G1 X1\nG1 X2\n');
  });
  it('converts only line breaks with lineEnding crlf', () => {
    const m = { ...lowrider, lineEnding: 'crlf' };
    expect(dec(prepareExport('G1 X1\nG1 X2', m, 'a').bytes)).toBe('G1 X1\r\nG1 X2\r\n');
    expect(dec(prepareExport('G1 X1\r\nG1 X2\r\n', m, 'a').bytes)).toBe('G1 X1\r\nG1 X2\r\n');
  });
  it('adds no BOM and keeps non-ASCII bytes', () => {
    const r = prepareExport('(Ärger € 日本)\n', lowrider, 'a');
    expect([...r.bytes.slice(0, 3)]).not.toEqual([0xef, 0xbb, 0xbf]);
    expect(dec(r.bytes)).toBe('(Ärger € 日本)\n');
    expect(r.bytes.length).toBe(new TextEncoder().encode('(Ärger € 日本)\n').length);
  });
  it('makes safe file names', () => {
    const f = prepareExport('G1\n', a2l, '../a b/ü?.gcode').filename;
    expect(f).toMatch(/^[A-Za-z0-9._-]+$/);
    expect(f).not.toContain('..');
    expect(f.endsWith('.gcode')).toBe(true);
    expect(f).not.toMatch(/\.gcode\.gcode$/);
  });
  it('transliterates umlauts', () => {
    expect(prepareExport('', lowrider, 'äöüß ÄÖÜ').filename).toBe('aeoeuess-AeOeUe.nc');
  });
  it('does not double the extension', () => {
    expect(prepareExport('', lowrider, 'x.nc').filename).toBe('x.nc');
    expect(prepareExport('', a2l, 'x.GCODE').filename).toBe('x.gcode');
  });
  it('falls back to program', () => {
    expect(prepareExport('', lowrider, '???').filename).toBe('program.nc');
    expect(prepareExport('', lowrider, '').filename).toBe('program.nc');
    expect(prepareExport('', lowrider, '...').filename).toBe('program.nc');
  });
  it('limits the name length', () => {
    const f = prepareExport('', lowrider, 'a'.repeat(300)).filename;
    expect(f.length).toBeLessThanOrEqual(100);
    expect(f.endsWith('.nc')).toBe(true);
  });
  it('does not double the extension after trailing separators', () => {
    expect(prepareExport('', a2l, 'a.gcode ').filename).toBe('a.gcode');
    expect(prepareExport('', a2l, 'a.gcode-').filename).toBe('a.gcode');
    expect(prepareExport('', lowrider, 'a.nc.').filename).toBe('a.nc');
  });
  it('transliterates decomposed umlauts', () => {
    expect(prepareExport('', lowrider, 'u\u0308ber').filename).toBe('ueber.nc');
  });
  it('prefixes Windows device names', () => {
    expect(prepareExport('', lowrider, 'CON').filename).toBe('_CON.nc');
    expect(prepareExport('', a2l, 'nul.txt').filename).toBe('_nul.txt.gcode');
    expect(prepareExport('', a2l, 'lpt9').filename).toBe('_lpt9.gcode');
    expect(prepareExport('', a2l, 'console').filename).toBe('console.gcode');
  });
  it('completes a lone trailing CR without doubling it', () => {
    expect(dec(prepareExport('G1 X1\r\nG1 X2\r', lowrider, 'a').bytes)).toBe('G1 X1\r\nG1 X2\r\n');
  });
});

describe('decodeGcodeBytes', () => {
  it('keeps a byte order mark and CRLF', () => {
    const bytes = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode('G1 X1\r\nG1 X2\r\n'),
    ]);
    const r = decodeGcodeBytes(bytes);
    expect(r).toEqual({ text: '﻿G1 X1\r\nG1 X2\r\n', encoding: 'utf-8' });
  });
  it('reads valid UTF-8 umlauts exactly', () => {
    const text = '; Fräsen für Höhe ß\nG0 Z5\n';
    expect(decodeGcodeBytes(new TextEncoder().encode(text))).toEqual({ text, encoding: 'utf-8' });
  });
  it('falls back to Windows-1252 for bytes that are not UTF-8, and says so', () => {
    // "; Fräse" in Windows-1252: ä is the single byte 0xE4.
    const bytes = new Uint8Array([0x3b, 0x20, 0x46, 0x72, 0xe4, 0x73, 0x65, 0x0a]);
    expect(decodeGcodeBytes(bytes)).toEqual({ text: '; Fräse\n', encoding: 'windows-1252' });
  });
  it('accepts an ArrayBuffer', () => {
    expect(decodeGcodeBytes(new TextEncoder().encode('G0').buffer).text).toBe('G0');
  });
});
