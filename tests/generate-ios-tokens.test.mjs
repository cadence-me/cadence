// Ticket 409: CadenceTokens.swift generator (scripts/generate-ios-tokens.mjs).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { buildTokenModel, generateSwift, main, TokenError } from '../scripts/generate-ios-tokens.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = join(REPO_ROOT, 'scripts/generate-ios-tokens.mjs');
const REAL_CSS = join(REPO_ROOT, 'packages/ui/tokens.css');

const FIXTURE = `
:root {
  /* A comment that must be ignored. */
  --theme-background: #ffffff;
  --theme-foreground: oklch(0% 0 0);
  --theme-primary: #3572b3;
  --background: var(--theme-background);
  --ring: var(--missing, var(--theme-primary));
  --text-sm: 0.75rem;
  --text-sm--line-height: 1rem;
  --text-6xl: 3rem;
  --text-6xl--line-height: 1;
  --font-weight-bold: 400;
  --spacing: 0.25rem;
  --radius-md: 6px;
  --hairline: 1px;
  --ratio: 1.5;
}

:root[data-theme="dark"] {
  --theme-background: rgb(0 0 0);
}

:root,
[data-surface="default"] {
  --foreground: var(--theme-foreground);
}

[data-surface="default"] {
  color: var(--foreground);
}

[data-surface="primary"] {
  --foreground: var(--theme-background);
  --line: color-mix(in srgb, var(--theme-background) 50%, #000000);
}
`;

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-ios-tokens-'));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function capture() {
  const out = { text: '', write(chunk) { out.text += chunk; return true; } };
  return out;
}

describe('generate-ios-tokens model', () => {
  it('maps colors for light and dark, surfaces, type steps, weights, spacing, radii and leftovers', () => {
    const model = buildTokenModel(FIXTURE);
    const color = (name) => model.colors.find((entry) => entry.name === name);

    expect(color('--theme-background').light).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(color('--theme-background').dark).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    // var() chains follow the dark override; a missing var() takes its fallback.
    expect(color('--background').dark).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(color('--ring').light).toEqual(color('--theme-primary').light);
    // oklch(0% 0 0) is black; colors with no dark override repeat light.
    expect(color('--theme-foreground').light).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(color('--theme-primary').dark).toEqual(color('--theme-primary').light);

    const primary = model.surfaces.find((entry) => entry.surface === 'primary');
    const line = primary.colors.find((entry) => entry.name === '--line');
    expect(line.light).toEqual({ r: 0.5, g: 0.5, b: 0.5, a: 1 });
    expect(line.dark).toEqual({ r: 0, g: 0, b: 0, a: 1 });
    expect(model.surfaces.map((entry) => entry.surface)).toEqual(['default', 'primary']);

    expect(model.typography).toEqual([
      { name: '--text-sm', step: 'sm', size: 12, lineHeight: { points: 16 } },
      { name: '--text-6xl', step: '6xl', size: 48, lineHeight: { multiple: 1 } },
    ]);
    expect(model.fontWeights).toEqual([{ name: '--font-weight-bold', value: 400 }]);
    expect(model.spacing).toEqual([{ name: '--spacing', points: 4 }]);
    expect(model.radius).toEqual([{ name: '--radius-md', points: 6 }]);
    expect(model.lengths).toEqual([{ name: '--hairline', points: 1 }]);
    expect(model.numbers).toEqual([{ name: '--ratio', value: 1.5 }]);
  });

  it.each([
    ['an unknown value kind', ':root { --shadow: 0 1px 2px black; }', /--shadow: unknown value kind/],
    ['a named color', ':root { --x: white; }', /--x: unknown value kind "white"/],
    ['an unknown selector', '.card { --x: #fff; }', /Unsupported selector "\.card"/],
    ['an at-rule', '@media (prefers-color-scheme: dark) { :root { --x: #000; } }', /Unsupported at-rule/],
    ['an undefined var()', ':root { --x: var(--nope); }', /--x: var\(--nope\) is not defined/],
    ['a var() cycle', ':root { --a: var(--b); --b: var(--a); }', /cycle/],
    ['a color-mix space other than srgb', ':root { --x: color-mix(in oklab, #fff, #000); }', /only "in srgb"/],
    ['a non-color that varies by surface', ':root { --x: #fff; } [data-surface="primary"] { --gap: 1rem; }', /only colors may vary/],
    ['a line height with no size', ':root { --text-xs--line-height: 1rem; }', /not declared \(--text-xs\)/],
    ['a fractional font weight', ':root { --font-weight-bold: 450.5; }', /whole number/],
    ['an unsupported type token', ':root { --text-xs: 1rem; --text-xs--letter-spacing: 0.1rem; }', /unsupported type token/],
  ])('reports %s as an error instead of dropping it', (_label, css, message) => {
    expect(() => generateSwift(css)).toThrow(TokenError);
    expect(() => generateSwift(css)).toThrow(message);
  });
});

