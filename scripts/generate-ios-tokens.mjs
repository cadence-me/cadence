#!/usr/bin/env node
// Ticket 409: generate CadenceTokens.swift from packages/ui/tokens.css for the future
// iPhone app. tokens.css stays the single source of truth; this script only reads it.
//
//   node scripts/generate-ios-tokens.mjs                      Swift source to stdout
//   node scripts/generate-ios-tokens.mjs --out <file>         write the Swift file
//   node scripts/generate-ios-tokens.mjs --check <file>       exit 1 when <file> is stale
//   node scripts/generate-ios-tokens.mjs --css <file> ...     read another CSS file
//
// What it maps (every custom property the file declares):
// - Colors (hex, rgb(), oklch(), color-mix(in srgb, ...), and var() chains that end in one)
//   become sRGB components with a light and a dark value. Dark comes from a
//   `:root[data-theme="dark"]` (or `[data-theme="dark"]`) block; with none, dark repeats light.
//   Out-of-gamut oklch values are clamped to sRGB.
// - Colors declared under `[data-surface="<name>"]` also appear under Surfaces.<Name>,
//   resolved the way CSS inheritance resolves them on that surface.
// - `--text-<step>` and `--text-<step>--line-height` become Typography steps (points,
//   1rem = 16pt; a unitless line height is a multiple of the size).
// - `--font-weight-*` become integer weights; `--spacing*` and `--radius*` become points.
// - Any other length becomes Lengths, any other number becomes Numbers.
// Anything else (an unknown value kind, selector, at-rule, or an unresolvable var()) is an
// error naming the token, never a silently dropped value. The output has no timestamps,
// so the same CSS always gives byte-identical Swift.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CSS = 'packages/ui/tokens.css';
const POINTS_PER_REM = 16;

export class TokenError extends Error {}

// ---------------------------------------------------------------------------
// CSS reading

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Top-level `selector { body }` rules. Nested blocks and at-rules are errors. */
export function parseRules(css) {
  const text = stripComments(css);
  const rules = [];
  let index = 0;
  while (index < text.length) {
    const open = text.indexOf('{', index);
    if (open === -1) {
      if (text.slice(index).trim()) throw new TokenError(`Unexpected text after the last rule: "${text.slice(index).trim().slice(0, 40)}"`);
      break;
    }
    const selector = text.slice(index, open).trim();
    if (selector.startsWith('@')) throw new TokenError(`Unsupported at-rule "${selector}". Extend scripts/generate-ios-tokens.mjs to map it.`);
    const close = text.indexOf('}', open);
    if (close === -1) throw new TokenError(`Unclosed rule "${selector}".`);
    const body = text.slice(open + 1, close);
    if (body.includes('{')) throw new TokenError(`Nested block inside "${selector}" is not supported.`);
    const declarations = [];
    for (const part of body.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const colon = trimmed.indexOf(':');
      if (colon === -1) throw new TokenError(`Malformed declaration "${trimmed}" in "${selector}".`);
      declarations.push({ name: trimmed.slice(0, colon).trim(), value: trimmed.slice(colon + 1).trim().replace(/\s+/g, ' ') });
    }
    rules.push({ selector, declarations });
    index = close + 1;
  }
  return rules;
}

