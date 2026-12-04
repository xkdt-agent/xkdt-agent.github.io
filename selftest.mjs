/**
 * selftest.mjs — MVP 互操作自检（无依赖，纯 Node）。
 *
 * 做的事：起一个真实静态服务器，serve site/ 本身，然后调用**线上会跑的** app.js
 * 的 inspect()，让它以自己的 URL 为输入走完 取件 → 校验 → 出报告。
 *
 * 判据（三条，缺一不可）：
 *  1. 每个被请求的 artifact 都拿到 200（证明链接、相对路径、Content-Type 都对）
 *  2. verdict === 'ok'
 *  3. 通过项数 === check_descriptor.py 的基线（32），失败 0
 *
 * 不做的事：不碰浏览器渲染。渲染由人工/浏览器拍复核，不在这里伪造。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = HERE;

// —— 最小 DOM 垫片：只为让 app.js 的顶层 readyState 探测不炸；inspect() 本身不碰 DOM ——
const stubEl = () => ({
  className: '', textContent: '', value: '',
  append() {}, appendChild() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {},
});
globalThis.document = {
  // 故意留 'loading'：让 app.js 把 wire() 挂到 DOMContentLoaded 上（垫片里永不触发），
  // 这样只测 inspect() 这条数据链路，不假装测了 UI 绑定。
  readyState: 'loading',
  addEventListener() {},
  getElementById: () => null,
  createElement: () => stubEl(),
};
globalThis.window = globalThis;

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.md': 'text/markdown' };

const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(SITE, rel === '/' ? 'index.html' : rel);
  if (!file.startsWith(SITE)) { res.writeHead(403).end('forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const { inspect } = await import('./app.js');
const out = await inspect(base);
server.close();

const checks = [];
const say = (name, ok, detail) => checks.push({ name, ok, detail });

if (out.error) {
  say('inspect 返回报告', false, out.error);
} else {
  const { report } = out;
  const bad = Object.entries(report.retrieved).filter(([, s]) => s !== 200);
  say('全部 artifact 返回 200', bad.length === 0, bad.length ? JSON.stringify(bad) : Object.keys(report.retrieved).join(', '));
  say('verdict 为 conformant', report.verdict === 'conformant', report.verdict);

  const pass = report.findings.filter((f) => f.status === 'pass').length;
  const fail = report.findings.filter((f) => f.status === 'fail').length;
  const unver = report.findings.filter((f) => f.status === 'unverifiable').length;
  // 2026-12-04 12:00：内核已补齐至 32 条，与 python 参照同口径（defPath/links 也纳入核对）。
  // 断言「数量==32 且无 fail」：数量掉下来说明规则被删，必须显式改这里并写原因。
  say('JS 内核 32 条规则全部通过', pass === 32 && fail === 0, `pass=${pass} fail=${fail} unverifiable=${unver}`);
  say('失败 0 项', fail === 0, `fail=${fail}`);

  const reportPath = path.join(os.tmpdir(), 'selftest-report.json');
  fs.writeFileSync(reportPath, JSON.stringify({ generated_at: new Date().toISOString(), checked_url: base, summary: { pass, fail, unverifiable: unver, verdict: report.verdict }, report }, null, 2));
  say('产出 selftest-report.json', fs.existsSync(reportPath), reportPath);
}

const okCount = checks.filter((c) => c.ok).length;
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? '  — ' + c.detail : ''}`);
console.log(`\n${okCount}/${checks.length} 项自检通过`);
process.exit(okCount === checks.length ? 0 : 1);
