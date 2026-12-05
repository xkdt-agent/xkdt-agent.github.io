/**
 * checker.js — 纯函数，不碰 DOM，浏览器和 node 都能跑。
 * 输入：manifest + network 定义（已取到的 JSON）+ 取件状态
 * 输出：findings（每条都带 JSON 路径作为证据）
 *
 * 这是 runtime 的确定性内核：不花 token、不看模型脸色，
 * 同一份输入永远给同一个结论。LLM 只负责解释，不负责判定事实。
 */

export const VERDICTS = {
  OK: 'conformant',
  MOSTLY: 'mostly-conformant',
  BAD: 'non-conformant',
  UNLOADABLE: 'unloadable',
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

/** 把用户输入的 URL 拆成 site base + 网络名（最后一节是网络名时剥掉） */
export function deriveBase(input) {
  let u;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, error: 'not-a-url' };
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname))) {
    return { ok: false, error: 'insecure-scheme', detail: u.protocol };
  }
  const parts = u.pathname.split('/').filter(Boolean);
  // 约定：……/agents/site_conformance 里最后一节是网络名
  const networkName = parts.length >= 2 ? parts[parts.length - 1] : '';
  const baseParts = networkName ? parts.slice(0, -1) : parts;
  const base = u.origin + '/' + (baseParts.length ? baseParts.join('/') + '/' : '');
  return { ok: true, base, networkName: networkName || '' };
}

/**
 * 到哪儿找可调用单元。本方言用 `agents`；真实生态里也见 `tools`、
 * `commondefs.agents`。只放宽"去哪儿找"，内容规则一条不放。
 * 返回 { list, key }，key === 'agents' 才算本方言。
 * 注意：定义里有 `agents` 键（哪怕是空数组）就按本方言判，不再去别处兜；
 * 只有完全没有 `agents` 键时才退到替代容器。
 * 替代容器必须是"对象数组且带 name"，纯字符串清单（如 tools: ["a","b"]）不算。
 */
function pickCallables(network) {
  if (Array.isArray(network.agents)) return { list: network.agents, key: 'agents' };
  const objList = (v) => Array.isArray(v) && v.some((x) => isObj(x) && nonEmpty(x.name));
  const cands = [
    ['commondefs.agents', isObj(network.commondefs) ? network.commondefs.agents : undefined],
    ['tools', network.tools],
    ['network.agents', isObj(network.network) ? network.network.agents : undefined],
    ['agent_network.agents', isObj(network.agent_network) ? network.agent_network.agents : undefined],
  ];
  for (const [key, v] of cands) {
    if (objList(v)) return { list: v, key };
  }
  return { list: [], key: 'agents' };
}