/** Maps one selector to the theme and surface it sets tokens for, or null when unknown. */
function classifySelector(selector) {
  const normalized = selector.replace(/'/g, '"').replace(/\s+/g, ' ').trim();
  if (normalized === ':root') return { theme: 'light', surface: null };
  if (normalized === ':root[data-theme="dark"]' || normalized === '[data-theme="dark"]') return { theme: 'dark', surface: null };
  const surface = /^\[data-surface="([a-z][a-z0-9-]*)"\]$/.exec(normalized);
  if (surface) return { theme: 'light', surface: surface[1] };
  return null;
}

/**
 * Groups custom-property declarations by scope. A scope is `${theme}|${surface}`.
 * Ordinary properties (`color: ...`) are not tokens and are skipped.
 */
export function collectScopes(css) {
  const scopes = new Map();
  const surfaces = [];
  for (const rule of parseRules(css)) {
    const custom = rule.declarations.filter((declaration) => declaration.name.startsWith('--'));
    if (custom.length === 0) continue;
    for (const selector of rule.selector.split(',')) {
      const target = classifySelector(selector);
      if (!target) throw new TokenError(`Unsupported selector "${selector.trim()}" declares tokens. Extend scripts/generate-ios-tokens.mjs to map it.`);
      if (target.surface && !surfaces.includes(target.surface)) surfaces.push(target.surface);
      const key = `${target.theme}|${target.surface ?? ''}`;
      if (!scopes.has(key)) scopes.set(key, []);
      scopes.get(key).push(...custom);
    }
  }
  return { scopes, surfaces };
}

// ---------------------------------------------------------------------------
// var() resolution

/** The declarations visible in one theme on one surface, in cascade order. */
function contextDeclarations(scopes, theme, surface) {
  const layers = [scopes.get('light|') ?? []];
  if (theme === 'dark') layers.push(scopes.get('dark|') ?? []);
  if (surface) {
    layers.push(scopes.get(`light|${surface}`) ?? []);
    if (theme === 'dark') layers.push(scopes.get(`dark|${surface}`) ?? []);
  }
  const map = new Map();
  for (const layer of layers) for (const declaration of layer) map.set(declaration.name, declaration.value);
  return map;
}

/** Splits on top-level commas (outside parentheses). */
function splitTopLevel(text, separator = ',') {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

function substituteVars(value, map, token, stack) {
  let output = '';
  let index = 0;
  while (index < value.length) {
    const found = value.indexOf('var(', index);
    if (found === -1) {
      output += value.slice(index);
      break;
    }
    output += value.slice(index, found);
    let depth = 0;
    let end = found + 3;
    for (; end < value.length; end += 1) {
      if (value[end] === '(') depth += 1;
      else if (value[end] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) throw new TokenError(`${token}: unbalanced var() in "${value}".`);
    const [name, ...fallbackParts] = splitTopLevel(value.slice(found + 4, end));
    const fallback = fallbackParts.length ? fallbackParts.join(', ') : null;
    output += resolveName(name, map, token, stack, fallback);
    index = end + 1;
  }
  return output.trim();
}

function resolveName(name, map, token, stack, fallback = null) {
  if (stack.includes(name)) throw new TokenError(`${token}: var() cycle ${[...stack, name].join(' -> ')}.`);
  if (!map.has(name)) {
    if (fallback !== null) return substituteVars(fallback, map, token, stack);
    throw new TokenError(`${token}: var(${name}) is not defined in this scope.`);
  }
  return substituteVars(map.get(name), map, token, [...stack, name]);
}

// ---------------------------------------------------------------------------
// Value kinds

const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;

function parseNumberOrPercent(text, percentScale) {
  if (text.endsWith('%')) {
    const body = text.slice(0, -1);
    if (!NUMBER.test(body)) return null;
    return (Number(body) / 100) * percentScale;
  }
  return NUMBER.test(text) ? Number(text) : null;
}

function parseHex(text) {
  const match = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
  if (!match) return null;
  let hex = match[1];
  if (hex.length <= 4) hex = [...hex].map((char) => char + char).join('');
  const channel = (i) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return { r: channel(0), g: channel(2), b: channel(4), a: hex.length === 8 ? channel(6) : 1 };
}

function functionArgs(text, name) {
  const match = new RegExp(`^${name}\\((.*)\\)$`, 'i').exec(text);
  return match ? match[1].trim() : null;
}

function splitAlpha(args) {
  const [main, alpha] = args.split('/').map((part) => part.trim());
  const parts = main.includes(',') ? main.split(',').map((part) => part.trim()) : main.split(/\s+/);
  return { parts, alpha: alpha === undefined ? null : alpha };
}

function parseRgb(text) {
  const args = functionArgs(text, 'rgba?');
  if (args === null) return null;
  let { parts, alpha } = splitAlpha(args);
  if (parts.length === 4 && alpha === null) alpha = parts.pop();
  if (parts.length !== 3) return null;
  const channels = parts.map((part) => parseNumberOrPercent(part, 255));
  const a = alpha === null ? 1 : parseNumberOrPercent(alpha, 1);
  if (channels.some((value) => value === null) || a === null) return null;
  return { r: channels[0] / 255, g: channels[1] / 255, b: channels[2] / 255, a };
}

function linearToGamma(x) {
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/** CSS Color 4 oklch() to gamma-encoded sRGB, clamped to the sRGB gamut. */
function parseOklch(text) {
  const args = functionArgs(text, 'oklch');
  if (args === null) return null;
  const { parts, alpha } = splitAlpha(args);
  if (parts.length !== 3) return null;
  const lightness = parseNumberOrPercent(parts[0], 1);
  const chroma = parseNumberOrPercent(parts[1], 0.4);
  const hue = parts[2].endsWith('deg') ? Number(parts[2].slice(0, -3)) : NUMBER.test(parts[2]) ? Number(parts[2]) : null;
  const a = alpha === null ? 1 : parseNumberOrPercent(alpha, 1);
  if ([lightness, chroma, hue, a].some((value) => value === null || Number.isNaN(value))) return null;
  const radians = (hue * Math.PI) / 180;
  const labA = chroma * Math.cos(radians);
  const labB = chroma * Math.sin(radians);
  const l = (lightness + 0.3963377774 * labA + 0.2158037573 * labB) ** 3;
  const m = (lightness - 0.1055613458 * labA - 0.0638541728 * labB) ** 3;
  const s = (lightness - 0.0894841775 * labA - 1.291485548 * labB) ** 3;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return { r: clamp01(linearToGamma(r)), g: clamp01(linearToGamma(g)), b: clamp01(linearToGamma(b)), a };
}

/** CSS Color 5 color-mix() in sRGB, with premultiplied alpha. Other spaces are errors. */
function parseColorMix(text, token) {
  const args = functionArgs(text, 'color-mix');
  if (args === null) return null;
  const [space, first, second, ...rest] = splitTopLevel(args);
  if (rest.length || !first || !second) throw new TokenError(`${token}: color-mix() needs a color space and two colors: "${text}".`);
  if (space.replace(/\s+/g, ' ').toLowerCase() !== 'in srgb') {
    throw new TokenError(`${token}: color-mix() ${space} is not supported (only "in srgb"): "${text}".`);
  }
  const part = (source) => {
    const trailing = /^(.*\S)\s+(-?(?:\d+\.?\d*|\.\d+))%$/.exec(source);
    const leading = /^(-?(?:\d+\.?\d*|\.\d+))%\s+(.*)$/.exec(source);
    const [colorText, percent] = trailing ? [trailing[1], Number(trailing[2])] : leading ? [leading[2], Number(leading[1])] : [source, null];
    const color = parseColor(colorText, token);
    if (!color) throw new TokenError(`${token}: color-mix() operand "${colorText}" is not a color.`);
    return { color, percent };
  };
  const one = part(first);
  const two = part(second);
  let p1 = one.percent;
  let p2 = two.percent;
  if (p1 === null && p2 === null) [p1, p2] = [50, 50];
  else if (p1 === null) p1 = 100 - p2;
  else if (p2 === null) p2 = 100 - p1;
  const sum = p1 + p2;
  if (p1 < 0 || p2 < 0 || sum <= 0) throw new TokenError(`${token}: color-mix() percentages are invalid: "${text}".`);
  const w1 = p1 / sum;
  const w2 = p2 / sum;
  const alpha = one.color.a * w1 + two.color.a * w2;
  const channel = (key) => (alpha === 0 ? 0 : (one.color[key] * one.color.a * w1 + two.color[key] * two.color.a * w2) / alpha);
  return { r: channel('r'), g: channel('g'), b: channel('b'), a: alpha * Math.min(1, sum / 100) };
}

function parseColor(text, token) {
  return parseHex(text) ?? parseRgb(text) ?? parseOklch(text) ?? parseColorMix(text, token);
}

/** Classifies one fully resolved value: a color, a length in points, or a plain number. */
export function classifyValue(value, token) {
  const color = parseColor(value, token);
  if (color) return { kind: 'color', color };
  const length = /^(-?(?:\d+\.?\d*|\.\d+))(rem|px)$/.exec(value);
  if (length) return { kind: 'length', points: Number(length[1]) * (length[2] === 'rem' ? POINTS_PER_REM : 1) };
  if (NUMBER.test(value)) return { kind: 'number', value: Number(value) };
  throw new TokenError(`${token}: unknown value kind "${value}". Extend scripts/generate-ios-tokens.mjs to map it.`);
}

// ---------------------------------------------------------------------------
// Token model

function resolveIn(scopes, theme, surface, name) {
  const map = contextDeclarations(scopes, theme, surface);
  return classifyValue(resolveName(name, map, name, []), name);
}

function uniqueNames(declarations) {
  const names = [];
  for (const { name } of declarations) if (!names.includes(name)) names.push(name);
  return names;
}

/** Builds the categorized token model from CSS text. */
export function buildTokenModel(css) {
  const { scopes, surfaces } = collectScopes(css);
  if (!scopes.has('light|')) throw new TokenError('tokens.css declares no :root tokens.');

  for (const [key, declarations] of scopes) {
    if (key === 'light|') continue;
    for (const name of uniqueNames(declarations)) {
      const [theme, surface] = key.split('|');
      if (resolveIn(scopes, theme, surface || null, name).kind !== 'color') {
        throw new TokenError(`${name}: only colors may vary by theme or surface (${key.replace('|', ' ').trim()}).`);
      }
    }
  }

  const model = { colors: [], surfaces: [], typography: [], fontWeights: [], spacing: [], radius: [], lengths: [], numbers: [] };
  const lineHeights = new Map();
  for (const name of uniqueNames(scopes.get('light|'))) {
    const light = resolveIn(scopes, 'light', null, name);
    if (light.kind === 'color') {
      model.colors.push({ name, light: light.color, dark: resolveIn(scopes, 'dark', null, name).color });
      continue;
    }
    const lineHeight = /^--text-([a-z0-9]+)--line-height$/.exec(name);
    if (lineHeight) {
      lineHeights.set(lineHeight[1], { name, value: light });
      continue;
    }
    const step = /^--text-([a-z0-9]+)$/.exec(name);
    if (step) {
      if (light.kind !== 'length') throw new TokenError(`${name}: a type size must be a length, not a ${light.kind}.`);
      model.typography.push({ name, step: step[1], size: light.points, lineHeight: null });
      continue;
    }
    if (name.startsWith('--text-')) throw new TokenError(`${name}: unsupported type token. Extend scripts/generate-ios-tokens.mjs to map it.`);
    if (name.startsWith('--font-weight-')) {
      if (light.kind !== 'number' || !Number.isInteger(light.value)) throw new TokenError(`${name}: a font weight must be a whole number.`);
      model.fontWeights.push({ name, value: light.value });
      continue;
    }
    const group = /^--spacing(?:-|$)/.test(name) ? 'spacing' : /^--radius(?:-|$)/.test(name) ? 'radius' : null;
    if (group) {
      if (light.kind !== 'length') throw new TokenError(`${name}: ${group} must be a length, not a ${light.kind}.`);
      model[group].push({ name, points: light.points });
      continue;
    }
    if (light.kind === 'length') model.lengths.push({ name, points: light.points });
    else model.numbers.push({ name, value: light.value });
  }
  for (const [step, { name, value }] of lineHeights) {
    const entry = model.typography.find((item) => item.step === step);
    if (!entry) throw new TokenError(`${name}: line height for a type size that is not declared (--text-${step}).`);
    if (value.kind === 'color') throw new TokenError(`${name}: a line height must be a length or a number.`);
    entry.lineHeight = value.kind === 'length' ? { points: value.points } : { multiple: value.value };
  }

  for (const surface of surfaces) {
    const names = uniqueNames([...(scopes.get(`light|${surface}`) ?? []), ...(scopes.get(`dark|${surface}`) ?? [])]);
    model.surfaces.push({
      surface,
      colors: names.map((name) => ({
        name,
        light: resolveIn(scopes, 'light', surface, name).color,
        dark: resolveIn(scopes, 'dark', surface, name).color,
      })),
    });
  }
  return model;
}

// ---------------------------------------------------------------------------
// Swift output

const SWIFT_KEYWORDS = new Set([
  'associatedtype', 'class', 'deinit', 'enum', 'extension', 'fileprivate', 'func', 'import', 'init', 'inout', 'internal', 'let',
  'open', 'operator', 'private', 'protocol', 'public', 'rethrows', 'static', 'struct', 'subscript', 'typealias', 'var', 'break',
  'case', 'continue', 'default', 'defer', 'do', 'else', 'fallthrough', 'for', 'guard', 'if', 'in', 'repeat', 'return', 'switch',
  'where', 'while', 'as', 'any', 'catch', 'false', 'is', 'nil', 'super', 'self', 'Self', 'throw', 'throws', 'true', 'try', 'Type',
]);

function camelCase(text) {
  const words = text.replace(/^-+/, '').split(/-+/).filter(Boolean);
  const identifier = words.map((word, i) => (i === 0 ? word : word[0].toUpperCase() + word.slice(1))).join('');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identifier)) throw new TokenError(`--${text.replace(/^-+/, '')}: cannot form a Swift name ("${identifier}").`);
  return SWIFT_KEYWORDS.has(identifier) ? `\`${identifier}\`` : identifier;
}

function pascalCase(text) {
  const name = camelCase(text).replace(/`/g, '');
  return name[0].toUpperCase() + name.slice(1);
}

/** A Double literal with at most four decimals and always a decimal point. */
function double(value) {
  let text = String(Math.round(value * 10000) / 10000);
  if (text === '-0') text = '0';
  return /[.e]/.test(text) ? text : `${text}.0`;
}

function hex({ r, g, b, a }) {
  const byte = (x) => Math.round(clamp01(x) * 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${byte(r)}${byte(g)}${byte(b)}${a < 1 ? byte(a) : ''}`;
}

const rgba = ({ r, g, b, a }) => `RGBA(red: ${double(r)}, green: ${double(g)}, blue: ${double(b)}, alpha: ${double(a)})`;

function assertUnique(entries, where) {
  const seen = new Set();
  for (const { swift, name } of entries) {
    if (seen.has(swift)) throw new TokenError(`${name}: Swift name "${swift}" collides with another token in ${where}.`);
    seen.add(swift);
  }
}

function colorLines(colors, indent, where) {
  const entries = colors.map((color) => ({ ...color, swift: camelCase(color.name) }));
  assertUnique(entries, where);
  return entries.map(({ name, swift, light, dark }) =>
    `${indent}/// \`${name}\`: light ${hex(light)}, dark ${hex(dark)}\n${indent}public static let ${swift} = ThemeColor(light: ${rgba(light)}, dark: ${rgba(dark)})`,
  );
}

function section(lines, name, body, doc) {
  if (body.length === 0) return;
  lines.push('', ...(doc ? [`    /// ${doc}`] : []), `    public enum ${name} {`, ...body, '    }');
}

/** Generates the deterministic Swift source for the given CSS text. */
export function generateSwift(css, { source = DEFAULT_CSS } = {}) {
  const model = buildTokenModel(css);
  const lines = [
    `// Generated by scripts/generate-ios-tokens.mjs from ${source}. Do not edit by hand.`,
    '// Regenerate: node scripts/generate-ios-tokens.mjs --out <path>/CadenceTokens.swift',
    '// Check:      node scripts/generate-ios-tokens.mjs --check <path>/CadenceTokens.swift',
    '// Colors are gamma-encoded sRGB components from 0 to 1. Lengths are points (1rem = 16pt).',
    '',
    'public enum CadenceTokens {',
    '    public struct RGBA: Equatable, Sendable {',
    '        public let red: Double',
    '        public let green: Double',
    '        public let blue: Double',
    '        public let alpha: Double',
    '    }',
    '',
    '    /// A color in light and dark appearance. Dark repeats light when tokens.css has no dark override.',
    '    public struct ThemeColor: Equatable, Sendable {',
    '        public let light: RGBA',
    '        public let dark: RGBA',
    '    }',
    '',
    '    public enum LineHeight: Equatable, Sendable {',
    '        /// An absolute line height in points.',
    '        case points(Double)',
    '        /// A multiple of the font size.',
    '        case multiple(Double)',
    '    }',
    '',
    '    public struct TypeStep: Equatable, Sendable {',
    '        /// Font size in points.',
    '        public let size: Double',
    '        public let lineHeight: LineHeight?',
    '    }',
  ];

  section(lines, 'Colors', colorLines(model.colors, '        ', 'Colors'), 'Colors declared on :root.');

  if (model.surfaces.length) {
    const body = [];
    const surfaceEntries = model.surfaces.map((surface) => ({ ...surface, name: `[data-surface="${surface.surface}"]`, swift: pascalCase(surface.surface) }));
    assertUnique(surfaceEntries, 'Surfaces');
    for (const surface of surfaceEntries) {
      if (body.length) body.push('');
      body.push(`        /// Roles on \`[data-surface="${surface.surface}"]\`.`, `        public enum ${surface.swift} {`);
      body.push(...colorLines(surface.colors, '            ', `Surfaces.${surface.swift}`), '        }');
    }
    section(lines, 'Surfaces', body, 'Surface-scoped roles, resolved as CSS inheritance resolves them on that surface.');
  }

  const typography = model.typography.map((step) => ({ ...step, swift: camelCase(step.name) }));
  assertUnique(typography, 'Typography');
  section(
    lines,
    'Typography',
    typography.map(({ name, swift, size, lineHeight }) => {
      const height = lineHeight === null ? 'nil' : 'points' in lineHeight ? `.points(${double(lineHeight.points)})` : `.multiple(${double(lineHeight.multiple)})`;
      return `        /// \`${name}\`\n        public static let ${swift} = TypeStep(size: ${double(size)}, lineHeight: ${height})`;
    }),
  );

  const scalar = (entries, prefix, where, render) => {
    const named = entries.map((entry) => ({ ...entry, swift: camelCase(entry.name.slice(prefix.length) || entry.name) }));
    assertUnique(named, where);
    return named.map((entry) => `        /// \`${entry.name}\`\n        public static let ${entry.swift}${render(entry)}`);
  };
  section(lines, 'FontWeight', scalar(model.fontWeights, '--font-weight-', 'FontWeight', ({ value }) => `: Int = ${value}`));
  section(lines, 'Spacing', scalar(model.spacing, '--', 'Spacing', ({ points }) => `: Double = ${double(points)}`), 'Points.');
  section(lines, 'Radius', scalar(model.radius, '--', 'Radius', ({ points }) => `: Double = ${double(points)}`), 'Points.');
  section(lines, 'Lengths', scalar(model.lengths, '--', 'Lengths', ({ points }) => `: Double = ${double(points)}`), 'Points.');
  section(lines, 'Numbers', scalar(model.numbers, '--', 'Numbers', ({ value }) => `: Double = ${double(value)}`));

  lines.push('}', '');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// CLI

export function parseArgs(argv) {
  const options = { css: DEFAULT_CSS, out: null, check: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!['--css', '--out', '--check'].includes(flag)) throw new TokenError(`Unknown argument "${flag}". Use --css <file>, --out <file> or --check <file>.`);
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new TokenError(`${flag} needs a file path.`);
    options[flag.slice(2)] = value;
    i += 1;
  }
  if (options.out && options.check) throw new TokenError('Use --out or --check, not both.');
  return options;
}

export function main(argv, { cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr } = {}) {
  try {
    const options = parseArgs(argv);
    const cssPath = resolve(cwd, options.css);
    const source = relative(REPO_ROOT, cssPath).split('\\').join('/');
    const swift = generateSwift(readFileSync(cssPath, 'utf8'), { source: source.startsWith('..') ? options.css : source });
    if (options.check) {
      let current = null;
      try {
        current = readFileSync(resolve(cwd, options.check), 'utf8');
      } catch {
        current = null;
      }
      if (current !== swift) {
        stderr.write(`${options.check} is stale or missing. Regenerate it: node scripts/generate-ios-tokens.mjs --out ${options.check}\n`);
        return 1;
      }
      stdout.write(`${options.check} is up to date.\n`);
      return 0;
    }
    if (options.out) {
      const outPath = resolve(cwd, options.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, swift);
      stderr.write(`Wrote ${options.out}.\n`);
      return 0;
    }
    stdout.write(swift);
    return 0;
  } catch (error) {
    if (error instanceof TokenError) {
      stderr.write(`generate-ios-tokens: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
