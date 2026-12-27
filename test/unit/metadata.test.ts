import assert from 'node:assert/strict';
import { test } from 'rstack/test';
import {
  CONFIG_FX_KEYS,
  CONFIG_LINT_KEYS,
  CONFIG_LINT_LEVELS,
  CONFIG_PROJECT_KEYS,
  CONFIG_RUN_KEYS,
  CONFIG_SECURITY_KEYS,
  CONFIG_SECURITY_MODES,
  CONFIG_TEST_KEYS,
  CONFIG_TOP_LEVEL_KEYS,
  CONFIG_VENDOR_KEYS,
  LINT_PRESET_NAMES,
  LINT_RULES,
  validateConfigText,
} from '@triflarejs/fx-core';

import { buildConfigSchema, configCompletions, configHover, yamlContext } from '../../src/shared/config-metadata.ts';
import { mapConfigDiagnostic, mapCoreDiagnostic, ruleDocumentationUrl } from '../../src/shared/diagnostics.ts';
import { configSuggestionEdit } from '../../src/shared/edits.ts';
import { configQuickFix } from '../../src/shared/quickfix.ts';

function valueAt(root: unknown, ...path: Array<string | number>): unknown {
  let current = root;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === 'number') current = current[key];
    else if (typeof current === 'object' && current !== null)
      current = (current as Record<string, unknown>)[String(key)];
    else return undefined;
  }
  return current;
}