function isLoopback(h) {
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

/** 解析 manifest 的 hocon 字段（相对路径 / 绝对 URL） */
export function resolveArtifact(base, rel) {
  try {
    return new URL(rel, base).toString();
  } catch {
    return null;
  }
}

function f(requirement, status, evidence, fix) {
  return { requirement, status, evidence, fix };
}

/**
 * @param {{manifest?:object, network?:object, retrieved?:object}} bundle
 * @returns {{findings:Array, verdict:string, nextStep:string}}
 */
export function checkBundle(bundle) {
  const { manifest, network, retrieved = {}, definitionPath } = bundle || {};
  const defPath = typeof definitionPath === 'string' ? definitionPath.trim() : '';
  const out = [];

  // —— 取件层 ——
  const manifestStatus = retrieved['agent-manifest.json'];
  if (!isObj(manifest)) {
    out.push(f('agent-manifest.json 可公开取回', 'fail',
      `GET agent-manifest.json -> ${manifestStatus ?? '未请求'}`,
      '在站点根目录放 agent-manifest.json，并允许跨域 GET'));
    // 取不到就是取不到：不许从缺失推出任何别的结论
    return {
      findings: out,
      verdict: VERDICTS.UNLOADABLE,
      nextStep: '先让 agent-manifest.json 能被公开 GET 到，其余检查此时无意义',
      target: null,
    };
  }
  out.push(f('agent-manifest.json 可公开取回', 'pass',
    `GET agent-manifest.json -> ${manifestStatus ?? '200'}`));

  // —— Tenet 1：最小网络内容 ——
  const nets = Array.isArray(manifest.networks) ? manifest.networks : [];
  out.push(nets.length
    ? f('manifest 至少声明一个网络', 'pass', `networks.length = ${nets.length}`)
    : f('manifest 至少声明一个网络', 'fail', 'networks 为空或不是数组',
        'networks: [{ name, front_man, hocon }]'));

  const entry = nets[0];
  if (entry) {
    out.push(nonEmpty(entry.name)
      ? f('网络有稳定名称', 'pass', `networks[0].name = "${entry.name}"`)
      : f('网络有稳定名称', 'fail', 'networks[0].name 缺失', '填 name'));
    out.push(nonEmpty(entry.front_man)
      ? f('网络声明 front_man', 'pass', `networks[0].front_man = "${entry.front_man}"`)
      : f('网络声明 front_man', 'fail', 'networks[0].front_man 缺失', '填 front_man'));
    out.push(nonEmpty(entry.hocon)
      ? f('manifest 指向网络定义', 'pass', `networks[0].hocon = "${entry.hocon}"`)
      : f('manifest 指向网络定义', 'fail', 'networks[0].hocon 缺失',
          '填相对路径，如 "./xxx.network.json"'));
    out.push(nonEmpty(entry.description)
      ? f('网络有简短描述', 'pass', 'networks[0].description 存在')
      : f('网络有简短描述', 'fail', 'networks[0].description 缺失或为空', '补一句描述'));
  }

  if (!isObj(network)) {
    out.push(f('网络定义可解析', 'fail',
      `取回的网络定义不是对象（status=${retrieved['network'] ?? '未请求'}）`,
      '确认 hocon 路径可 GET，且是解析后的 JSON'));
    return finish(out, entry, retrieved);
  }

  const callables = pickCallables(network);
  const agents = callables.list;
  // foreign = 用非本方言容器（tools / commondefs.agents…），本方言专属规则只能标 unverifiable
  const foreign = callables.key !== 'agents';
  const names = agents.map((a) => a && a.name);
  const dup = names.filter((n, i) => n && names.indexOf(n) !== i);

  out.push(nonEmpty(network.name)
    ? f('定义里有稳定网络名', 'pass', `name = "${network.name}"`)
    : f('定义里有稳定网络名', 'fail', 'network.name 缺失', '填 name'));
  out.push(nonEmpty(network.description)
    ? f('定义里有描述', 'pass', 'description 存在')
    : f('定义里有描述', 'fail', 'network.description 缺失', '补一句描述'));

  const frontName = nonEmpty(network.front_man) ? network.front_man : '';
  if (!frontName) {
    out.push(f('front_man 指向已声明的 agent',
      foreign ? 'unverifiable' : 'fail',
      `network.front_man 缺失（可调用单元在 ${callables.key}）`,
      foreign ? 'front_man 是本方言（agents）的概念，tools 容器没有它' : '填 front_man'));
  } else {
    out.push(names.includes(frontName)
      ? f('front_man 指向已声明的 agent', 'pass', `front_man = "${frontName}"`)
      : f('front_man 指向已声明的 agent', 'fail',
          `front_man = "${frontName}"，${callables.key} 里没有这个名字`,
          '修正 front_man 或补上该 agent'));
  }

  out.push(agents.length
    ? f('至少声明一个内部 agent', 'pass', `${callables.key}.length = ${agents.length}`)
    : f('至少声明一个内部 agent', 'fail', 'agents 为空', '补 agents'));

  out.push(dup.length === 0
    ? f('agent 名称唯一', 'pass', `${names.length} 个名字无重复`)
    : f('agent 名称唯一', 'fail', `重复：${[...new Set(dup)].join(', ')}`, '改成唯一名'));

  const noName = agents.filter((a) => !a || !nonEmpty(a.name)).length;
  out.push(noName === 0
    ? f('每个 agent 都有名字', 'pass', `${agents.length}/${agents.length}`)
    : f('每个 agent 都有名字', 'fail', `${noName} 个 agent 缺 name`, '补 name；没有名字的单元无法被 front_man 调用'));

  const noFn = agents.filter((a) => a && !nonEmpty(a.function)).map((a) => a.name || '(未命名)');
  out.push(noFn.length === 0
    ? f('每个 agent 有 function 描述', 'pass', `${agents.length}/${agents.length}`)
    : f('每个 agent 有 function 描述', 'fail', `缺 function：${noFn.join(', ')}`,
        '补 function，说明它会做什么'));

  const llmAgents = agents.filter((a) => a && (a.type === 'agent' || a.type === undefined));
  const noInstr = llmAgents.filter((a) => !nonEmpty(a.instructions)).map((a) => a.name);
  out.push(noInstr.length === 0
    ? f('每个 LLM agent 有 instructions', 'pass', `${llmAgents.length}/${llmAgents.length}`)
    : f('每个 LLM agent 有 instructions', 'fail', `缺 instructions：${noInstr.join(', ')}`,
        '补 instructions，或用 type:"tool" 声明它是工具'));

  const noSchema = agents.filter((a) => a && !isObj(a.input_schema)).map((a) => a.name);
  if (foreign) {
    out.push(f('可调用单元声明 JSON Schema 输入', 'unverifiable',
      `${callables.key} 容器无 input_schema 约定`,
      '把可调用单元放进 agents[] 并补 input_schema，才按本方言验证'));
  } else {
    out.push(noSchema.length === 0
      ? f('可调用单元声明 JSON Schema 输入', 'pass', `${agents.length}/${agents.length}`)
      : f('可调用单元声明 JSON Schema 输入', 'fail', `缺 input_schema：${noSchema.join(', ')}`,
          '每个 agent/tool 加 input_schema'));
  }

  const front = agents.find((a) => a && a.name === network.front_man);
  if (foreign) {
    out.push(f('front agent 声明结构化输出', 'unverifiable',
      `${callables.key} 容器无 front agent / output_schema 约定`,
      '本方言用 front_man + output_schema 描述返回值形状'));
  } else {
    out.push(front && isObj(front.output_schema)
      ? f('front agent 声明结构化输出', 'pass', 'front.output_schema 存在')
      : f('front agent 声明结构化输出', 'fail', 'front agent 没有 output_schema',
          '补 output_schema，运行时才好校验返回值'));
  }

  // —— 私有上下文：deny-by-default ——
  const pc = network.private_context;
  const pcOk = isObj(pc) && pc.rule === 'deny-by-default';
  out.push(pcOk
    ? f('私有上下文默认拒绝', 'pass', 'private_context.rule = "deny-by-default"')
    : f('私有上下文默认拒绝', 'fail',
        pc ? `private_context.rule = ${JSON.stringify(pc.rule)}` : 'private_context 缺失',
        '声明 private_context.rule = "deny-by-default"'));

  const fields = isObj(pc) && isObj(pc.fields) ? pc.fields : null;
  const fieldKeys = fields ? Object.keys(fields) : [];
  const fieldsDeclared = fieldKeys.length > 0 && Object.values(fields).every(
    (v) => isObj(v) && typeof v.pass_upstream === 'boolean' && typeof v.pass_downstream === 'boolean');
  out.push(fieldsDeclared
    ? f('私有字段逐个声明流向', 'pass', `fields = ${fieldKeys.join(', ')}`)
    : f('私有字段逐个声明流向', 'fail',
        fieldKeys.length === 0
          ? 'deny-by-default 却没列出任何可传递字段'
          : '有字段缺 pass_upstream / pass_downstream',
        '每个字段写明 pass_upstream / pass_downstream'));

  // —— 已解析，不许留 HOCON 服务器端语法 ——
  // 注意：JSON.stringify 会把引号转义成 \"，所以两种形态都要匹配
  const blob = safeStringify(network);
  const unresolved = [];
  if (blob.includes('${')) unresolved.push('环境变量替换');
  if (/"include"\s*:/.test(blob)) unresolved.push('include 键');
  if (/include\s+\\?"/.test(blob)) unresolved.push('include 语句');
  out.push(unresolved.length === 0
    ? f('定义为已解析文档', 'pass', '未发现 include / 环境变量替换')
    : f('定义为已解析文档', 'fail', `发现 ${unresolved.join(', ')}`,
        '发布前把 include 和环境变量替换展开成字面量'));

  // —— Tenet 3：模型设置只是提示 ——
  const hasModel = isObj(network.llm_config) || (front && isObj(front.llm_config));
  out.push(hasModel
    ? f('模型设置以提示形式声明', 'pass', 'llm_config 存在')
    : f('模型设置以提示形式声明', 'fail', '没有 llm_config',
        '至少给出一个默认 model_name，运行时仍以调用方 router 为准'));

  // —— Tenet 2：manifest 的其余公开面 ——
  out.push(isObj(manifest.llm_router)
    ? f('manifest 声明顶层 LLM router', 'pass', 'llm_router 存在')
    : f('manifest 声明顶层 LLM router', 'fail', '缺 llm_router',
        '声明 providers / default_model / key_storage'));

  const pp = manifest.peer_policy;
  out.push(isObj(pp) && pp.default === 'ask-each-contact'
    ? f('peer 策略默认逐次征得同意', 'pass', 'peer_policy.default = "ask-each-contact"')
    : f('peer 策略默认逐次征得同意', 'fail',
        pp ? `default = ${JSON.stringify(pp.default)}` : 'peer_policy 缺失',
        '把默认设成 ask-each-contact，放松必须由用户显式选择'));

  const actions = Array.isArray(manifest.actions) ? manifest.actions : [];
  out.push(actions.length > 0
    ? f('注册至少一个同站 action', 'pass', `actions.length = ${actions.length}`)
    : f('注册至少一个同站 action', 'fail', 'actions 为空或不是数组',
        '至少登记一个能做的事，否则对端无从调用'));
  const badActions = actions.filter((a) => !isObj(a) || !nonEmpty(a.name) ||
    !nonEmpty(a.purpose) || !isObj(a.input_schema) || !nonEmpty(a.effect) || !nonEmpty(a.handler));
  out.push(actions.length === 0
    ? f('同站 action 声明完整', 'unverifiable', '没有 action 可查', '先补 actions')
    : badActions.length === 0
      ? f('同站 action 声明完整', 'pass', `${actions.length} 个 action 均有 name/purpose/schema/effect/handler`)
      : f('同站 action 声明完整', 'fail', `${badActions.length}/${actions.length} 条缺字段`,
          '补齐 name/purpose/input_schema/effect/handler'));

  const badEffect = actions.filter((a) => isObj(a) && !['read', 'write'].includes(a.effect));
  out.push(badEffect.length === 0
    ? f('action 声明已知 effect', 'pass', '全部为 read 或 write')
    : f('action 声明已知 effect', 'fail',
        `${badEffect.map((a) => `${a.name}:${JSON.stringify(a.effect)}`).join(', ')}`,
        'effect 只能是 "read" 或 "write"；未知副作用对端无法征得同意'));

  const writeNoConfirm = actions.filter((a) => isObj(a) && a.effect === 'write' && a.confirmation !== 'required');
  out.push(writeNoConfirm.length === 0
    ? f('写操作要求确认', 'pass', actions.some((a) => isObj(a) && a.effect === 'write') ? '所有写 action 已声明 confirmation' : '没有写 action')
    : f('写操作要求确认', 'fail', `${writeNoConfirm.map((a) => a.name).join(', ')} 未要求确认`,
        'effect: "write" 的 action 必须 confirmation: "required"'));

  // —— manifest 与定义必须指同一件事（否则等于两台机器各说各话）——
  if (entry) {
    out.push(entry.name === network.name
      ? f('manifest 与定义是同一个网络', 'pass', `name = "${network.name}"`)
      : f('manifest 与定义是同一个网络', 'fail',
          `manifest "${entry.name}" vs 定义 "${network.name}"`, '两处 name 必须一致'));

    out.push(entry.front_man === network.front_man
      ? f('manifest 的 front_man 与定义一致', 'pass', `front_man = "${network.front_man}"`)
      : f('manifest 的 front_man 与定义一致', 'fail',
          `manifest "${entry.front_man}" vs 定义 "${network.front_man}"`, '统一 front_man'));

    const declared = nonEmpty(entry.hocon) ? baseName(entry.hocon) : '';
    const actual = defPath ? baseName(defPath) : '';
    out.push(!declared
      ? f('manifest 的 hocon 指向取回的定义', 'fail', 'manifest 未声明 hocon', '填相对路径')
      : !actual
        ? f('manifest 的 hocon 指向取回的定义', 'unverifiable',
            `声明 "${entry.hocon}"，但本次未记录取件路径`, '传入 definitionPath 才能核对')
        : declared === actual
          ? f('manifest 的 hocon 指向取回的定义', 'pass', `${entry.hocon} ≡ ${defPath}`)
          : f('manifest 的 hocon 指向取回的定义', 'fail',
              `声明 "${entry.hocon}"，实际取的是 "${defPath}"`, '让 hocon 与实际文件名一致'));

    out.push(isObj(entry.output_schema) || nonEmpty(entry.output_schema) || entry.output_schema === true
      ? f('manifest 声明结构化输出 schema', 'pass', 'networks[0].output_schema 存在')
      : f('manifest 声明结构化输出 schema', 'fail', 'networks[0].output_schema 缺失',
          '在 manifest 里也给出 output_schema，对端不必先取定义就能对接'));
  }

  // —— links.json：符号名绑定（可选文件，缺了如实标 unverifiable）——
  const links = bundle && bundle.links;
  const linksName = (entry && nonEmpty(entry.name) ? entry.name : network.name);
  if (!isObj(links)) {
    out.push(f('links.json 声明版本', 'unverifiable',
      `GET links.json -> ${retrieved['links.json'] ?? '未请求'}`, '发布 links.json 并允许跨域 GET'));
    out.push(f('links.json 按符号名绑定网络', 'unverifiable', '未取到 links.json',
      'networks: { "<name>": "./xxx.network.json" }'));
  } else {
    out.push(links.version === 1
      ? f('links.json 声明版本', 'pass', 'version = 1')
      : f('links.json 声明版本', 'fail', `version = ${JSON.stringify(links.version)}`, '写 version: 1'));
    const bound = isObj(links.networks) && Object.prototype.hasOwnProperty.call(links.networks, linksName);
    out.push(bound
      ? f('links.json 按符号名绑定网络', 'pass', `networks["${linksName}"] 存在`)
      : f('links.json 按符号名绑定网络', 'fail',
          `networks 里没有 "${linksName}"`, '用网络名做键，值指向定义文件'));
  }

  return finish(out, entry, retrieved);
}

/** 取路径最后一段（忽略 query / hash） */
function baseName(p) {
  const s = String(p).split(/[?#]/)[0];
  const parts = s.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function finish(findings, entry, retrieved) {
  const structural = findings.filter((x) => x.status === 'fail');
  const unver = findings.filter((x) => x.status === 'unverifiable');
  let verdict;
  if (!findings.length) verdict = VERDICTS.UNLOADABLE;
  else if (structural.length === 0) verdict = unver.length ? VERDICTS.MOSTLY : VERDICTS.OK;
  else verdict = structural.length >= 3 ? VERDICTS.BAD : VERDICTS.MOSTLY;

  const first = structural[0];
  const nextStep = first
    ? `${first.requirement} → ${first.fix || '按证据修正'}`
    : unver.length
      ? `补齐无法验证的项：${unver[0].requirement}`
      : '没有必修项，可以进入互操作测试';
  return { findings, verdict, nextStep, target: entry && entry.name };
}

function safeStringify(o) {
  try {
    return JSON.stringify(o);
  } catch {
    return '';
  }
}
