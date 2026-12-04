/**
 * negatives.mjs — 负样本自证：故意造 3 个坏输入，看 checker 是否真的说「不」。
 * 用法：node negatives.mjs
 * 输出：每个坏样本的 verdict + 失败规则 + 证据（JSON 路径/取值），供 README 引用。
 * 不启动浏览器、不花 token，纯本地确定性内核。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { checkBundle } from './checker.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(here, p), 'utf8'));
const goodManifest = read('agent-manifest.json');
const goodNetwork = read('conformance.network.json');
const goodLinks = read('links.json');
const DEF = './conformance.network.json';
const clone = (v) => JSON.parse(JSON.stringify(v));

const retrieved = {
  'agent-manifest.json': 200,
  [DEF]: 200,
  'links.json': 200,
};

// 基线：好输入必须 32/32 通过，否则下面的「说不」不算数
const baseline = checkBundle({
  manifest: clone(goodManifest),
  network: clone(goodNetwork),
  links: clone(goodLinks),
  retrieved,
  definitionPath: DEF,
});
const baseFail = baseline.findings.filter((x) => x.status === 'fail').length;
const basePass = baseline.findings.filter((x) => x.status === 'pass').length;

const cases = [
  {
    id: 'A',
    label: 'manifest 指向的网络定义缺失（hocon 没写）',
    build() {
      const m = clone(goodManifest);
      delete m.networks[0].hocon;
      return { manifest: m, network: clone(goodNetwork), links: clone(goodLinks), retrieved, definitionPath: '' };
    },
  },
  {
    id: 'B',
    label: 'agent 的 input_schema 写成字符串（类型错，不是 JSON Schema）',
    build() {
      const n = clone(goodNetwork);
      n.agents[0].input_schema = 'object';
      return { manifest: clone(goodManifest), network: n, links: clone(goodLinks), retrieved, definitionPath: DEF };
    },
  },
  {
    id: 'C',
    label: '顶层字段拼写错：networks 写成 network',
    build() {
      const m = clone(goodManifest);
      m.network = m.networks;
      delete m.networks;
      return { manifest: m, network: clone(goodNetwork), links: clone(goodLinks), retrieved, definitionPath: DEF };
    },
  },
];

const lines = [];
lines.push(`baseline: verdict=${baseline.verdict} pass=${basePass} fail=${baseFail}`);
if (baseFail !== 0) {
  lines.push('!! 基线不干净，负样本证据无效');
  console.log(lines.join('\n'));
  process.exit(1);
}

let bad = 0;
for (const c of cases) {
  const r = checkBundle(c.build());
  const fails = r.findings.filter((x) => x.status === 'fail');
  if (fails.length === 0) bad++;
  lines.push('');
  lines.push(`[${c.id}] ${c.label}`);
  lines.push(`  verdict=${r.verdict}  pass=${r.findings.filter((x) => x.status === 'pass').length}  fail=${fails.length}`);
  for (const fl of fails) {
    lines.push(`  - ${fl.requirement} | ${fl.evidence} | fix: ${fl.fix || '(none)'}`);
  }
  lines.push(`  nextStep: ${r.nextStep}`);
}

lines.push('');
lines.push(bad === 0 ? 'RESULT: all 3 negatives rejected (0 false-accept)' : `RESULT: ${bad} negative(s) slipped through — bug`);
console.log(lines.join('\n'));
process.exit(bad === 0 ? 0 : 2);
