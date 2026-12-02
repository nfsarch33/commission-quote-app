#!/usr/bin/env node
/**
 * Automated mutation smoke gate: injects 4 targeted security, financial,
 * concurrency, and resilience mutants one at a time, asserts each is killed
 * by a concrete Vitest assertion failure, and guarantees original source is restored.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const MUTANTS = [
  {
    id: 'M1-redirect-exfiltration',
    file: 'src/bff/vendorClient.ts',
    from: "redirect: 'error',",
    to: "redirect: 'follow',",
    test: 'src/bff/vendorClient.test.ts',
  },
  {
    id: 'M2-pricing-half-up-rounding',
    file: 'src/vendor/pricing.ts',
    from: 'Math.floor((amountCents * bps + 5_000) / 10_000)',
    to: 'Math.floor((amountCents * bps) / 10_000)',
    test: 'src/vendor/vendor.test.ts',
  },
  {
    id: 'M3-vendor-inflight-idempotency',
    file: 'src/vendor/app.ts',
    from: 'inFlight.set(idempotencyKey, fingerprint);',
    to: '/* mutant: disable in-flight lock */',
    test: 'src/vendor/vendor.test.ts',
  },
  {
    id: 'M4-circuit-breaker-threshold',
    file: 'src/bff/circuitBreaker.ts',
    from: 'if (this.consecutiveFailures >= this.failureThreshold)',
    to: 'if (this.consecutiveFailures > this.failureThreshold)',
    test: 'src/bff/vendorClient.test.ts',
  },
];

let survived = 0;

for (const mutant of MUTANTS) {
  const original = readFileSync(mutant.file, 'utf8');
  if (!original.includes(mutant.from)) {
    console.error(`Mutation gate setup error: pattern not found for ${mutant.id} in ${mutant.file}`);
    process.exit(1);
  }

  writeFileSync(mutant.file, original.replace(mutant.from, mutant.to));
  try {
    const res = spawnSync(`npx vitest run ${mutant.test} --no-color`, {
      encoding: 'utf8',
      shell: true,
    });
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    const killed = res.status !== 0 && /FAIL\s+/.test(combined) && /AssertionError|expected /.test(combined);
    if (!killed) {
      console.error(`SURVIVED: ${mutant.id} (${mutant.file})`);
      survived += 1;
    } else {
      const firstFail = combined
        .split(/\r?\n/)
        .find((line) => /AssertionError:/.test(line))
        ?.trim();
      console.log(`KILLED ${mutant.id}: ${firstFail ?? 'assertion failed'}`);
    }
  } finally {
    writeFileSync(mutant.file, original);
  }
}

if (survived > 0) {
  console.error(`Mutation gate FAILED: ${survived}/${MUTANTS.length} mutant(s) survived.`);
  process.exit(1);
}

console.log(`Mutation gate PASSED: ${MUTANTS.length}/${MUTANTS.length} mutants killed.`);