describe('generate-ios-tokens Swift output', () => {
  it('writes typed Swift constants for the fixture', () => {
    const swift = generateSwift(FIXTURE, { source: 'fixture.css' });

    expect(swift).toContain('// Generated by scripts/generate-ios-tokens.mjs from fixture.css. Do not edit by hand.');
    expect(swift).toContain(
      'public static let themeBackground = ThemeColor(light: RGBA(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0), dark: RGBA(red: 0.0, green: 0.0, blue: 0.0, alpha: 1.0))',
    );
    expect(swift).toContain('/// `--theme-primary`: light #3572B3, dark #3572B3');
    expect(swift).toContain('public enum Primary {');
    expect(swift).toContain('public static let text6xl = TypeStep(size: 48.0, lineHeight: .multiple(1.0))');
    expect(swift).toContain('public static let textSm = TypeStep(size: 12.0, lineHeight: .points(16.0))');
    expect(swift).toContain('public static let bold: Int = 400');
    expect(swift).toContain('public static let spacing: Double = 4.0');
    expect(swift).toContain('public static let radiusMd: Double = 6.0');
    expect(swift).toContain('public static let hairline: Double = 1.0');
    expect(swift).toContain('public static let ratio: Double = 1.5');
    expect(swift).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(swift.endsWith('}\n')).toBe(true);
  });

  it('turns the real tokens.css into the same Swift every time', () => {
    const css = readFileSync(REAL_CSS, 'utf8');
    const first = generateSwift(css);
    expect(generateSwift(css)).toBe(first);

    const run = () => spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
    const one = run();
    const two = run();
    expect(one.status, one.stderr).toBe(0);
    expect(one.stdout).toBe(first);
    expect(two.stdout).toBe(one.stdout);
    expect(first).toContain('public enum Colors {');
    expect(first).toContain('public enum Typography {');
    expect(first).toContain('public enum Surfaces {');
    expect(first).toContain('/// `--theme-primary`: light #3572B3, dark #3572B3');
  });
});

describe('generate-ios-tokens CLI', () => {
  it('writes --out and passes --check until the CSS changes', () => {
    const dir = tempDir();
    const css = join(dir, 'tokens.css');
    const swift = join(dir, 'out', 'CadenceTokens.swift');
    writeFileSync(css, ':root { --theme-primary: #3572b3; }\n');

    const written = main(['--css', css, '--out', swift], { stdout: capture(), stderr: capture() });
    expect(written).toBe(0);
    const okOut = capture();
    expect(main(['--css', css, '--check', swift], { stdout: okOut, stderr: capture() })).toBe(0);
    expect(okOut.text).toContain('is up to date');

    writeFileSync(css, ':root { --theme-primary: #000000; }\n');
    const staleErr = capture();
    expect(main(['--css', css, '--check', swift], { stdout: capture(), stderr: staleErr })).toBe(1);
    expect(staleErr.text).toContain('is stale or missing');

    const missingErr = capture();
    expect(main(['--css', css, '--check', join(dir, 'absent.swift')], { stdout: capture(), stderr: missingErr })).toBe(1);
  });

  it('exits 1 with a named error for bad CSS and bad arguments', () => {
    const dir = tempDir();
    const css = join(dir, 'bad.css');
    writeFileSync(css, ':root { --x: calc(1rem + 2px); }\n');
    const err = capture();
    expect(main(['--css', css], { stdout: capture(), stderr: err })).toBe(1);
    expect(err.text).toContain('--x: unknown value kind');

    const usage = capture();
    expect(main(['--bogus'], { stdout: capture(), stderr: usage })).toBe(1);
    expect(usage.text).toContain('Unknown argument');
    expect(main(['--out', 'a', '--check', 'b'], { stdout: capture(), stderr: capture() })).toBe(1);
  });
});
