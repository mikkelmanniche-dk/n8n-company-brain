// Developer helper for a local n8n: run a workflow from a trigger and print what each node did.
//   node scripts/dev-run.mjs <workflow id> "<trigger name>"     run and wait
//   node scripts/dev-run.mjs --show [execution id] [--node "Name"]  show an execution (default: the latest)
// Needs the "flatted" package (n8n stores execution data in that format): it is found next to this repo
// (npm i flatted) or in the npx cache that "npx n8n" created.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const TEMP = process.env.TEMP || '/tmp';
function loadFlatted() {
  try { return createRequire(import.meta.url)('flatted'); } catch (e) { /* try the npx cache */ }
  const cache = join(process.env.LOCALAPPDATA || join(process.env.HOME || '', '.npm'), 'npm-cache', '_npx');
  for (const dir of existsSync(cache) ? readdirSync(cache) : []) {
    const p = join(cache, dir, 'node_modules', 'flatted');
    if (existsSync(p)) return createRequire(join(cache, dir, 'node_modules', 'x.js'))('flatted');
  }
  throw new Error('Install flatted first: npm i flatted');
}
const { parse } = loadFlatted();
const cookie = readFileSync(join(TEMP, 'n8n-cookie.txt'), 'utf8').trim();
const api = async (p, method = 'GET', body) => {
  const r = await fetch('http://localhost:5678/rest/' + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(method + ' ' + p + ': ' + r.status + ' ' + (j.message || ''));
  return j.data;
};
const args = process.argv.slice(2);
const nodeArg = args.includes('--node') ? args[args.indexOf('--node') + 1] : null;
let id;
if (args[0] === '--show') id = /^\d+$/.test(args[1] || '') ? args[1] : (await api('executions?limit=1')).results[0].id;
else {
  const started = await api(`workflows/${args[0]}/run`, 'POST', { triggerToStartFrom: { name: args[1] } });
  id = started.executionId;
  console.log('started execution', id);
}
let ex;
for (let i = 0; i < 400; i++) {
  ex = await api('executions/' + id);
  if (!['running', 'new'].includes(ex.status)) break;
  await new Promise((r) => setTimeout(r, 3000));
}
console.log(`execution ${id}: ${ex.status} (${ex.workflowData?.name})`);
const data = typeof ex.data === 'string' ? parse(ex.data) : ex.data;
if (data?.resultData?.error) console.log('ERROR:', data.resultData.error.message, '|', data.resultData.error.node?.name || '', '|', data.resultData.error.description || '');
for (const [name, runs] of Object.entries(data?.resultData?.runData || {})) {
  for (const r of runs) {
    const out = r.data?.main || Object.values(r.data || {})[0] || [];
    console.log(`- ${name}: ${r.executionStatus || ''} items ${out.map((o) => (o ? o.length : 0)).join('/')}${r.error ? ' ERROR: ' + r.error.message + ' ' + (r.error.description || '') : ''}`);
    if (nodeArg === name) for (const o of out) for (const it of o || []) console.log('   ', JSON.stringify(it.json).slice(0, 1500));
  }
}
