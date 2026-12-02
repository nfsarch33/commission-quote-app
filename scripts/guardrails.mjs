#!/usr/bin/env node
/**
 * Deterministic AI-coding CI guardrails:
 * 1. OpenAPI codegen drift check (contracts/openapi.yaml === src/generated/openapi.ts)
 * 2. Zero suppressed lint/type checks or AI placeholders in production source
 * 3. Zero skipped or focused tests in unit/integration/E2E suites
 * 4. Strict browser secret-boundary check (src/web and built dist/web)
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const failures = [];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'coverage') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// 1. OpenAPI codegen drift check
{
  const tmp = mkdtempSync(join(tmpdir(), 'cqa-openapi-'));
  try {
    const outPath = join(tmp, 'openapi.ts');
    const cli = join(ROOT, 'node_modules', 'openapi-typescript', 'bin', 'cli.js');
    execFileSync(process.execPath, [cli, join(ROOT, 'contracts', 'openapi.yaml'), '-o', outPath], {
      stdio: 'pipe',
    });
    const expected = readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n');
    const committedPath = join(ROOT, 'src', 'generated', 'openapi.ts');
    if (!existsSync(committedPath)) {
      failures.push('Missing src/generated/openapi.ts — run `npm run codegen`.');
    } else {
      const actual = readFileSync(committedPath, 'utf8').replace(/\r\n/g, '\n');
      if (actual !== expected) {
        failures.push('OpenAPI codegen drift: src/generated/openapi.ts does not match contracts/openapi.yaml — run `npm run codegen`.');
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 2. Anti-shortcut & placeholder check on production source
const srcFiles = walk(join(ROOT, 'src')).filter(
  (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f) && !f.includes(`${join('src', 'generated')}`),
);

const FORBIDDEN_SRC = [
  { re: /@ts-ignore|@ts-nocheck|@ts-expect-error/, label: 'TypeScript suppression directive' },
  { re: /eslint-disable/, label: 'ESLint suppression directive' },
  { re: /\b(?:TODO|FIXME|XXX)\b/, label: 'Unresolved placeholder comment' },
  { re: /\bdebugger\b/, label: 'Debugger statement' },
];

for (const file of srcFiles) {
  const rel = relative(ROOT, file);
  const content = readFileSync(file, 'utf8');
  for (const rule of FORBIDDEN_SRC) {
    if (rule.re.test(content)) {
      failures.push(`${rel}: contains forbidden ${rule.label}`);
    }
  }
  if (rel.startsWith(join('src', 'web')) && /\bconsole\.log\(/.test(content)) {
    failures.push(`${rel}: contains console.log() in browser UI code`);
  }
}

// 3. No skipped or focused tests
const testFiles = [
  ...walk(join(ROOT, 'src')).filter((f) => /\.test\.(ts|tsx)$/.test(f)),
  ...walk(join(ROOT, 'e2e')).filter((f) => /\.spec\.(ts|tsx)$/.test(f)),
];
const FORBIDDEN_TESTS = /\b(?:it|test|describe)\.(?:skip|only)\(|\b(?:xit|xdescribe|fit|fdescribe)\(/;
for (const file of testFiles) {
  const rel = relative(ROOT, file);
  const content = readFileSync(file, 'utf8');
  if (FORBIDDEN_TESTS.test(content)) {
    failures.push(`${rel}: contains skipped or focused test`);
  }
}

// 4. Secret boundary in browser source and built bundle
const webSrcFiles = srcFiles.filter((f) => relative(ROOT, f).startsWith(join('src', 'web')));
const webBuiltFiles = walk(join(ROOT, 'dist', 'web')).filter((f) => /\.(js|html|css)$/.test(f));
const SECRET_LEAK_RE = /VENDOR_API_KEY|VENDOR_BASE_URL|NEXT_PUBLIC_VENDOR|\/v1\/commission-quotes|['"]api-key['"]/;
for (const file of [...webSrcFiles, ...webBuiltFiles]) {
  const rel = relative(ROOT, file);
  const content = readFileSync(file, 'utf8');
  if (SECRET_LEAK_RE.test(content)) {
    failures.push(`${rel}: browser asset references server-only vendor secret/endpoint`);
  }
}

if (failures.length > 0) {
  console.error('AI-coding guardrails FAILED:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `AI-coding guardrails PASSED (OpenAPI codegen synced, ${srcFiles.length} prod files clean, ${testFiles.length} test files clean, ${webBuiltFiles.length} built web assets clean).`,
);
