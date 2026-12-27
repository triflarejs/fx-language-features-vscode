/** Document link candidates for includes, assets, and local config files. */
import type { ProjectAnalysis } from '@triflarejs/fx-core';
import { dirnamePath, normalizePath } from './paths.ts';
import type { Range } from './types.ts';

export interface DocumentLinkData {
  range: Range;
  target: string;
}

function resolveCandidate(file: string, path: string): string[] {
  const relative = path.replace(/\\/g, '/');
  const fromFile = normalizePath(`${dirnamePath(file)}/${relative}`).replace(/^\/+/, '');
  const fromRoot = normalizePath(relative).replace(/^\/+/, '');
  return fromFile === fromRoot ? [fromFile] : [fromFile, fromRoot];
}

function rangeFor(lineIndex: number, startIndex: number, length: number): Range {
  return {
    start: { line: lineIndex, character: startIndex },
    end: { line: lineIndex, character: startIndex + length },
  };
}

const ASSET_PATTERN = /["']([^"'\r\n]+\.(?:png|jpe?g|gif|svg|bmp|ico|wav|mp3|ogg))["']/giu;

export function linksInSource(
  text: string,
  file: string,
  analysis: ProjectAnalysis | null | undefined,
  exists: (path: string) => boolean,
): DocumentLinkData[] {
  const links: DocumentLinkData[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  const add = (lineIndex: number, start: number, length: number, target: string) => {
    const key = `${lineIndex}:${start}:${length}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ range: rangeFor(lineIndex, start, length), target });
  };

  if (analysis) {
    for (const include of analysis.includes) {
      if (include.file !== file) continue;
      const lineIndex = include.line - 1;
      const line = lines[lineIndex] ?? '';
      let index = line.indexOf(`"${include.path}"`);
      let offset = 1;
      if (index < 0) {
        index = line.indexOf(`'${include.path}'`);
        offset = 1;
      }
      if (index < 0) {
        index = line.indexOf(include.path);
        offset = 0;
      }
      if (index < 0) continue;
      const target = resolveCandidate(file, include.path).find(exists);
      if (target) add(lineIndex, index + offset, include.path.length, target);
    }
  }

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';
    if (/^\s*\/\//u.test(line)) continue;
    ASSET_PATTERN.lastIndex = 0;
    let match = ASSET_PATTERN.exec(line);
    while (match) {
      const path = match[1] ?? '';
      const quoteIndex = match.index;
      const start = quoteIndex + 1;
      if (path !== '' && !/^[a-z][a-z0-9+.-]*:/iu.test(path)) {
        const target = resolveCandidate(file, path).find(exists);
        if (target) add(lineIndex, start, path.length, target);
      }
      match = ASSET_PATTERN.exec(line);
    }
  }
  return links;
}

const CONFIG_PATH_KEY_QUOTED = /^(\s*)(?:-\s+)?(url|source|path|file|vendorDir)\s*:\s*(["'])([^\r\n]*?)\3/u;
const CONFIG_PATH_KEY_UNQUOTED = /^(\s*)(?:-\s+)?(url|source|path|file|vendorDir)\s*:\s*([^'"#\s]+)/u;
const CONFIG_LIBRARY_ITEM_QUOTED = /^(\s*)-\s+(["'])([^\r\n]*?)\2\s*$/u;
const CONFIG_LIBRARY_ITEM_UNQUOTED = /^(\s*)-\s+([^'"#\s]+)\s*$/u;
const CONFIG_TOP_KEY = /^([A-Za-z0-9_$.-]+)\s*:/u;
const CONFIG_VENDOR_SHORTHAND_QUOTED = /^(\s+)([A-Za-z0-9_$.-]+)\s*:\s*(["'])([^\r\n]*?)\3\s*(?:#.*)?$/u;
const CONFIG_VENDOR_SHORTHAND_UNQUOTED = /^(\s+)([A-Za-z0-9_$.-]+)\s*:\s*([^'"#\s]+)\s*(?:#.*)?$/u;
const NON_PATH_VENDOR_KEYS = new Set([
  'url',
  'source',
  'path',
  'file',
  'vendorDir',
  'unsandboxed',
  'volatile',
  'sandbox',
  'name',
]);

function valueStartAfterColon(line: string, searchFrom: number): number {
  const colon = line.indexOf(':', searchFrom);
  if (colon < 0) return 0;
  let index = colon + 1;
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) index += 1;
  if (line[index] === '"' || line[index] === "'") index += 1;
  return index;
}

function listValueStart(line: string, leadingLength: number): number {
  let index = leadingLength;
  if (line[index] === '-') index += 1;
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) index += 1;
  if (line[index] === '"' || line[index] === "'") index += 1;
  return index;
}

export function linksInConfig(text: string, configFile: string, exists: (path: string) => boolean): DocumentLinkData[] {
  const links: DocumentLinkData[] = [];
  const lines = text.split(/\r?\n/);
  let topSection = '';
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] ?? '';
    if (/^\s*#/u.test(line)) continue;
    const topKey = CONFIG_TOP_KEY.exec(line);
    if (topKey) topSection = topKey[1] ?? '';
    const pathQuoted = CONFIG_PATH_KEY_QUOTED.exec(line);
    const pathUnquoted = pathQuoted ? null : CONFIG_PATH_KEY_UNQUOTED.exec(line);
    const match = pathQuoted ?? pathUnquoted;
    if (match) {
      const key = match[2] ?? '';
      const value = (pathQuoted ? match[4] : match[3]) ?? '';
      if (value === '') continue;
      if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) continue;
      if (key === 'url' && /^https?:/iu.test(value)) continue;
      if (value.includes('*')) continue;
      const target = resolveCandidate(configFile, value).find(exists);
      if (target) {
        const valueStart = valueStartAfterColon(line, (match[1] ?? '').length);
        links.push({ range: rangeFor(lineIndex, Math.max(0, valueStart), value.length), target });
      }
      continue;
    }
    const listQuoted = CONFIG_LIBRARY_ITEM_QUOTED.exec(line);
    const listUnquoted = listQuoted ? null : CONFIG_LIBRARY_ITEM_UNQUOTED.exec(line);
    const listMatch = listQuoted ?? listUnquoted;
    if (listMatch) {
      const value = (listQuoted ? listMatch[3] : listMatch[2]) ?? '';
      if (value === '') continue;
      if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) continue;
      const target = resolveCandidate(configFile, value).find(exists);
      if (target) {
        const valueStart = listValueStart(line, (listMatch[1] ?? '').length);
        links.push({ range: rangeFor(lineIndex, Math.max(0, valueStart), value.length), target });
      }
      continue;
    }
    if (topSection === 'vendor') {
      const vendorQuoted = CONFIG_VENDOR_SHORTHAND_QUOTED.exec(line);
      const vendorUnquoted = vendorQuoted ? null : CONFIG_VENDOR_SHORTHAND_UNQUOTED.exec(line);
      const vendorMatch = vendorQuoted ?? vendorUnquoted;
      if (!vendorMatch) continue;
      const key = vendorMatch[2] ?? '';
      if (NON_PATH_VENDOR_KEYS.has(key)) continue;
      const value = (vendorQuoted ? vendorMatch[4] : vendorMatch[3]) ?? '';
      if (value === '') continue;
      if (/^[a-z][a-z0-9+.-]*:/iu.test(value)) continue;
      const target = resolveCandidate(configFile, value).find(exists);
      if (target) {
        const valueStart = valueStartAfterColon(line, (vendorMatch[1] ?? '').length);
        links.push({ range: rangeFor(lineIndex, Math.max(0, valueStart), value.length), target });
      }
    }
  }
  return links;
}

export function resolveLinkTarget(links: DocumentLinkData[], path: string): DocumentLinkData | null {
  return links.find((link) => link.target === path) ?? null;
}
