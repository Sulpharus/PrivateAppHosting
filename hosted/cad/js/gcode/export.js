// Byte-exact export of a G-code program: no reformatting, no header, no BOM. Only a missing final
// newline is added, and line breaks become CRLF when the machine profile asks for it.

import { getDialect } from './dialects.js';

const MAX_NAME = 100;
const TRANSLIT = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };

/**
 * @param {string} name
 * @param {string} ext
 * @returns {string}
 */
export function exportFilename(name, ext) {
  let base = String(name ?? '')
    .replace(/[äöüÄÖÜß]/g, (c) => TRANSLIT[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.');
  const tail = /\.(gcode|nc)$/i;
  while (tail.test(base)) base = base.replace(tail, '');
  base = base.replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  base = base.slice(0, MAX_NAME - ext.length - 1).replace(/[-.]+$/, '');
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
  if (out && !out.endsWith('\n')) out += crlf ? '\r\n' : '\n';
  const ext = machine?.dialect ? getDialect(machine.dialect).extension : 'gcode';
  return {
    bytes: new TextEncoder().encode(out),
    filename: exportFilename(name, ext),
    mime: 'text/plain',
  };
}
