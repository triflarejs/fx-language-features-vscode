/** `fx.yaml` metadata, completion, hover, and schema generation from core exports. */
import {
  CONFIG_FX_KEYS,
  CONFIG_LINT_KEYS,
  CONFIG_LINT_LEVEL_ALIASES,
  CONFIG_LINT_LEVELS,
  CONFIG_PROJECT_ALIASES,
  CONFIG_PROJECT_KEYS,
  CONFIG_RUN_KEYS,
  CONFIG_SECURITY_KEYS,
  CONFIG_SECURITY_MODES,
  CONFIG_TEST_KEYS,
  CONFIG_TOP_LEVEL_ALIASES,
  CONFIG_TOP_LEVEL_KEYS,
  CONFIG_VENDOR_KEYS,
  LINT_CATEGORIES,
  LINT_META_RULE_IDS,
  LINT_PRESET_NAMES,
  LINT_PRESETS,
  LINT_RULES,
  OPTIONAL_FEATURES,
} from '@triflarejs/fx-core';
import type { Position } from './types.ts';

export interface KeyDoc {
  label: string;
  markdown: string;
  type?: string;
}

export const CONFIG_KEY_DOCS: Readonly<Record<string, string>> = {
  project: 'PenguinMod project settings: name, frame rate, stage size, and runtime options.',
  fx: 'Fx settings: version pin, features, lint, security, vendor folder, and libraries.',
  package: 'Old Fx package settings. Fx 3 ignores this block; use the Fx: Package Project command.',
  vendor: 'Project extensions and where their source files or URLs live.',
  features: 'Old top-level feature file mapping. Prefer `fx.features`.',
  vendorDir: 'Old top-level vendor folder. Prefer `fx.vendorDir`.',
  'project.name': 'Project name shown in the editor and used for the build file name.',
  'project.fps': 'Frames per second. The default is 30.',
  'project.framerate': 'Old spelling of `project.fps`.',
  'project.width': 'Stage width in pixels. The default is 480.',
  'project.height': 'Stage height in pixels. The default is 360.',
  'project.turbo': 'Run scripts as fast as possible when true.',
  'project.interpolation': 'Smooth motion between frames when true.',
  'project.interpolate': 'Old spelling of `project.interpolation`.',
  'project.hq': 'Turn on high-quality pen rendering when true.',
  'project.hqPen': 'Old spelling of `project.hq`.',
  'project.runtime': 'Extra PenguinMod runtime settings.',
  'project.extensions': 'Legacy list of extension IDs or URLs. Prefer `vendor` and `fx.features`.',
  'project.unsandboxed': 'Extension IDs allowed to run unsandboxed. This needs confirmation before a test or run.',
  'fx.version': 'The Fx version the project expects, such as "3.0.0".',
  'fx.vendorDir': 'Folder for vendored extension files and new extension downloads.',
  'fx.features': 'Turn optional Fx features on and set their options.',
  'fx.security': 'Network, filesystem, and extension trust settings. Defaults are strict.',
  'fx.lint': 'Lint preset and per-rule levels.',
  'fx.libraries': 'Named libraries or paths for `include`.',
  'fx.tests': 'Old spelling of the `tests` feature settings.',
  'fx.run': 'Old spelling of the `run` feature settings.',
  'fx.partialSprites': 'Old spelling of the `partialSprites` feature setting.',
  'fx.lint.extends': 'Lint preset: minimal, recommended, strict, or all.',
  'fx.lint.rules': 'Mapping from rule ID to error, warn/warning, or off/none.',
  'fx.security.network': 'Allow extensions and project code to use the network when true.',
  'fx.security.filesystem': 'Allow project code to read the host project folder when true.',
  'fx.security.extensions': 'Run untrusted extensions sandboxed or unsandboxed.',
  'fx.tests.enabled': 'Enable test settings in the config.',
  'fx.tests.pattern': 'Glob pattern for test files. Default: test/**/*.test.tfx.',
  'fx.tests.seed': 'Seed for the test random generator.',
  'fx.tests.timeout': 'Wall-clock timeout for each test in milliseconds.',
  'fx.tests.ticksPerSecond': 'Simulated frames per second for tests.',
  'fx.tests.failOnRuntimeError': 'Fail a test when the VM reports a runtime error.',
  'fx.tests.parallel': 'Run test files in parallel when supported.',
  'fx.tests.slow': 'Use slow mode when stepping test time.',
  'fx.run.enabled': 'Enable run settings in the config.',
  'fx.run.pattern': 'Glob pattern for run files. Default: run/**/*.run.tfx.',
  'fx.run.seed': 'Seed for the run random generator.',
  'fx.run.timeout': 'Wall-clock budget for the whole run in milliseconds.',
  'fx.run.ticksPerSecond': 'Simulated frames per second for runs.',
  'fx.run.failOnRuntimeError': 'Fail the run when the VM reports a runtime error.',
  'vendor.url': 'Remote URL for the extension source.',
  'vendor.source': 'Source for the extension. A URL, file path, or inline text.',
  'vendor.path': 'Project-relative path to the extension source.',
  'vendor.file': 'Project-relative path where the extension file is saved.',
  'vendor.unsandboxed': 'Run this extension unsandboxed. This needs confirmation before a test or run.',
  'vendor.volatile': 'Reload this extension on each run instead of locking it.',
  'vendor.sandbox': 'Sandbox mode override for this extension.',
  'vendor.name': 'Display name for this extension.',
};

