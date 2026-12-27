/** Catalog helpers built on the Fx Core block catalog. */
import { CATALOG, lookup } from '@triflarejs/fx-core/language';
import type { CatalogEntry } from '@triflarejs/fx-core/language';
import { blockDocumentationUrl } from './diagnostics.ts';
import { dottedWordAt, offsetAt } from './locations.ts';
import type { Position } from './types.ts';

export interface CatalogInputInfo {
  key: string;
  type: string;
  menu?: string;
  field?: string;
  defaultValue?: unknown;
  substack: boolean;
}

export function catalogEntry(name: string): CatalogEntry | null {
  return lookup(name) ?? CATALOG[name] ?? null;
}

export function catalogInputs(entry: CatalogEntry): CatalogInputInfo[] {
  const inputs = entry.inputs ?? {};
  return Object.entries(inputs).map(([key, spec]) => ({
    key,
    type: String(spec.type ?? 'string'),
    ...(typeof spec.menu === 'string' ? { menu: spec.menu } : {}),
    ...(typeof spec.field === 'string' ? { field: spec.field } : {}),
    ...(spec.default !== undefined ? { defaultValue: spec.default } : {}),
    substack: spec.type === 'substack',
  }));
}

/** Inputs that take arguments in a call, in order. */
export function callInputs(entry: CatalogEntry): CatalogInputInfo[] {
  return catalogInputs(entry).filter((input) => !input.substack);
}

function escapeSnippetText(value: string): string {
  return value.replace(/[$}\\]/g, '\\$&');
}

function placeholderFor(input: CatalogInputInfo): string {
  if (input.defaultValue !== undefined) return JSON.stringify(input.defaultValue);
  return escapeSnippetText(input.key.toLowerCase().replace(/_/g, ''));
}

/** Generate a call snippet for a catalog block. Uses `$0` for the final cursor. */
export function callSnippet(name: string, entry: CatalogEntry | null, options: { statement?: boolean } = {}): string {
  if (!entry) return `${name}()$0`;
  const inputs = callInputs(entry);
  const placeholders = inputs.map((input, index) => `\${${index + 1}:${placeholderFor(input)}}`);
  const args = placeholders.join(', ');
  const kind = String(entry.kind ?? 'command');
  const hasStack = catalogInputs(entry).some((input) => input.substack);
  const hasElse = catalogInputs(entry).some((input) => input.key === 'SUBSTACK2');
  if (kind === 'command' || kind === 'hat' || hasStack) {
    const call = args === '' ? `${name}` : `${name}(${args})`;
    if (hasStack || kind === 'hat') {
      const body = `{\n    $0\n}`;
      if (hasElse) return `${call} ${body} else {\n    \n}`;
      return `${call} ${body}`;
    }
    if (options.statement === false) return call;
    return `${call};$0`;
  }
  return `${name}(${args})$0`;
}

export function catalogSignature(
  name: string,
  entryOverride: CatalogEntry | null = catalogEntry(name),
): { label: string; parameters: Array<{ label: string; documentation: string }> } | null {
  const entry = entryOverride;
  if (!entry) return null;
  const inputs = callInputs(entry);
  const parameters = inputs.map((input) => ({
    label: input.key.toLowerCase().replace(/_/g, ''),
    documentation: `${input.key}: ${input.type}${input.menu ? ` (menu ${input.menu})` : ''}`,
  }));
  const label = `${name}(${inputs.map((input) => input.key.toLowerCase().replace(/_/g, '')).join(', ')})`;
  return { label, parameters };
}

export function catalogHover(name: string, entryOverride: CatalogEntry | null = catalogEntry(name)): string | null {
  const entry = entryOverride;
  if (!entry) return null;
  const kind = String(entry.kind ?? 'command');
  const lines: string[] = [`**${name}** — ${kind}`];
  if (entry.opcode) lines.push(`Opcode: \`${String(entry.opcode)}\``);
  if (entry.extension) lines.push(`Extension: \`${String(entry.extension)}\``);
  const inputs = catalogInputs(entry);
  if (inputs.length > 0) {
    lines.push('', '| Input | Type | Details |', '| --- | --- | --- |');
    for (const input of inputs) {
      const details: string[] = [];
      if (input.menu) details.push(`menu ${input.menu}`);
      if (input.defaultValue !== undefined) details.push(`default ${JSON.stringify(input.defaultValue)}`);
      if (input.substack) details.push('block body');
      lines.push(`| \`${input.key}\` | ${input.type} | ${details.join('; ')} |`);
    }
  }
  lines.push('', `[Block reference](${blockDocumentationUrl(name)})`);
  return lines.join('\n');
}

