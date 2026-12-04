/**
 * app.js — 浏览器内 runtime：取件 → 确定性校验 → 渲染 + 出报告 JSON。
 *
 * 分工是死的：
 *   checker.js 判定事实（纯函数，同一输入永远同一结论）
 *   app.js 只负责搬运字节和画出来，不产生任何判定
 * 所以页面上每一个 pass/fail 都能追到某个 JSON 路径，追不到的不许出现。
 */
import { deriveBase, resolveArtifact, checkBundle, VERDICTS } from './checker.js';

const $ = (id) => document.getElementById(id);

const VERDICT_TEXT = {
  [VERDICTS.OK]: '符合规范',
  [VERDICTS.MOSTLY]: '基本符合（有缺口）',
  [VERDICTS.BAD]: '不符合规范',
  [VERDICTS.UNLOADABLE]: '无法加载',
};

/** 取一个 URL，返回 {status, body}；网络层错误也记成可读的字符串，不抛 */
async function grab(url) {
  try {
    const res = await fetch(url, { cache: 'no-store', redirect: 'follow' });
    const text = await res.text();
    return { status: res.status, ok: res.ok, url: res.url || url, text };
  } catch (err) {
    return { status: `transport-error: ${err && err.name ? err.name : 'failed'}`, ok: false, url, text: '' };
  }
}

function parseJson(text) {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { value: undefined };
  }
}

/**
 * 主链路：URL → 报告。retrieved 记录「真的请求过什么、拿回什么状态」，
 * 这是报告里唯一可以自证的部分。
 */
export async function inspect(input) {
  const d = deriveBase(input);
  if (!d.ok) {
    return { error: d.error === 'insecure-scheme'
      ? `只接受 https 站点（http 仅限 localhost），收到 ${d.detail}`
      : '这不是一个合法 URL', detail: d };
  }

  const retrieved = {};
  const base = d.base;

  const mres = await grab(resolveArtifact(base, 'agent-manifest.json'));
  retrieved['agent-manifest.json'] = mres.status;
  const manifest = mres.ok ? parseJson(mres.text).value : undefined;

  let network;
  const entry = pickNetwork(manifest, d.networkName);
  if (entry && typeof entry.hocon === 'string' && entry.hocon.trim()) {
    const nurl = resolveArtifact(base, entry.hocon.trim());
    if (nurl) {
      const nres = await grab(nurl);
      retrieved['network'] = nres.status;
      retrieved[entry.hocon.trim()] = nres.status;
      if (nres.ok) network = parseJson(nres.text).value;
    }
  } else {
    retrieved['network'] = '未请求（manifest 没给出 hocon）';
  }

  const lres = await grab(resolveArtifact(base, 'links.json'));
  retrieved['links.json'] = lres.status;
  const links = lres.ok ? parseJson(lres.text).value : undefined;

  const result = checkBundle({
    manifest,
    network,
    links,
    definitionPath: entry && typeof entry.hocon === 'string' ? entry.hocon : '',
    retrieved,
  });
  const report = {
    target: input,
    verdict: result.verdict,
    retrieved,
    findings: result.findings,
    next_step: result.nextStep,
  };
  return { report, base, networkName: entry && entry.name, entry };
}

/** 网络名匹配优先，匹配不到就退回第一个（并如实报告用的是哪一个） */
function pickNetwork(manifest, wanted) {
  const nets = manifest && Array.isArray(manifest.networks) ? manifest.networks : [];
  if (!nets.length) return null;
  if (wanted) {
    const hit = nets.find((n) => n && n.name === wanted);
    if (hit) return hit;
  }
  return nets[0];
}

// —————————————— 渲染（全部走 textContent，第三方 manifest 里的字符串不进 innerHTML）——————————————

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}

function renderReport(host, payload) {
  host.replaceChildren();
  if (payload.error) {
    host.append(el('p', 'err', payload.error));
    return;
  }
  const { report } = payload;

  const head = el('div', 'verdict v-' + report.verdict);
  head.append(el('strong', null, VERDICT_TEXT[report.verdict] || report.verdict));
  head.append(el('code', null, report.verdict));
  host.append(head);

  const counts = { pass: 0, fail: 0, unverifiable: 0 };
  for (const f of report.findings) counts[f.status] = (counts[f.status] || 0) + 1;
  host.append(el('p', 'meta',
    `${report.findings.length} 项检查 · 通过 ${counts.pass} · 失败 ${counts.fail} · 无法验证 ${counts.unverifiable}`));

  const next = el('p', 'next');
  next.append(el('span', 'label', '下一步  '));
  next.append(el('span', null, report.next_step));
  host.append(next);

  const list = el('ol', 'findings');
  for (const f of report.findings) {
    const li = el('li', 'row s-' + f.status);
    li.append(el('span', 'badge', f.status));
    li.append(el('span', 'req', f.requirement));
    li.append(el('code', 'ev', f.evidence));
    if (f.fix) li.append(el('span', 'fix', '修法：' + f.fix));
    list.append(li);
  }
  host.append(list);

  const got = Object.entries(report.retrieved);
  if (got.length) {
    const det = el('details');
    det.append(el('summary', null, `取件记录（${got.length} 次请求）`));
    const pre = el('pre', 'log', got.map(([k, v]) => `${String(v).padEnd(24)} ${k}`).join('\n'));
    det.append(pre);
    host.append(det);
  }

  const bar = el('div', 'actions');
  const dl = el('button', 'ghost', '下载报告 JSON');
  dl.addEventListener('click', () => download(report));
  const cp = el('button', 'ghost', '复制 JSON');
  cp.addEventListener('click', async () => {
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    cp.textContent = '已复制';
    setTimeout(() => { cp.textContent = '复制 JSON'; }, 1200);
  });
  bar.append(dl, cp);
  host.append(bar);
}

function download(report) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'conformance-report.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// —————————————— 接线 ——————————————

function wire() {
  const input = $('target');
  const form = $('probe');
  const host = $('out');
  const btn = form.querySelector('button[type=submit]');

  if (input && !input.value) input.value = location.origin + location.pathname;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) return;
    btn.disabled = true;
    host.replaceChildren(el('p', 'busy', '正在取件并校验…'));
    const started = performance.now();
    const payload = await inspect(url);
    const ms = Math.round(performance.now() - started);
    renderReport(host, payload);
    const t = el('p', 'meta', `${ms} ms · 本页在浏览器里算完，没有服务端参与`);
    host.append(t);
    btn.disabled = false;
    if (payload.report) history.replaceState(null, '', '#target=' + encodeURIComponent(url));
  });

  const auto = new URLSearchParams(location.search).get('autorun');
  const fromHash = /#target=(.+)$/.exec(location.hash);
  if (auto === '1') {
    // 供无头截图 / 演示用：进来就验自己
    input.value = location.origin + location.pathname;
    form.requestSubmit();
  } else if (fromHash) {
    input.value = decodeURIComponent(fromHash[1]);
    form.requestSubmit();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', wire);
} else {
  wire();
}