function recordAt(root: unknown, ...path: Array<string | number>): Record<string, unknown> {
  const value = valueAt(root, ...path);
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

test('config schema is generated from core metadata', () => {
  const schema = buildConfigSchema();
  const top = recordAt(schema, 'properties');
  for (const key of CONFIG_TOP_LEVEL_KEYS) assert.ok(key in top, `top level ${key}`);
  const projectProps = recordAt(schema, 'properties', 'project', 'properties');
  for (const key of CONFIG_PROJECT_KEYS) assert.ok(key in projectProps, `project ${key}`);
  const fxProps = recordAt(schema, 'properties', 'fx', 'properties');
  for (const key of CONFIG_FX_KEYS) assert.ok(key in fxProps, `fx ${key}`);
  const lintProps = recordAt(schema, 'properties', 'fx', 'properties', 'lint', 'properties');
  for (const key of CONFIG_LINT_KEYS) assert.ok(key in lintProps, `lint ${key}`);
  const securityProps = recordAt(schema, 'properties', 'fx', 'properties', 'security', 'properties');
  for (const key of CONFIG_SECURITY_KEYS) assert.ok(key in securityProps, `security ${key}`);
  const testsProps = recordAt(schema, 'properties', 'fx', 'properties', 'tests', 'anyOf', 1, 'properties');
  for (const key of CONFIG_TEST_KEYS) assert.ok(key in testsProps, `tests ${key}`);
  const runProps = recordAt(schema, 'properties', 'fx', 'properties', 'run', 'anyOf', 1, 'properties');
  for (const key of CONFIG_RUN_KEYS) assert.ok(key in runProps, `run ${key}`);
  const vendorProps = recordAt(schema, 'properties', 'vendor', 'additionalProperties', 'anyOf', 1, 'properties');
  for (const key of CONFIG_VENDOR_KEYS) assert.ok(key in vendorProps, `vendor ${key}`);
  assert.deepEqual(recordAt(lintProps, 'extends').enum, LINT_PRESET_NAMES);
  assert.deepEqual(recordAt(securityProps, 'extensions').enum, CONFIG_SECURITY_MODES);
  const ruleProps = recordAt(lintProps, 'rules', 'properties');
  assert.deepEqual(Object.keys(ruleProps).sort(), Object.keys(LINT_RULES).sort());
  assert.deepEqual(
    [...LINT_PRESET_NAMES].sort(),
    stringArray(recordAt(buildConfigSchema(), 'x-fx-core-meta').lintPresets).sort(),
  );
  const fx204 = recordAt(ruleProps, 'FX204');
  assert.equal(stringArray(fx204.enum).includes('error'), true);
  const rule204 = LINT_RULES.FX204;
  assert.ok(rule204);
  assert.equal(rule204.severity, 'error');
  assert.equal(typeof fx204.description === 'string' && fx204.description.includes('implicit variable'), true);
});

test('yaml context and key completions follow the nesting', () => {
  const top = configCompletions('', { line: 0, character: 0 }).map((item) => item.label);
  for (const key of CONFIG_TOP_LEVEL_KEYS) assert.ok(top.includes(key), key);

  const text = 'project:\n  \nfx:\n  lint:\n    \n';
  const projectItems = configCompletions(text, { line: 1, character: 2 }).map((item) => item.label);
  assert.ok(projectItems.includes('name'));
  assert.ok(projectItems.includes('fps'));

  const lintItems = configCompletions(text, { line: 4, character: 4 }).map((item) => item.label);
  assert.deepEqual(lintItems.sort(), ['extends', 'rules']);
  const ruleItems = configCompletions('fx:\n  lint:\n    rules:\n      ', { line: 3, character: 6 }).map(
    (item) => item.label,
  );
  assert.ok(ruleItems.includes('FX204'));
  assert.ok(ruleItems.includes('FX201'));

  const presetItems = configCompletions('fx:\n  lint:\n    extends: ', { line: 2, character: 13 }).map(
    (item) => item.label,
  );
  assert.deepEqual([...presetItems].sort(), [...LINT_PRESET_NAMES].sort());

  const levelItems = configCompletions('fx:\n  lint:\n    rules:\n      FX204: ', { line: 3, character: 13 }).map(
    (item) => item.label,
  );
  for (const level of CONFIG_LINT_LEVELS) assert.ok(levelItems.includes(level), level);

  const modeItems = configCompletions('fx:\n  security:\n    extensions: ', { line: 2, character: 16 }).map(
    (item) => item.label,
  );
  assert.deepEqual(modeItems.sort(), [...CONFIG_SECURITY_MODES].sort());

  const boolItems = configCompletions('project:\n  turbo: ', { line: 1, character: 9 }).map((item) => item.label);
  assert.deepEqual(boolItems.sort(), ['false', 'true']);

  const securityItems = configCompletions('fx:\n  security:\n    ', { line: 2, character: 4 }).map(
    (item) => item.label,
  );
  assert.deepEqual(securityItems.sort(), [...CONFIG_SECURITY_KEYS].sort());

  const filtered = configCompletions('pro', { line: 0, character: 3 }).map((item) => item.label);
  assert.ok(filtered.includes('project'));
  assert.ok(!filtered.includes('fx'));

  const vendorItems = configCompletions('vendor:\n  myExt:\n    ', { line: 2, character: 4 }).map((item) => item.label);
  for (const key of CONFIG_VENDOR_KEYS) assert.ok(vendorItems.includes(key), key);

  const context = yamlContext(text, { line: 1, character: 2 });
  assert.deepEqual(context.path, ['project']);
  assert.equal(context.inValue, false);
});

test('config hover and completion work on later sibling keys and values', () => {
  const text =
    'project:\n  name: Demo\n  fps: 60\n  interpolation: true\nfx:\n  security:\n    network: false\n    extensions: sandboxed\n  lint:\n    rules:\n      FX204: error\n    extends: strict\n';
  const fpsContext = yamlContext(text, { line: 2, character: 6 });
  assert.deepEqual(fpsContext.path, ['project', 'fps']);
  assert.equal(fpsContext.inValue, true);
  assert.deepEqual(yamlContext(text, { line: 3, character: 16 }).path, ['project', 'interpolation']);
  assert.ok(configHover(text, { line: 2, character: 4 })?.markdown.includes('project.fps'));
  assert.ok(configHover(text, { line: 3, character: 5 })?.markdown.includes('project.interpolation'));
  assert.ok(configHover(text, { line: 7, character: 6 })?.markdown.includes('fx.security.extensions'));
  assert.ok(configHover(text, { line: 7, character: 18 })?.markdown.includes('sandboxed'));
  assert.ok(configHover(text, { line: 11, character: 16 })?.markdown.includes('strict'));
  assert.ok(configHover(text, { line: 10, character: 8 })?.markdown.includes('FX204'));

  const projectItems = configCompletions('project:\n  name: Demo\n  fps: 60\n  ', { line: 3, character: 2 }).map(
    (item) => item.label,
  );
  assert.ok(projectItems.includes('interpolation'));
  const modeItems = configCompletions('fx:\n  security:\n    network: false\n    extensions: ', {
    line: 3,
    character: 16,
  }).map((item) => item.label);
  assert.ok(modeItems.includes('sandboxed'));
});

test('config hover explains keys, rules, presets, and features', () => {
  const keyHover = configHover('project:\n  name: Demo\n', { line: 1, character: 4 });
  assert.ok(keyHover?.markdown.includes('project.name'));
  const ruleHover = configHover('fx:\n  lint:\n    rules:\n      FX204: error\n', { line: 3, character: 8 });
  assert.ok(ruleHover?.markdown.includes('FX204'));
  assert.ok(ruleHover?.markdown.includes('implicit variable'));
  const presetHover = configHover('fx:\n  lint:\n    extends: strict\n', { line: 2, character: 14 });
  assert.ok(presetHover?.markdown.includes('strict'));
  const featureHover = configHover('fx:\n  features:\n    json: true\n', { line: 2, character: 5 });
  assert.ok(featureHover?.markdown.includes('JSON'));
});

test('diagnostic mapping handles config codes, missing data, and ranges', () => {
  const configDiagnostic = mapCoreDiagnostic(
    {
      severity: 'warning',
      code: 'FX710',
      message: 'Unknown config key "unknown".',
      file: null,
      line: 4,
      column: 1,
      key: 'unknown',
    },
    { configFile: 'fx.yaml' },
  );
  assert.ok(configDiagnostic);
  assert.equal(configDiagnostic.file, 'fx.yaml');
  assert.deepEqual(configDiagnostic.range.start, { line: 3, character: 0 });
  assert.equal(configDiagnostic.code, 'FX710');
  assert.equal(configDiagnostic.ruleId, 'FX710');
  assert.equal(mapCoreDiagnostic({ severity: 'error', code: 'FX201', message: 'No line' }), null);
  const sourceDiagnostic = mapCoreDiagnostic({
    severity: 'error',
    code: 'FX201',
    ruleId: 'FX201',
    message: 'Undefined variable "x"',
    file: '/src/main.tfx',
    line: 14,
    column: 9,
    length: 1,
  });
  assert.ok(sourceDiagnostic);
  assert.equal(sourceDiagnostic.file, 'src/main.tfx');
  assert.deepEqual(sourceDiagnostic.range, {
    start: { line: 13, character: 8 },
    end: { line: 13, character: 9 },
  });
  assert.equal(sourceDiagnostic.ruleId, 'FX201');
  assert.equal(ruleDocumentationUrl('FX201'), 'https://triflarejs.github.io/fx/reference/lint-rules/#fx201');

  const yamlDiagnostic = validateConfigText('project:\n  name: [\n', { file: 'fx.yaml' })[0];
  assert.ok(yamlDiagnostic);
  const mapped = mapConfigDiagnostic(
    {
      severity: yamlDiagnostic.severity,
      code: yamlDiagnostic.code,
      ruleId: yamlDiagnostic.ruleId,
      message: yamlDiagnostic.message,
      file: yamlDiagnostic.file,
      line: yamlDiagnostic.line,
      column: yamlDiagnostic.column,
      ...(yamlDiagnostic.key !== undefined ? { key: yamlDiagnostic.key } : {}),
      ...(yamlDiagnostic.suggestion !== undefined ? { suggestion: yamlDiagnostic.suggestion } : {}),
    },
    'fx.yaml',
  );
  assert.equal(mapped.code, 'FX000');
  assert.equal(mapped.range.start.line, 2);
  assert.equal(mapped.range.start.character, 0);
  assert.ok(mapped.message.includes('Invalid YAML'));
});

test('config quick fix replaces deprecated keys', () => {
  const yaml = 'project:\n  interpolate: true\n';
  const diagnostic = validateConfigText(yaml, { file: 'fx.yaml' }).find((item) => item.ruleId === 'FX711');
  assert.ok(diagnostic);
  const quickFix = configQuickFix(yaml, {
    severity: diagnostic.severity,
    code: diagnostic.code,
    ruleId: diagnostic.ruleId,
    message: diagnostic.message,
    file: diagnostic.file,
    line: diagnostic.line,
    column: diagnostic.column,
    ...(diagnostic.key !== undefined ? { key: diagnostic.key } : {}),
    ...(diagnostic.suggestion !== undefined ? { suggestion: diagnostic.suggestion } : {}),
  });
  assert.ok(quickFix);
  const edit = quickFix.edits[0];
  assert.ok(edit);
  const lines = yaml.split('\n');
  const lineIndex = edit.range.start.line;
  const line = lines[lineIndex] ?? '';
  lines[lineIndex] = line.slice(0, edit.range.start.character) + edit.newText + line.slice(edit.range.end.character);
  assert.equal(lines.join('\n'), 'project:\n  interpolation: true\n');
  const direct = configSuggestionEdit(yaml, {
    severity: 'warning',
    code: 'FX711',
    message: 'old',
    file: 'fx.yaml',
    line: 2,
    column: 3,
    key: 'interpolate',
    suggestion: 'interpolation',
  });
  assert.equal(direct?.newText, 'interpolation');
});
