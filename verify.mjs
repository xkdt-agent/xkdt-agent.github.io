/**
 * verify.mjs — one command to verify the whole submission surface.
 *
 * Runs three independent suites against the files in this folder:
 *   1. test_checker.mjs   unit tests for the deterministic checker kernel
 *   2. selftest.mjs       end-to-end: serves this folder, resolves every
 *                         artifact over real HTTP, expects 32/32 pass
 *   3. negatives.mjs      3 deliberately broken descriptors must be rejected
 *
 * Usage:  node verify.mjs
 * Exit:   0 only if all three pass. No dependencies, no network except localhost
 *         plus one fetch of the live bundle by negatives.mjs.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const suites = [
  { file: 'test_checker.mjs', name: 'checker kernel unit tests', expect: 0 },
  { file: 'selftest.mjs', name: 'interop selftest (32/32)', expect: 0 },
  { file: 'negatives.mjs', name: 'negatives rejected (3/3)', expect: 0 },
];

const rows = [];
let failed = 0;

for (const s of suites) {
  const r = spawnSync(process.execPath, [path.join(HERE, s.file)], {
    cwd: HERE,
    encoding: 'utf8',
    timeout: 120_000,
  });
  const ok = r.status === s.expect;
  if (!ok) failed++;
  rows.push({ ...s, status: r.status, ok });
  // Keep output short: surface the last non-empty line of each suite.
  const tail = (r.stdout || '').trim().split('\n').filter(Boolean).pop() || (r.stderr || '').trim().split('\n').pop() || '';
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${s.name.padEnd(30)} exit=${r.status}  ${tail.slice(0, 90)}`);
}

console.log('');
console.log(`RESULT: ${suites.length - failed}/${suites.length} suites passed`);
process.exit(failed === 0 ? 0 : 2);