const BOOLEAN_PATHS: ReadonlySet<string> = new Set([
  'project.turbo',
  'project.interpolation',
  'project.interpolate',
  'project.hq',
  'project.hqPen',
  'fx.partialSprites',
  'fx.tests',
  'fx.run',
  'fx.features.partialSprites',
  'fx.features.tests',
  'fx.features.run',
  'fx.features.json',
  'fx.features.temporaryvariables',
  'fx.security.network',
  'fx.security.filesystem',
  'fx.tests.enabled',
  'fx.tests.parallel',
  'fx.tests.slow',
  'fx.tests.failOnRuntimeError',
  'fx.run.enabled',
  'fx.run.failOnRuntimeError',
]);

export interface YamlContext {
  /** Keys from the root to the current context. For values, includes the current key. */
  path: string[];
  inValue: boolean;
  keyPrefix: string;
  valuePrefix: string;
  valueStart: number;
  indent: number;
  line: number;
}

/** Small indentation-based YAML context helper for fx.yaml. */
export function yamlContext(text: string, position: Position): YamlContext {
  const lines = text.split(/\r?\n/);
  const lineIndex = Math.min(Math.max(position.line, 0), Math.max(0, lines.length - 1));
  const lineText = lines[lineIndex] ?? '';
  const cursor = Math.min(Math.max(position.character, 0), lineText.length);
  const stack: Array<{ indent: number; key: string }> = [];

  for (let index = 0; index < lineIndex; index += 1) {
    const raw = lines[index] ?? '';
    if (/^\s*(?:#.*)?$/u.test(raw)) continue;
    const match = /^(\s*)(?:-\s+)?([A-Za-z0-9_$.-]+)\s*:/u.exec(raw);
    if (!match) continue;
    const indent = (match[1] ?? '').length;
    const key = (match[2] ?? '').trim();
    if (!key) continue;
    while (stack.length > 0 && (stack[stack.length - 1] as { indent: number }).indent >= indent) stack.pop();
    stack.push({ indent, key });
  }
  const leading = /^[ \t]*/u.exec(lineText)?.[0] ?? '';
  const indent = leading.length;
  // Only keys indented less than this line are ancestors. Previous siblings
  // at the same indentation must not leak into this line's path.
  const ancestorKeys = stack.filter((entry) => entry.indent < indent).map((entry) => entry.key);
  const trimmed = lineText.slice(indent);
  const listMatch = /^-\s+/u.exec(trimmed);
  const contentStart = indent + (listMatch ? listMatch[0].length : 0);
  const content = lineText.slice(contentStart);
  const keyMatch = /^([A-Za-z0-9_$.-]+)\s*:/u.exec(content);

  if (keyMatch && cursor >= contentStart) {
    const key = keyMatch[1] ?? '';
    const colonIndex = contentStart + keyMatch[0].length - 1;
    if (cursor > colonIndex) {
      const valueStart = colonIndex + 1;
      return {
        path: [...ancestorKeys, key],
        inValue: true,
        keyPrefix: '',
        valuePrefix: lineText.slice(valueStart, cursor),
        valueStart,
        indent: contentStart,
        line: lineIndex,
      };
    }
    const prefix = lineText.slice(contentStart, cursor);
    return {
      path: ancestorKeys,
      inValue: false,
      keyPrefix: prefix.trim(),
      valuePrefix: '',
      valueStart: cursor,
      indent: contentStart,
      line: lineIndex,
    };
  }

  if (listMatch && cursor >= contentStart) {
    return {
      path: ancestorKeys,
      inValue: true,
      keyPrefix: '',
      valuePrefix: lineText.slice(contentStart, cursor),
      valueStart: contentStart,
      indent: contentStart,
      line: lineIndex,
    };
  }

  return {
    path: ancestorKeys,
    inValue: false,
    keyPrefix: content.trim(),
    valuePrefix: '',
    valueStart: cursor,
    indent,
    line: lineIndex,
  };
}

export type ConfigCompletionKind = 'property' | 'value' | 'rule' | 'preset' | 'feature' | 'level' | 'mode';

export interface ConfigCompletion {
  label: string;
  kind: ConfigCompletionKind;
  detail?: string;
  documentation?: string;
  insertText?: string;
}

function keyCompletion(
  label: string,
  kind: ConfigCompletionKind,
  path: string,
  docOverride?: string,
): ConfigCompletion {
  const documentation = docOverride ?? CONFIG_KEY_DOCS[path] ?? CONFIG_KEY_DOCS[path.split('.').pop() ?? ''] ?? '';
  return {
    label,
    kind,
    documentation,
    insertText: `${label}: `,
  };
}

function featureCompletions(): ConfigCompletion[] {
  return Object.values(OPTIONAL_FEATURES).map((feature) => ({
    label: feature.name,
    kind: 'feature' as const,
    detail: feature.title,
    documentation: feature.summary,
  }));
}

function normalizeConfigPath(path: readonly string[]): string[] {
  if (
    path.length >= 3 &&
    path[0] === 'fx' &&
    path[1] === 'features' &&
    (path[2] === 'tests' || path[2] === 'run' || path[2] === 'partialSprites')
  ) {
    return ['fx', path[2], ...path.slice(3)];
  }
  return [...path];
}

function keysForPath(path: readonly string[]): ConfigCompletion[] {
  const joined = path.join('.');
  const normalized = normalizeConfigPath(path).join('.');
  if (path.length === 0) {
    return [
      ...CONFIG_TOP_LEVEL_KEYS.map((key) => keyCompletion(key, 'property', key)),
      ...Object.keys(CONFIG_TOP_LEVEL_ALIASES)
        .filter((key) => !CONFIG_TOP_LEVEL_KEYS.includes(key))
        .map((key) =>
          keyCompletion(key, 'property', key, `Legacy top-level key. Prefer \`${CONFIG_TOP_LEVEL_ALIASES[key]}\`.`),
        ),
    ];
  }
  if (joined === 'project') {
    return CONFIG_PROJECT_KEYS.map((key) => {
      const alias = CONFIG_PROJECT_ALIASES[key];
      return keyCompletion(
        key,
        'property',
        `project.${key}`,
        alias ? `Old spelling. Use \`project.${alias}\` instead.` : undefined,
      );
    });
  }
  if (joined === 'fx') return CONFIG_FX_KEYS.map((key) => keyCompletion(key, 'property', `fx.${key}`));
  if (joined === 'fx.features' || joined === 'features') return featureCompletions();
  if (normalized === 'fx.lint') return CONFIG_LINT_KEYS.map((key) => keyCompletion(key, 'property', `fx.lint.${key}`));
  if (normalized === 'fx.lint.rules') {
    return Object.values(LINT_RULES).map((rule) => ({
      label: rule.id,
      kind: 'rule' as const,
      detail: `${rule.severity} • ${LINT_CATEGORIES[rule.category as keyof typeof LINT_CATEGORIES] ?? rule.category}`,
      documentation: `${rule.summary}\n\n${rule.explanation}`,
      insertText: `${rule.id}: `,
    }));
  }
  if (normalized === 'fx.security') {
    return CONFIG_SECURITY_KEYS.map((key) => keyCompletion(key, 'property', `fx.security.${key}`));
  }
  if (normalized === 'fx.tests') {
    return CONFIG_TEST_KEYS.map((key) => keyCompletion(key, 'property', `fx.tests.${key}`));
  }
  if (normalized === 'fx.run') return CONFIG_RUN_KEYS.map((key) => keyCompletion(key, 'property', `fx.run.${key}`));
  if (path[0] === 'vendor' && path.length >= 2) {
    return CONFIG_VENDOR_KEYS.map((key) => keyCompletion(key, 'property', `vendor.${key}`));
  }
  return [];
}

function valueCompletions(path: readonly string[]): ConfigCompletion[] {
  const normalizedPath = normalizeConfigPath(path);
  const joined = normalizedPath.join('.');
  if (joined === 'fx.lint.extends') {
    return LINT_PRESET_NAMES.map((name) => ({
      label: name,
      kind: 'preset' as const,
      documentation: `Rules enabled by the ${name} preset: ${(LINT_PRESETS[name] ?? []).join(', ')}.`,
    }));
  }
  if (
    normalizedPath[0] === 'fx' &&
    normalizedPath[1] === 'lint' &&
    normalizedPath[2] === 'rules' &&
    normalizedPath.length >= 4
  ) {
    return CONFIG_LINT_LEVELS.map((level) => {
      const canonical = CONFIG_LINT_LEVEL_ALIASES[level as keyof typeof CONFIG_LINT_LEVEL_ALIASES];
      return {
        label: level,
        kind: 'level' as const,
        detail: canonical === level ? canonical : `same as ${canonical}`,
      };
    });
  }
  if (joined === 'fx.security.extensions') {
    return CONFIG_SECURITY_MODES.map((mode) => ({
      label: mode,
      kind: 'mode' as const,
      documentation:
        mode === 'unsandboxed'
          ? 'Untrusted extensions run unsandboxed. Tests and runs ask for confirmation first.'
          : 'Untrusted extensions run in the sandbox.',
    }));
  }
  if (BOOLEAN_PATHS.has(joined)) {
    return [
      { label: 'true', kind: 'value' as const },
      { label: 'false', kind: 'value' as const },
    ];
  }
  return [];
}

function filterByPrefix<T extends { label: string }>(items: T[], prefix: string): T[] {
  const query = prefix.trim().replace(/^['"]/u, '').toLowerCase();
  if (query === '') return items;
  return items
    .filter((item) => item.label.toLowerCase().startsWith(query))
    .sort((left, right) => {
      const leftExact = left.label.toLowerCase() === query ? 0 : 1;
      const rightExact = right.label.toLowerCase() === query ? 0 : 1;
      if (leftExact !== rightExact) return leftExact - rightExact;
      return left.label.localeCompare(right.label);
    });
}

export function configCompletions(text: string, position: Position): ConfigCompletion[] {
  const context = yamlContext(text, position);
  if (context.inValue) {
    const items = valueCompletions(context.path);
    const stripped = context.valuePrefix.replace(/^['"]/u, '');
    return filterByPrefix(items, stripped);
  }
  const items = keysForPath(context.path);
  return filterByPrefix(items, context.keyPrefix);
}

function wordAtLine(line: string, character: number): { word: string; start: number; end: number } | null {
  const isPart = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$.-]/u.test(ch);
  if (!isPart(line[character]) && !isPart(line[character - 1])) return null;
  let start = character;
  let end = character;
  while (start > 0 && isPart(line[start - 1])) start -= 1;
  while (end < line.length && isPart(line[end])) end += 1;
  return { word: line.slice(start, end), start, end };
}

export function configHover(text: string, position: Position): { markdown: string } | null {
  const lines = text.split(/\r?\n/);
  const line = lines[position.line] ?? '';
  const token = wordAtLine(line, position.character);
  if (!token) return null;
  const word = token.word;
  const context = yamlContext(text, position);
  const normalizedPath = normalizeConfigPath(context.path);
  const contextPath = normalizedPath.join('.');
  const upper = word.toUpperCase();
  const rule = LINT_RULES[upper];
  if (rule && (context.inValue || contextPath === 'fx.lint.rules' || /^FX\d+$/u.test(upper))) {
    const category = LINT_CATEGORIES[rule.category as keyof typeof LINT_CATEGORIES] ?? rule.category;
    const fixable = rule.fixable ? '\n\nFixable by Fx: Fix All Lint Issues.' : '';
    return {
      markdown: `**${rule.id} — ${rule.summary}**\n\n${rule.explanation}\n\nCategory: ${category} • Default: ${rule.severity}${fixable}`,
    };
  }
  if (LINT_PRESET_NAMES.includes(word) && contextPath === 'fx.lint.extends') {
    const rules = LINT_PRESETS[word] ?? [];
    return {
      markdown: `**Lint preset: ${word}**\n\nRules: ${rules.join(', ') || 'none'}`,
    };
  }
  const securityMode = CONFIG_SECURITY_MODES.includes(word);
  if (securityMode && contextPath === 'fx.security.extensions') {
    return {
      markdown:
        word === 'unsandboxed'
          ? '**unsandboxed**\n\nUntrusted extensions run unsandboxed. Tests and runs ask for confirmation first.'
          : '**sandboxed**\n\nUntrusted extensions run in the sandbox.',
    };
  }
  if (CONFIG_LINT_LEVELS.includes(word) && normalizedPath[0] === 'fx' && normalizedPath[2] === 'rules') {
    const canonical = CONFIG_LINT_LEVEL_ALIASES[word as keyof typeof CONFIG_LINT_LEVEL_ALIASES];
    return {
      markdown: `**${word}**${canonical === word ? '' : ` (same as ${canonical})`}\n\nLevel for \`${normalizedPath[3] ?? 'the rule'}\`.`,
    };
  }
  const feature = OPTIONAL_FEATURES[word];
  if (
    feature &&
    (contextPath === 'fx.features' ||
      contextPath === 'features' ||
      context.inValue ||
      normalizedPath[normalizedPath.length - 1] === word)
  ) {
    return {
      markdown: `**${feature.title}** (\`${feature.name}\`)\n\n${feature.summary}\n\nKind: ${feature.kind}`,
    };
  }
  const fullPath = normalizeConfigPath(
    context.inValue ? [...context.path.slice(0, -1), word] : [...context.path, word],
  ).join('.');
  const docs = CONFIG_KEY_DOCS[fullPath] ?? CONFIG_KEY_DOCS[word];
  if (docs && (context.inValue === false || CONFIG_KEY_DOCS[fullPath])) {
    return { markdown: `**${fullPath || word}**\n\n${docs}` };
  }
  return null;
}

/** JSON Schema built from the core metadata exports. */
export function buildConfigSchema(): Record<string, unknown> {
  const stringArray = { type: 'array', items: { type: 'string' } };
  const boolean = { type: 'boolean' };

  const projectProperties: Record<string, unknown> = {};
  for (const key of CONFIG_PROJECT_KEYS) {
    let schema: Record<string, unknown> = { type: 'string' };
    if (['fps', 'framerate', 'width', 'height'].includes(key)) schema = { type: 'number' };
    else if (['turbo', 'interpolation', 'interpolate', 'hq', 'hqPen'].includes(key)) schema = { ...boolean };
    else if (key === 'runtime') schema = { type: 'object' };
    else if (key === 'extensions' || key === 'unsandboxed') schema = stringArray;
    const alias = CONFIG_PROJECT_ALIASES[key];
    const description = alias
      ? `Old spelling. Use \`project.${alias}\` instead.`
      : (CONFIG_KEY_DOCS[`project.${key}`] ?? '');
    projectProperties[key] = { ...schema, description };
  }

  const lintRuleProperties: Record<string, unknown> = {};
  for (const rule of Object.values(LINT_RULES)) {
    lintRuleProperties[rule.id] = {
      type: 'string',
      enum: CONFIG_LINT_LEVELS,
      description: `${rule.summary} (${rule.severity})`,
    };
  }

  const featureProperties: Record<string, unknown> = {};
  for (const feature of Object.values(OPTIONAL_FEATURES)) {
    const featureSchema: Record<string, unknown> = {};
    if (feature.name === 'tests') {
      const properties: Record<string, unknown> = {};
      for (const key of CONFIG_TEST_KEYS) properties[key] = testRunProperty(key, 'tests');
      featureSchema.anyOf = [boolean, { type: 'object', properties }];
    } else if (feature.name === 'run') {
      const properties: Record<string, unknown> = {};
      for (const key of CONFIG_RUN_KEYS) properties[key] = testRunProperty(key, 'run');
      featureSchema.anyOf = [boolean, { type: 'object', properties }];
    } else if (feature.name === 'partialSprites') {
      featureSchema.anyOf = [boolean, { type: 'object' }];
    } else {
      featureSchema.anyOf = [boolean, { type: 'string' }, { type: 'object' }];
    }
    featureSchema.description = feature.summary;
    featureProperties[feature.name] = featureSchema;
  }

  const testProperties: Record<string, unknown> = {};
  for (const key of CONFIG_TEST_KEYS) testProperties[key] = testRunProperty(key, 'tests');
  const runProperties: Record<string, unknown> = {};
  for (const key of CONFIG_RUN_KEYS) runProperties[key] = testRunProperty(key, 'run');

  const vendorEntryProperties: Record<string, unknown> = {};
  for (const key of CONFIG_VENDOR_KEYS) {
    const schema = ['unsandboxed', 'volatile'].includes(key) ? boolean : { type: 'string' };
    vendorEntryProperties[key] = { ...schema, description: CONFIG_KEY_DOCS[`vendor.${key}`] ?? '' };
  }

  const fxProperties: Record<string, unknown> = {
    version: { type: 'string', description: CONFIG_KEY_DOCS['fx.version'] },
    vendorDir: { type: 'string', description: CONFIG_KEY_DOCS['fx.vendorDir'] },
    features: {
      type: 'object',
      description: CONFIG_KEY_DOCS['fx.features'],
      properties: featureProperties,
      additionalProperties: true,
    },
    security: {
      type: 'object',
      description: CONFIG_KEY_DOCS['fx.security'],
      properties: {
        network: { ...boolean, description: CONFIG_KEY_DOCS['fx.security.network'] },
        filesystem: { ...boolean, description: CONFIG_KEY_DOCS['fx.security.filesystem'] },
        extensions: {
          type: 'string',
          enum: CONFIG_SECURITY_MODES,
          description: CONFIG_KEY_DOCS['fx.security.extensions'],
        },
      },
      additionalProperties: true,
    },
    lint: {
      type: 'object',
      description: CONFIG_KEY_DOCS['fx.lint'],
      properties: {
        extends: {
          type: 'string',
          enum: LINT_PRESET_NAMES,
          description: CONFIG_KEY_DOCS['fx.lint.extends'],
        },
        rules: {
          type: 'object',
          description: CONFIG_KEY_DOCS['fx.lint.rules'],
          properties: lintRuleProperties,
          additionalProperties: true,
        },
      },
      additionalProperties: true,
    },
    libraries: {
      description: CONFIG_KEY_DOCS['fx.libraries'],
      anyOf: [stringArray, { type: 'object' }],
    },
    tests: {
      description: CONFIG_KEY_DOCS['fx.tests'],
      anyOf: [boolean, { type: 'object', properties: testProperties }],
    },
    run: {
      description: CONFIG_KEY_DOCS['fx.run'],
      anyOf: [boolean, { type: 'object', properties: runProperties }],
    },
    partialSprites: { ...boolean, description: CONFIG_KEY_DOCS['fx.partialSprites'] },
  };
  for (const key of CONFIG_FX_KEYS) {
    if (!(key in fxProperties)) fxProperties[key] = { description: CONFIG_KEY_DOCS[`fx.${key}`] ?? '' };
  }

  const topProperties: Record<string, unknown> = {
    project: {
      type: 'object',
      description: CONFIG_KEY_DOCS.project,
      properties: projectProperties,
      additionalProperties: true,
    },
    fx: {
      type: 'object',
      description: CONFIG_KEY_DOCS.fx,
      properties: fxProperties,
      additionalProperties: true,
    },
    package: { description: CONFIG_KEY_DOCS.package },
    vendor: {
      type: 'object',
      description: CONFIG_KEY_DOCS.vendor,
      additionalProperties: {
        anyOf: [{ type: 'string' }, { type: 'object', properties: vendorEntryProperties }],
      },
    },
    features: {
      type: 'object',
      description: CONFIG_KEY_DOCS.features,
      properties: Object.fromEntries(
        Object.values(OPTIONAL_FEATURES).map((feature) => [
          feature.name,
          {
            anyOf: [boolean, { type: 'string' }, { type: 'object' }],
            description: feature.summary,
          },
        ]),
      ),
      additionalProperties: true,
    },
    vendorDir: { type: 'string', description: CONFIG_KEY_DOCS.vendorDir },
  };
  for (const key of CONFIG_TOP_LEVEL_KEYS) {
    if (!(key in topProperties)) topProperties[key] = { description: CONFIG_KEY_DOCS[key] ?? '' };
  }
  for (const [alias, target] of Object.entries(CONFIG_TOP_LEVEL_ALIASES)) {
    if (alias in topProperties) continue;
    topProperties[alias] = {
      description: `Legacy top-level key. Prefer \`${target}\`.`,
    };
  }

  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'Triflare Fx configuration (fx.yaml)',
    description: 'Generated from @triflarejs/fx-core metadata. Unknown keys produce an Fx warning (FX710).',
    type: 'object',
    properties: topProperties,
    additionalProperties: true,
    'x-fx-core-meta': {
      lintRules: Object.keys(LINT_RULES).length,
      lintPresets: LINT_PRESET_NAMES,
      metaRuleIds: LINT_META_RULE_IDS,
    },
  };
}

function testRunProperty(key: string, section: 'tests' | 'run'): Record<string, unknown> {
  let schema: Record<string, unknown>;
  if (['timeout', 'ticksPerSecond', 'seed'].includes(key)) schema = { type: 'number' };
  else if (['enabled', 'failOnRuntimeError', 'parallel', 'slow'].includes(key)) schema = { type: 'boolean' };
  else schema = { type: 'string' };
  return { ...schema, description: CONFIG_KEY_DOCS[`fx.${section}.${key}`] ?? '' };
}

export function featureNames(): string[] {
  return Object.values(OPTIONAL_FEATURES).map((feature) => feature.name);
}
