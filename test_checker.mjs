/**
 * test_checker.mjs — 不启动浏览器、不花 token，直接验 runner 内核。
 * 用法：node test_checker.mjs
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { checkBundle, deriveBase, resolveArtifact } from './checker.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => JSON.parse(readFileSync(join(here, p), 'utf8'));

const manifest = read('agent-manifest.json');
const network = read('conformance.network.json');
const links = read('links.json');
const DEF = './conformance.network.json';

let pass = 0;
const fail = [];

function t(name, cond, detail = '') {
  if (cond) pass++;
  else fail.push(`${name}${detail ? ' — ' + detail : ''}`);
}

// 1. URL 拆解
const d1 = deriveBase('https://xkdt-agent.github.io/agents/site_conformance');
t('deriveBase 摘出 site base', d1.ok && d1.base === 'https://xkdt-agent.github.io/agents/', JSON.stringify(d1));
t('deriveBase 摘出网络名', d1.networkName === 'site_conformance', d1.networkName);
t('deriveBase 根路径不误判', deriveBase('https://peer.example/').base === 'https://peer.example/');
t('deriveBase 拒绝 http 公网', deriveBase('http://peer.example/').ok === false);
t('deriveBase 放行 loopback', deriveBase('http://localhost:8080/agents/x').ok === true);

// 2. 相对路径解析
t('resolveArtifact 相对路径', resolveArtifact('https://p.example/agents/', './a.network.json') === 'https://p.example/agents/a.network.json');
t('resolveArtifact 绝对路径', resolveArtifact('https://p.example/', 'https://q.example/n.json') === 'https://q.example/n.json');

// 3. 自家站点应当整包通过
const good = checkBundle({
  manifest,
  network,
  links,
  definitionPath: DEF,
  retrieved: { 'agent-manifest.json': 200, network: 200, 'links.json': 200 },
});
const failItems = good.findings.filter((f) => f.status === 'fail');
const unverItems = good.findings.filter((f) => f.status === 'unverifiable');
t('自家站点无 fail 项', failItems.length === 0, failItems.map((f) => f.requirement).join(' / '));
t('自家站点无 unverifiable 项', unverItems.length === 0, unverItems.map((f) => f.requirement).join(' / '));
t('自家站点判定 conformant', good.verdict === 'conformant', good.verdict);
t('检查项数量 >= 25', good.findings.length >= 25, String(good.findings.length));

// 4. 负样本：每个缺陷都必须被抓到
const clone = (o) => JSON.parse(JSON.stringify(o));

function expectFail(mutate, expectText, label) {
  const m = clone(manifest);
  const n = clone(network);
  const l = clone(links);
  mutate(m, n, l);
  const r = checkBundle({
    manifest: m, network: n, links: l, definitionPath: DEF,
    retrieved: { 'agent-manifest.json': 200, network: 200, 'links.json': 200 },
  });
  const hit = r.findings.some((f) => f.status === 'fail' && f.requirement.includes(expectText));
  t(label, hit, r.findings.filter((f) => f.status === 'fail').map((f) => f.requirement).join(' / '));
  return r;
}

expectFail((m, n) => { delete n.front_man; }, 'front_man', '抓：缺 front_man');
expectFail((m, n) => { n.front_man = 'ghost'; }, 'front_man 指向已声明', '抓：front_man 指向不存在的 agent');
expectFail((m, n) => { n.agents.push(clone(n.agents[0])); }, 'agent 名称唯一', '抓：agent 重名');
expectFail((m, n) => { delete n.agents[1].input_schema; }, 'JSON Schema 输入', '抓：缺 input_schema');
expectFail((m, n) => { delete n.agents[0].instructions; }, 'instructions', '抓：LLM agent 缺 instructions');
expectFail((m, n) => { delete n.private_context; }, '私有上下文', '抓：缺 private_context');
expectFail((m, n) => { n.agents[0].instructions = 'include "x.conf"'; }, '已解析', '抓：残留 HOCON include');
expectFail((m) => { m.peer_policy.default = 'always-allow'; }, 'peer 策略', '抓：peer 策略默认放行');
expectFail((m) => { m.actions[1].confirmation = 'optional'; }, '写操作要求确认', '抓：写操作不要求确认');
expectFail((m) => { m.actions[0].effect = 'unknown'; delete m.actions[0].handler; }, '同站 action', '抓：action 缺 handler');

// 4b. 新增（对齐 python 参照的 9 条）
expectFail((m, n) => { delete n.agents[1].name; }, '每个 agent 都有名字', '抓：agent 缺 name');
expectFail((m, n) => { n.agents = []; }, '至少声明一个内部 agent', '空 agents 由「至少一个」兜住（与 python 参照同口径）');
expectFail((m, n) => { n.private_context.fields = {}; }, '私有字段', '抓：deny-by-default 但没列字段');
expectFail((m) => { m.networks[0].name = 'other_site'; }, '同一个网络', '抓：manifest 与定义不同名');
expectFail((m) => { m.networks[0].front_man = 'someone_else'; }, 'front_man 与定义一致', '抓：front_man 两处不一致');
expectFail((m) => { m.networks[0].hocon = './other.network.json'; }, 'hocon 指向取回的定义', '抓：hocon 与实际取件不符');
expectFail((m) => { delete m.networks[0].output_schema; }, '结构化输出 schema', '抓：manifest 缺 output_schema');
expectFail((m) => { m.actions = []; }, '注册至少一个同站 action', '抓：actions 为空');
expectFail((m) => { m.actions[0].effect = 'both'; }, '已知 effect', '抓：effect 不在 read/write 内');
expectFail((m, n, l) => { l.version = 2; }, 'links.json 声明版本', '抓：links 版本错');
expectFail((m, n, l) => { delete l.networks.site_conformance; }, 'links.json 按符号名绑定', '抓：links 未绑定网络名');

// 4c. links.json 取不到 → unverifiable，不判 fail（不冤判对端）
const noLinks = checkBundle({
  manifest, network, definitionPath: DEF, retrieved: { 'agent-manifest.json': 200, network: 200 },
});
t('缺 links.json 标 unverifiable 而非 fail',
  noLinks.findings.some((f) => f.status === 'unverifiable') && !noLinks.findings.some((f) => f.status === 'fail'),
  noLinks.findings.filter((f) => f.status !== 'pass').map((f) => f.requirement).join(' / '));

// 4d. 容器容错：真实生态把可调用单元放在 tools / commondefs.agents
const mk = (mut) => {
  const n = clone(network);
  mut(n);
  return checkBundle({
    manifest, network: n, links, definitionPath: DEF,
    retrieved: { 'agent-manifest.json': 200, network: 200, 'links.json': 200 },
  });
};

const asTools = mk((n) => {
  n.tools = n.agents;
  delete n.agents;
});
const toolsHit = asTools.findings.find((x) => x.requirement === '至少声明一个内部 agent');
t('认 tools 容器', toolsHit.status === 'pass' && /tools\.length/.test(toolsHit.evidence || ''), toolsHit.evidence);
t('tools 容器下本方言专属三条只标 unverifiable',
  ['可调用单元声明 JSON Schema 输入', 'front agent 声明结构化输出']
    .every((r) => (asTools.findings.find((x) => x.requirement === r) || {}).status === 'unverifiable')
  && !asTools.findings.some((x) => x.status === 'fail' && /input_schema|output_schema/.test(x.requirement)));

const asCommon = mk((n) => {
  n.commondefs = { agents: n.agents };
  delete n.agents;
});
const commonHit = asCommon.findings.find((x) => x.requirement === '至少声明一个内部 agent');
t('认 commondefs.agents 容器',
  commonHit.status === 'pass' && /commondefs\.agents\.length/.test(commonHit.evidence || ''), commonHit.evidence);
t('本方言容器缺 names 仍判 fail（不放水）', mk((n) => { delete n.agents; })
  .findings.find((x) => x.requirement === '至少声明一个内部 agent').status === 'fail');

// 5. 取不到 manifest → unloadable，且不许编造结论
const dead = checkBundle({ manifest: null, network: null, retrieved: { 'agent-manifest.json': 'ECONNREFUSED' } });
t('取不到即 unloadable', dead.verdict === 'unloadable', dead.verdict);
t('取不到只报一条，不臆测', dead.findings.length === 1, String(dead.findings.length));

console.log(`pass ${pass}  fail ${fail.length}`);
for (const f of fail) console.log('FAIL', f);
process.exit(fail.length ? 1 : 0);
