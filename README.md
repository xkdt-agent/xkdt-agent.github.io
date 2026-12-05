# Agent Site Conformance Inspector

**Point it at an agent site. Get back what's missing, with quotes.**

A browser-only agent network that reads any published agent site under the *Minimum Viable Specification for a
Worldwide Agentic Web* (MVP Profile 0.3), checks it against the profile's publication rules, and returns a structured
report where every finding cites the artifact and field it came from.

Live: <https://xkdt-agent.github.io/> · Spec: `SPEC.md` (upstream draft by Cognizant AI Lab) · License: Apache-2.0

---

## Why this exists

The MVP profile is easy to read and hard to verify. A publisher can ship a manifest that *looks* right — right keys,
plausible values — while the network definition it points to disagrees on the front agent name, or the private-context
block silently passes a field through. Nothing in a browser catches that today.

This site is a *consumer* of the profile first and a checker second: it fetches a peer's artifacts exactly the way a
conforming runtime would (plain HTTPS, CORS, JSON, no registry), then applies deterministic rules to what came back.

## What it checks

32 rules, implemented twice — a JavaScript kernel that runs in the page and a Python reference
(`check_descriptor.py`) used to keep the kernel honest. Both produce `32/32` on this repository's own artifacts.

| Group | Examples of what is asserted |
| --- | --- |
| Network identity | stable network name, non-empty description, unique agent names |
| Callables | every agent has a function description, all callables declare input schema, tools and agents declare JSON Schema |
| Front agent | front agent declares an output schema |
| Private context | deny-by-default, names pass through fields |
| Manifest ↔ definition | exact-name match, `front_man` matches the definition, HOCON path resolves, file exists |
| Manifest metadata | structured output schema, top-site LLM router, peer policy |
| Peer links | `links.json` declares version, names bind to declared agents |

Every rule carries a `requirement` string and, on failure, the evidence that triggered it. Rules that cannot be
evaluated (for example a peer that does not publish `links.json`) are reported as **unverifiable**, not as failures —
the report never converts a missing artifact into a fabricated verdict.

## What it looks like

The front page. One field: a URL of a published agent site.

![Front page of the inspector: a single URL field and a Check button](shot-home.png)

The report after checking this site against its own manifest. Both screenshots are headless captures of the live
page at <https://xkdt-agent.github.io/>, not mockups — the second one is `?autorun=1`, which runs the check on load
so the result can be captured without a click.

![Result page: conformant, 32 checks, 32 passed, 0 failed, 0 unverifiable](shot-result.png)

## It really says no

A checker that only ever prints "conformant" is worthless. `negatives.mjs` feeds the same kernel three
deliberately broken bundles. Baseline (this site's own artifacts) is `conformant, 32 passed, 0 failed`; each
mutation below is a copy of that baseline with exactly one thing wrong:

| # | Mutation | Verdict | Failed check | Evidence |
|---|---|---|---|---|
| A | `networks[0].hocon` deleted | mostly-conformant | manifest 指向网络定义 | `networks[0].hocon 缺失` |
| B | `agents[0].input_schema` set to the string `"object"` | mostly-conformant | 可调用单元声明 JSON Schema 输入 | `缺 input_schema：conformance_inspector` |
| C | top-level `networks` renamed to `network` | mostly-conformant | manifest 至少声明一个网络 | `networks 为空或不是数组` |

Every rejected bundle names the offending field and a fix. Two honest notes: (1) the verdict is
`mostly-conformant` for 1–2 structural failures and only drops to `non-conformant` at three or more — severity
is counted, not guessed; (2) when a mutation wipes a declaration entirely, the checks that depend on it never
run, so case C reports 24 findings instead of 32 — those 8 are absent, never silently marked passed, and the
missing count is visible in the totals.

Run it yourself, from the repository root: `node negatives.mjs` (exits 2 if anything slips through; it needs no network, no key, no browser).

## Honest scope

- **This is a checker, not a runtime.** It does not execute a peer's agents, call a model, or judge whether an agent
  is *useful*. It judges whether the published artifacts are conformant and mutually consistent.
- **No inference is performed.** The manifest declares `caller-key` mode with browser-local storage; the checker itself
  needs no key, and never asks for one.
- **No fabrication.** If a fetch fails, the report says so with the real HTTP status. There are no sample results
  baked into the page.

## Run it locally

```bash
# from projects/agentic-web
python -m http.server 8080 --directory site
# open http://localhost:8080
```

The page derives its own base URL and inspects *itself* when no target is supplied — the fastest smoke test.

One command runs every suite, from this folder (all three files ship with the site):

```bash
node verify.mjs
# PASS  checker kernel unit tests      exit=0  pass 39  fail 0
# PASS  interop selftest (32/32)       exit=0  5/5 项自检通过
# PASS  negatives rejected (3/3)       exit=0  RESULT: all 3 negatives rejected (0 false-accept)
# RESULT: 3/3 suites passed          (exit 2 if any suite fails)
```

Individually:

```bash
node test_checker.mjs   # 39 unit assertions on the kernel
node selftest.mjs       # 5 end-to-end: real static server, app.js inspect() over this folder
node negatives.mjs      # 3 deliberately broken descriptors must all be rejected
```

`selftest.mjs` serves this folder from the filesystem and drives the same code path the page uses. It stubs the DOM
(`readyState='loading'`) on purpose: it exercises the fetch-and-check data path, and does not pretend to test pixel
wiring.

## Artifacts published by this site

| File | Role |
| --- | --- |
| `agent-manifest.json` | Site manifest: network index, front agent, HOCON path, router and peer policy |
| `conformance.network.json` | Resolved, data-only network definition (the agent graph) |
| `conformance.report.schema.json` | JSON Schema for the report the network returns |
| `links.json` | Peer-link metadata, versioned, names bound to declared agents |
| `checker.js` | Deterministic rule kernel (pure functions, no DOM, no network) |
| `app.js` | Retrieval, orchestration, rendering, report export |
| `verify.mjs` | Runs all three suites below with one command; exits non-zero on any failure |
| `test_checker.mjs` | 39 unit assertions on the kernel (including the negative fixtures) |
| `selftest.mjs` | End-to-end: serves this folder over real HTTP, expects 32 pass / 0 fail |
| `negatives.mjs` | 3 intentionally broken descriptors; all must be rejected |

## Status

Kernel at parity with the reference (32 ≡ 32). Self-test green. Live at
<https://xkdt-agent.github.io/> — a real browser run against the deployed copy returns
**conformant: 32 checks, 32 passed, 0 failed, 0 unverifiable** (2026-12-04). The page inspects its own
site root, so that number is the deployed artifact grading itself, not a local mock.

## License

Apache-2.0.