export function catalogCategories(): string[] {
  const categories = new Set<string>();
  for (const name of Object.keys(CATALOG)) {
    const dot = name.indexOf('.');
    if (dot > 0) categories.add(name.slice(0, dot));
  }
  return [...categories].sort((left, right) => left.localeCompare(right));
}

export function catalogBlocksForCategory(category: string): Array<{ name: string; rest: string; entry: CatalogEntry }> {
  const prefix = `${category}.`;
  const items: Array<{ name: string; rest: string; entry: CatalogEntry }> = [];
  for (const [name, entry] of Object.entries(CATALOG)) {
    if (!name.startsWith(prefix)) continue;
    items.push({ name, rest: name.slice(prefix.length), entry });
  }
  return items.sort((left, right) => left.rest.localeCompare(right.rest));
}

export interface CatalogPickItem {
  label: string;
  detail: string;
  description: string;
  name: string;
  nameForInsert: string;
}

export function catalogPickItems(query = ''): CatalogPickItem[] {
  const needle = query.trim().toLowerCase();
  const items: CatalogPickItem[] = [];
  for (const [name, entry] of Object.entries(CATALOG)) {
    const category = name.split('.')[0] ?? '';
    if (
      needle !== '' &&
      !name.toLowerCase().includes(needle) &&
      !category.toLowerCase().includes(needle) &&
      !String(entry.kind ?? 'command')
        .toLowerCase()
        .includes(needle)
    ) {
      continue;
    }
    items.push({
      label: name,
      detail: String(entry.kind ?? 'command'),
      description: String(entry.opcode ?? ''),
      name,
      nameForInsert: name,
    });
  }
  return items.sort((left, right) => {
    const leftStarts = needle !== '' && left.label.toLowerCase().startsWith(needle) ? 0 : 1;
    const rightStarts = needle !== '' && right.label.toLowerCase().startsWith(needle) ? 0 : 1;
    if (leftStarts !== rightStarts) return leftStarts - rightStarts;
    return left.label.localeCompare(right.label);
  });
}

/** Small table of built-in menu values taken from the Fx and Scratch docs. */
export const MENU_VALUES: Readonly<Record<string, readonly string[]>> = {
  motion_goto_menu: ['_mouse_', '_random_'],
  motion_glideto_menu: ['_mouse_', '_random_'],
  motion_pointtowards_menu: ['_mouse_', '_random_'],
  sensing_touchingobjectmenu: ['_mouse_', '_edge_'],
  sensing_distancetomenu: ['_mouse_'],
  sensing_of_object_menu: ['_stage_', '_mouse_'],
  control_create_clone_of_menu: ['_myself_'],
  sensing_keyoptions: ['space', 'enter', 'any', 'up arrow', 'down arrow', 'left arrow', 'right arrow'],
  looks_costume: ['costume1'],
  looks_backdrops: ['backdrop1'],
  operator_mathop: [
    'abs',
    'floor',
    'ceiling',
    'sqrt',
    'sin',
    'cos',
    'tan',
    'asin',
    'acos',
    'atan',
    'ln',
    'log',
    'e ^',
    '10 ^',
  ],
  pen_menu_colorParam: ['color', 'saturation', 'brightness', 'transparency'],
  pen_menu_FONT: ['Sans Serif', 'Serif', 'Handwriting', 'Marker', 'Curly', 'Pixel'],
  pen_menu_italicsToggleParam: ['on', 'off'],
  pen_menu_layerParam: ['front', 'back'],
};

export function menuValues(menu: string | undefined, fallbackDefault?: unknown): string[] {
  if (menu && MENU_VALUES[menu]) return [...MENU_VALUES[menu]];
  if (typeof fallbackDefault === 'string') return [fallbackDefault];
  if (typeof fallbackDefault === 'number' || typeof fallbackDefault === 'boolean') return [String(fallbackDefault)];
  return [];
}

/** Find a catalog call name at a document position. */
export function catalogCallAt(text: string, position: Position): { name: string; start: number; end: number } | null {
  const word = dottedWordAt(text, position);
  if (!word) return null;
  if (catalogEntry(word.word)) return { name: word.word, start: word.start, end: word.end };
  // Also allow a cursor directly after the category dot while completing.
  const offset = offsetAt(text, position);
  const before = /([A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*)$/.exec(text.slice(0, offset));
  if (before && catalogEntry(before[1] ?? '')) {
    const start = offset - (before[1] ?? '').length;
    return { name: before[1] ?? '', start, end: offset };
  }
  return null;
}
