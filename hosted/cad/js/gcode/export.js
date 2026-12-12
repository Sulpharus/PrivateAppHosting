// Byte-exact export of a G-code program: no reformatting, no header, no BOM. Only a missing final
// newline is added, and line breaks become CRLF when the machine profile asks for it.

import { getDialect } from './dialects.js';

const MAX_NAME = 100;
// Windows device names cannot be file names, with or without an extension.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const TRANSLIT = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };

/**
 * @param {string} name
 * @param {string} ext
 * @returns {string}
 */
export function exportFilename(name, ext) {
  let base = String(name ?? '')
    .normalize('NFC')
    .replace(/[äöüÄÖÜß]/g, (c) => TRANSLIT[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.');
  const tail = /(\.(gcode|nc)|[-.]+)$/i;
  base = base.replace(/-{2,}/g, '-').replace(/^[-.]+/, '');
  while (tail.test(base)) base = base.replace(tail, '');
  base = base.slice(0, MAX_NAME - ext.length - 2).replace(/[-.]+$/, '');
  if (RESERVED.test(base)) base = `_${base}`;
  return `${base || 'program'}.${ext}`;
}

/**
 * @param {string} text
 * @param {import('./machines.js').Machine} machine
 * @param {string} name
 * @returns {{ bytes: Uint8Array, filename: string, mime: 'text/plain' }}
 */
export function prepareExport(text, machine, name) {
  const crlf = machine?.lineEnding === 'crlf';
  let out = String(text ?? '');
  if (crlf) out = out.replace(/\r?\n/g, '\r\n');
  if (out && !out.endsWith('\n')) {
    if (out.endsWith('\r')) out += '\n';
    else out += crlf || out.includes('\r\n') ? '\r\n' : '\n';
  }
  const ext = machine?.dialect ? getDialect(machine.dialect).extension : 'gcode';
  return {
    bytes: new TextEncoder().encode(out),
    filename: exportFilename(name, ext),
    mime: 'text/plain',
  };
}

/**
 * Reads the bytes of a G-code file as text without changing them: a byte order mark and CRLF stay.
 * Text that is not valid UTF-8 is read as Windows-1252, and `encoding` says so (the caller tells
 * the person; nothing is replaced silently).
 * @param {ArrayBuffer | Uint8Array} bytes
 * @returns {{ text: string, encoding: 'utf-8' | 'windows-1252' }}
 */
export function decodeGcodeBytes(bytes) {
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      encoding: 'utf-8',
    };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(bytes), encoding: 'windows-1252' };
  }
}
