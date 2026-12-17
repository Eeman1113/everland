// =====================================================================================================
// brain-smoke.mjs — exercises a RUNNING dev/preview server's /api/brain/* routes (starts nothing itself).
//   node scripts/brain-smoke.mjs [baseUrl]        default http://127.0.0.1:5173 (or $BRAIN_URL)
// Spends real Groq quota: exactly 2 chat calls (one small, one big). State is restored afterwards.
// =====================================================================================================
const BASE = (process.argv[2] || process.env.BRAIN_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '') + '/api/brain/';
let failed = 0;

async function call(route, method = 'GET', body) {
  const t0 = Date.now();
  const res = await fetch(BASE + route, {
    method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data, ms: Date.now() - t0 };
}
function check(name, cond, info) {
  if (!cond) failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? '  ' + info : ''}`);
}
const tierLine = (b, t) => `${t} ${b?.[t]?.remaining}/${b?.[t]?.limit}`;

const h = await call('health');
check('health', h.status === 200 && h.data?.ok === true, JSON.stringify(h.data));

const b0 = await call('budget');
check('budget', b0.status === 200 && b0.data?.small && b0.data?.big, `${tierLine(b0.data, 'small')} · ${tierLine(b0.data, 'big')} · ${b0.data?.keys?.length} pairs`);

const sys = { role: 'system', content: 'You are a café worker in a small town. Reply only with JSON: {"say": "<one short everyday line>"}.' };
for (const tier of ['small', 'big']) {
  const r = await call('chat', 'POST', { tier, json: true, maxTokens: 200, messages: [sys, { role: 'user', content: 'A regular walks in on a rainy morning. Greet them.' }] });
  const d = r.data || {};
  check(`chat ${tier}`, r.status === 200 && d.ok && typeof d.json?.say === 'string',
    `${r.status} ${d.model} ${d.key} ${d.usage?.total_tokens ?? '-'}tok ${r.ms}ms → ${JSON.stringify(d.json ?? d.error)}`);
}

const b1 = await call('budget');
const used = b1.data?.keys?.filter((k) => k.seen).map((k) => `${k.key}/${k.model.replace(/^.*\//, '')} ${k.remainingRequests}req ${k.remainingTokens}tok`);
check('budget after', b1.status === 200, used?.join(' | '));

const before = await call('state');
const probe = { smoke: true, at: new Date().toISOString(), nested: { n: [1, 2, 3], s: 'ä 日本' } };
const put = await call('state', 'PUT', probe);
const got = await call('state');
check('state PUT/GET', put.data?.ok && JSON.stringify(got.data) === JSON.stringify(probe), `prev existed: ${before.data !== null}`);
// put things back: don't clobber a real resident's saved mind, and don't leave the probe as a "save"
const back = before.data !== null ? await call('state', 'PUT', before.data) : await call('state', 'DELETE');
const after = await call('state');
check('state restored', back.data?.ok === true && JSON.stringify(after.data) === JSON.stringify(before.data));
const bad = await call('state', 'PUT', [1, 2]);
check('state rejects non-object', bad.status === 400);

const lg = await call('log', 'POST', { line: 'brain-smoke: hello from the smoke test' });
check('log', lg.status === 200 && lg.data?.ok);

const nf = await call('nope');
check('unknown route 404', nf.status === 404);

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
