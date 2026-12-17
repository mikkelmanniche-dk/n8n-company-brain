// Builds the five company-brain workflows as n8n JSON (workflows/*.json).
//   node scripts/build-workflows.mjs            write the JSON files
//   node scripts/build-workflows.mjs --setup --upload
//       also create the data tables and test questions in a local n8n, and create or update the workflows there.
//       Log in with N8N_EMAIL and N8N_PASSWORD. The script uses the first Ollama and Bearer Auth credentials it finds.
// Node types and versions were checked against n8n 2.50.15 (/types/nodes.json).
// Local ids (credentials, data tables, workflows) are kept in the temp folder; the files in workflows/ get placeholders.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_FS = ROOT.replace(/\\/g, '/');
const KB = ROOT_FS + '/kb';
const TEMP = process.env.TEMP || '/tmp';
const N8N = 'http://localhost:5678/rest';
const readJson = (file, fallback) => (existsSync(join(TEMP, file)) ? JSON.parse(readFileSync(join(TEMP, file), 'utf8')) : fallback);
const LIVE = process.argv.includes('--setup') || process.argv.includes('--upload');
async function login() {
  if (process.env.N8N_EMAIL && process.env.N8N_PASSWORD) {
    const r = await fetch(N8N + '/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emailOrLdapLoginId: process.env.N8N_EMAIL, password: process.env.N8N_PASSWORD }) });
    if (!r.ok) throw new Error('n8n login failed: ' + r.status);
    return r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  }
  if (existsSync(join(TEMP, 'n8n-cookie.txt'))) return readFileSync(join(TEMP, 'n8n-cookie.txt'), 'utf8').trim();
  throw new Error('Set N8N_EMAIL and N8N_PASSWORD to log in to your local n8n.');
}
const COOKIE = LIVE ? await login() : '';
const api = async (path, method = 'GET', body) => {
  const r = await fetch(N8N + path, { method, headers: { 'content-type': 'application/json', cookie: COOKIE }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${j.message || ''}`);
  return j.data;
};
let creds = readJson('n8n-creds.json', null);
if (!creds && LIVE) {
  const list = await api('/credentials');
  const pick = (type) => { const c = list.find((x) => x.type === type); if (!c) throw new Error('Create a ' + type + ' credential in n8n first.'); return { id: c.id, name: c.name }; };
  creds = { ollama: pick('ollamaApi'), bearer: pick('httpBearerAuth') };
}
creds ||= { ollama: { id: 'OLLAMA_ID', name: 'Ollama (local)' }, bearer: { id: 'BEARER_ID', name: 'MCP bearer token' } };
const tables = readJson('n8n-tables.json', {});
const wfIds = readJson('n8n-wf-ids.json', {});

const OLLAMA = { ollamaApi: creds.ollama };
const INDEX = { __rl: true, mode: 'id', value: 'company_brain_agents' };
const TABLE = (name) => ({ __rl: true, mode: 'name', value: name });
const TABLE_ID = (name) => ({ __rl: true, mode: 'id', value: tables[name] || 'REPLACE_WITH_DATA_TABLE_ID' });
const NAMES = {
  ingest: 'Company brain 1: ingest and govern',
  serve: 'Company brain 2: serve and evaluate',
  capture: 'Company brain 3: capture answers from Slack',
  fresh: 'Company brain 4: keep it fresh',
  health: 'Company brain 5: weekly knowledge health',
};

const SETTINGS = { executionOrder: 'v1', timezone: 'Europe/Berlin', saveManualExecutions: true };

// ---------- small builders ----------
const node = (name, type, typeVersion, position, parameters = {}, extra = {}) =>
  ({ id: randomUUID(), name, type, typeVersion, position, parameters, ...extra });
const sticky = (name, position, width, height, content, color = 7) =>
  node(name, 'n8n-nodes-base.stickyNote', 1, position, { content, width, height, color });
const code = (name, position, jsCode, perItem = false, extra = {}) =>
  node(name, 'n8n-nodes-base.code', 2, position, { mode: perItem ? 'runOnceForEachItem' : 'runOnceForAllItems', language: 'javaScript', jsCode }, extra);
const to = (...names) => names.map((n) => ({ node: n, type: 'main', index: 0 }));
const main = (...outputs) => ({ main: outputs.map((o) => (o ? to(...[].concat(o)) : [])) });
const ai = (type, target) => ({ [type]: [[{ node: target, type, index: 0 }]] });
const ollamaChat = (name, position, temperature, json = false) =>
  node(name, '@n8n/n8n-nodes-langchain.lmChatOllama', 1, position,
    { model: 'qwen2.5:7b', options: { temperature, ...(json ? { format: 'json' } : {}) } }, { credentials: OLLAMA });
const embeddings = (name, position) =>
  node(name, '@n8n/n8n-nodes-langchain.embeddingsOllama', 1, position, { model: 'nomic-embed-text:latest' }, { credentials: OLLAMA });
const columns = (value, types = {}) => ({
  mappingMode: 'defineBelow', value, matchingColumns: [],
  schema: Object.keys(value).map((id) => ({ id, displayName: id, required: false, defaultMatch: false, display: true,
    type: types[id] || 'string', canBeUsedToMatch: true, readOnly: false, removed: false })),
  attemptToConvertTypes: false, convertFieldsToString: false,
});
const where = (keyName, keyValue, condition = 'eq') => ({ conditions: [{ keyName, condition, keyValue }] });
const readFiles = (prefix, x, y, glob, extra = {}) => [
  node(`Read ${prefix}`, 'n8n-nodes-base.readWriteFile', 1.1, [x, y], { operation: 'read', fileSelector: glob, options: {} }, extra),
  code('Keep file path', [x + 220, y], KEEP_PATH),
  node('Extract text', 'n8n-nodes-base.extractFromFile', 1.2, [x + 440, y],
    { operation: 'text', binaryPropertyName: 'data', destinationKey: 'raw', options: { keepSource: 'json' } }),
];
const textFile = (name, position, sourceProperty, fileName) => node(name, 'n8n-nodes-base.convertToFile', 1.1, position,
  { operation: 'toText', sourceProperty, binaryPropertyName: 'data', options: { fileName } });
const writeFile = (name, position, fileName, append = false) => node(name, 'n8n-nodes-base.readWriteFile', 1.1, position,
  { operation: 'write', fileName, dataPropertyName: 'data', options: append ? { append: true } : {} });

// ---------- shared code ----------
const KEEP_PATH = `// Keep each file's path, so answers and edits can point back to the right page.
return $input.all().map((item) => {
  const b = item.binary.data;
  const dir = (b.directory || '').replace(/\\\\/g, '/');
  return { json: { path: dir ? dir + '/' + b.fileName : b.fileName }, binary: item.binary };
});`;

// Reads the page header (frontmatter) and applies the review rules from CONTRIBUTING.md.
const PAGE = `function parse(raw) {
  const m = raw.match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---\\r?\\n?([\\s\\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta = {};
  for (const line of m[1].split(/\\r?\\n/)) {
    const mm = line.match(/^([A-Za-z_]+):\\s*(.*)$/);
    if (!mm) continue;
    let v = mm[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    else v = v.replace(/^"(.*)"$/, '$1');
    meta[mm[1]] = v;
  }
  return { meta, body: m[2].trim() };
}
const REQUIRED = ['title', 'team', 'owner_role', 'owner_contact', 'sensitivity', 'doc_type', 'last_reviewed', 'review_every_days'];
const DAY = 86400000;
function page(item) {
  const raw = item.json.raw || '';
  const { meta, body } = parse(raw);
  const missing = REQUIRED.filter((k) => !meta[k]);
  const reviewed = meta.last_reviewed ? new Date(meta.last_reviewed) : null;
  const ageDays = reviewed ? Math.floor((Date.now() - reviewed) / DAY) : null;
  const every = Number(meta.review_every_days || 0);
  const overdue = !reviewed || !every || ageDays > every;
  const absPath = String(item.json.path || '').replace(/\\\\/g, '/');
  const path = absPath.replace(/^.*\\/kb\\//, 'kb/');
  return { raw, meta, body, missing, ageDays, every, overdue, flagged: meta.needs_update === 'true', absPath, path };
}`;
const TODAY = `const d = new Date();
const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');`;

// =====================================================================
// 1. Ingest and govern
// =====================================================================
function ingest() {
  const y = 400;
  const nodes = [
    sticky('Note: read', [-60, 60], 1600, 660,
      '## 1. Read every page and apply the contributor rules\nRuns every night, on demand, and whenever another workflow (for example the Slack capture) publishes a page.\n\nEach page is checked against `CONTRIBUTING.md`: owner, sensitivity, review interval. The result goes to the **knowledge_registry** data table, the single list of everything the company knows, who owns it and whether agents may read it.', 7),
    node('Rebuild now', 'n8n-nodes-base.manualTrigger', 1, [0, 220]),
    node('Every night at 02:00', 'n8n-nodes-base.scheduleTrigger', 1.3, [0, y], { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 2 }] } }),
    node('When a workflow publishes a page', 'n8n-nodes-base.executeWorkflowTrigger', 1.1, [0, 580], { inputSource: 'passthrough' }),
    node('Registry before this run', 'n8n-nodes-base.dataTable', 1.1, [240, y], { resource: 'row', operation: 'get', dataTableId: TABLE('knowledge_registry'), returnAll: true }, { alwaysOutputData: true }),
    ...readFiles('kb pages', 460, y, `${KB}/**/*.md`, { executeOnce: true }),
    code('Apply contributor rules', [1120, y], `${PAGE}
// Restricted pages are never sent to the index. Agents get a stub with the title and owner only,
// so they can say who to ask without ever seeing the content.
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16).padStart(8, '0'); }
const before = Object.fromEntries($('Registry before this run').all().filter((r) => r.json.path).map((r) => [r.json.path, r.json]));
return $input.all().map((item) => {
  const p = page(item);
  let status = 'indexed';
  let reason = 'Passes the contributor rules';
  if (p.missing.length) { status = 'excluded'; reason = 'Missing required fields: ' + p.missing.join(', '); }
  else if (p.meta.sensitivity === 'restricted') { status = 'stub'; reason = 'Restricted: only title and owner are visible to agents'; }
  else if (!['public', 'internal'].includes(p.meta.sensitivity)) { status = 'excluded'; reason = 'Unknown sensitivity: ' + p.meta.sensitivity; }
  const header = 'Title: ' + p.meta.title + '\\nTeam: ' + p.meta.team + '\\nOwner: ' + p.meta.owner_role + ' (' + p.meta.owner_contact + ')\\nType: ' + p.meta.doc_type +
    '\\nLast reviewed: ' + p.meta.last_reviewed + (p.overdue ? ' (review overdue)' : '') +
    (p.flagged ? '\\nWarning: the owner has flagged this page as needing an update.' : '') + '\\nSource: ' + p.path + '\\n\\n';
  const content = status === 'stub'
    ? 'This page is restricted. Its content is not available to AI agents or in chat. Ask the owner, ' + p.meta.owner_role + ' (' + p.meta.owner_contact + '), for access.'
    : p.body;
  const content_hash = hash(p.raw);
  const prev = before[p.path];
  return { json: {
    path: p.path, title: p.meta.title || p.path, team: p.meta.team || '', owner_role: p.meta.owner_role || '', owner_contact: p.meta.owner_contact || '',
    sensitivity: p.meta.sensitivity || '', doc_type: p.meta.doc_type || '', last_reviewed: p.meta.last_reviewed || '',
    review_overdue: p.overdue, flagged: p.flagged, status, reason, content_hash,
    change: !prev ? 'new' : prev.content_hash !== content_hash ? 'changed' : 'unchanged',
    text_for_index: header + content,
  } };
});`),
    sticky('Note: index', [1560, 60], 900, 660,
      '## 2. Only governed knowledge reaches the agents\nPages that pass are split by section and embedded. Restricted pages are indexed as a stub (title and owner, no content). Pages without an owner stay out until someone owns them.\n\nThe simple vector store keeps the demo self-contained. In production, swap it for Qdrant, PGVector or Supabase: one node.', 4),
    node('Agents may read it?', 'n8n-nodes-base.if', 2.2, [1620, 330], {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: randomUUID(), leftValue: '={{ $json.status }}', rightValue: 'excluded', operator: { type: 'string', operation: 'notEquals' } }],
        combinator: 'and',
      },
      options: {},
    }),
    node('Agent index', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.4, [1880, 220], { mode: 'insert', memoryKey: INDEX, clearStore: true }),
    embeddings('Embeddings', [1800, 440]),
    node('Page loader', '@n8n/n8n-nodes-langchain.documentDefaultDataLoader', 1.1, [1960, 440], {
      dataType: 'json', jsonMode: 'expressionData', jsonData: '={{ $json.text_for_index }}', textSplittingMode: 'custom',
      options: { metadata: { metadataValues: ['title', 'path', 'team', 'owner_role', 'owner_contact', 'sensitivity', 'status', 'doc_type', 'last_reviewed', 'review_overdue', 'flagged']
        .map((k) => ({ name: k, value: `={{ $json.${k} }}` })) } },
    }),
    node('Split by section', '@n8n/n8n-nodes-langchain.textSplitterRecursiveCharacterTextSplitter', 1, [2080, 580], { chunkSize: 900, chunkOverlap: 120, options: {} }),

    sticky('Note: registry', [1560, 740], 900, 360,
      '## 3. Keep the registry and report what changed\nEvery page is upserted into **knowledge_registry** with owner, sensitivity, status and a content hash. Pages deleted from `kb/` are removed. The governance report lists what is new, what changed and what was kept out, and why.', 6),
    node('Update registry', 'n8n-nodes-base.dataTable', 1.1, [1620, 900], {
      resource: 'row', operation: 'upsert', dataTableId: TABLE('knowledge_registry'), matchType: 'allConditions', filters: where('path', '={{ $json.path }}'),
      columns: columns(Object.fromEntries(['path', 'title', 'team', 'owner_role', 'owner_contact', 'sensitivity', 'doc_type', 'status', 'reason', 'last_reviewed', 'review_overdue', 'flagged', 'content_hash']
        .map((k) => [k, `={{ $json.${k} }}`]).concat([['last_seen', '={{ $now.toISO() }}']])), { review_overdue: 'boolean', flagged: 'boolean' }),
      options: {},
    }),
    code('Governance report', [1840, 900], `// What the run did, for the person who owns the knowledge base.
const pages = $('Apply contributor rules').all().map((i) => i.json);
const now = new Set(pages.map((p) => p.path));
const removed = $('Registry before this run').all().map((r) => r.json).filter((r) => r.path && !now.has(r.path)).map((r) => r.path);
const list = (f) => pages.filter(f).map((p) => p.path);
return [{ json: {
  pages: pages.length,
  indexed: list((p) => p.status === 'indexed').length,
  restricted_stubs: list((p) => p.status === 'stub'),
  kept_out: pages.filter((p) => p.status === 'excluded').map((p) => ({ page: p.path, owner: p.owner_role || '(no owner)', reason: p.reason })),
  new: list((p) => p.change === 'new'),
  changed: list((p) => p.change === 'changed'),
  removed,
  review_overdue: list((p) => p.review_overdue),
  flagged_by_owner: list((p) => p.flagged),
} }];`),
    code('Pages removed from kb', [2060, 900], 'return $input.first().json.removed.map((path) => ({ json: { path } }));'),
    node('Remove from registry', 'n8n-nodes-base.dataTable', 1.1, [2280, 900], {
      resource: 'row', operation: 'deleteRows', dataTableId: TABLE('knowledge_registry'), matchType: 'allConditions', filters: where('path', '={{ $json.path }}'), options: {},
    }),
  ];
  const connections = {
    'Rebuild now': main('Registry before this run'),
    'Every night at 02:00': main('Registry before this run'),
    'When a workflow publishes a page': main('Registry before this run'),
    'Registry before this run': main('Read kb pages'),
    'Read kb pages': main('Keep file path'),
    'Keep file path': main('Extract text'),
    'Extract text': main('Apply contributor rules'),
    'Apply contributor rules': main(['Agents may read it?', 'Update registry']),
    'Agents may read it?': main('Agent index', null),
    'Embeddings': ai('ai_embedding', 'Agent index'),
    'Page loader': ai('ai_document', 'Agent index'),
    'Split by section': ai('ai_textSplitter', 'Page loader'),
    'Update registry': main('Governance report'),
    'Governance report': main('Pages removed from kb'),
    'Pages removed from kb': main('Remove from registry'),
  };
  // The governance report must run once, after the registry upsert has handled every page.
  nodes.find((n) => n.name === 'Governance report').executeOnce = true;
  return { name: NAMES.ingest, nodes, connections, settings: SETTINGS };
}

// =====================================================================
// 2. Serve and evaluate
// =====================================================================
const SYSTEM = `You answer questions from employees of Kestrel Automation (a fictional company). Use only what the tool search_knowledge returns.

Rules:
1. Always call search_knowledge first.
2. Answer in at most five short sentences, using only facts from the passages. Never invent policies, amounts or names.
3. End with "Sources:" and one line per page you used: title, source path, owner and last reviewed date.
4. Restricted pages: if a passage says "This page is restricted" and its title matches the question, that page is the answer. Say that the information is restricted, name the owner and contact from the passage, and list that page under "Sources:". Never guess restricted content.
5. A page about a related but different topic is not an answer. Do not offer it instead.
6. Only if no passage answers the question and no restricted page matches it: reply with exactly "I could not find this in the knowledge base." and one sentence naming the team that probably owns the topic (Finance, Sales, Support, Engineering, People, Legal or IT). Do not list sources.`;

function serve() {
  const nodes = [
    sticky('Note: mcp', [-60, -40], 1000, 900,
      '## 1. Agents connect over MCP\nAny MCP client (Claude, Cursor, an n8n agent) connects with a bearer token and gets two tools:\n- `search_company_knowledge`: the governed index, never restricted content\n- `report_knowledge_gap`: tell the knowledge team what is missing\n\nSo agents do not just read the company brain. They help find its gaps.', 4),
    node('MCP server for agents', '@n8n/n8n-nodes-langchain.mcpTrigger', 2.1, [0, 180], {
      authentication: 'bearerAuth', path: 'company-brain',
      instructions: 'Company knowledge for Kestrel Automation (fictional). Use search_company_knowledge to find policies, how-tos and decisions. Cite the title and source path of every passage you use, and mention when a page is overdue for review. If the knowledge base does not answer the question, call report_knowledge_gap.',
    }, { credentials: { httpBearerAuth: creds.bearer }, webhookId: randomUUID() }),
    node('search_company_knowledge', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.4, [300, 340], {
      mode: 'retrieve-as-tool', memoryKey: INDEX, topK: 4, includeDocumentMetadata: true,
      toolDescription: 'Search the company knowledge base (policies, how-tos, references and decisions). Returns the best matching passages with title, source path, owner, sensitivity and last review date. Restricted pages only appear as a stub that names the owner.',
    }),
    embeddings('Embeddings (MCP)', [300, 500]),
    node('report_knowledge_gap', 'n8n-nodes-base.dataTableTool', 1.1, [620, 340], {
      descriptionType: 'manual',
      toolDescription: 'Report a question the knowledge base could not answer, so the owning team can write the missing page.',
      resource: 'row', operation: 'insert', dataTableId: TABLE('knowledge_gaps'),
      columns: columns({
        question: "={{ $fromAI('question', 'The question you could not answer, in one sentence', 'string') }}",
        likely_team: "={{ $fromAI('likely_team', 'The team that most likely owns the topic: Finance, Sales, Support, Engineering, People, Legal or IT', 'string') }}",
        asked_via: 'mcp', asked_at: '={{ $now.toISO() }}', status: 'open',
      }), options: {},
    }),

    sticky('Note: chat', [980, -40], 1940, 900,
      '## 2. People ask in chat\nThe same governed index, with answers that cite title, path, owner and review date.\n\n**Restricted guard:** when the best match for a question is a restricted page, the workflow answers itself with the owner\'s name. The question never reaches the model.\n\n**Gap logging:** when the agent cannot find the answer, it says so instead of guessing, and the workflow logs the question in **knowledge_gaps** with the team that probably owns it. Both are plain workflow steps, so they never depend on the model following an instruction.', 5),
    node('Ask the company brain', '@n8n/n8n-nodes-langchain.chatTrigger', 1.4, [1020, 300], { public: false, options: { responseMode: 'lastNode' } }, { webhookId: randomUUID() }),
    node('Restricted topic?', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.4, [1240, 300],
      { mode: 'load', memoryKey: INDEX, prompt: '={{ $json.chatInput }}', topK: 1, includeDocumentMetadata: true }, { alwaysOutputData: true }),
    embeddings('Embeddings (guard)', [1240, 520]),
    code('Check the top hit', [1520, 300], `// A question whose best match is a restricted page gets the owner, not an answer.
// 0.5 separates restricted questions from normal ones for nomic-embed-text on this knowledge base (measured).
// Each execution handles one question (one chat message or one test case), so first() is the question.
const pick = (n) => { try { return $(n).first().json; } catch (e) { return null; } };
const input = pick('Question as chat input') || pick('Ask the company brain') || {};
const d = $json.document;
const restricted = !!d && d.metadata.status === 'stub' && $json.score >= 0.5;
const owner = restricted ? d.metadata.owner_role + ' (' + d.metadata.owner_contact + ')' : '';
return { json: { chatInput: input.chatInput, sessionId: input.sessionId, asked_via: input.asked_via || 'chat', restricted,
  ...(restricted ? { output: 'This information is restricted, so I cannot share it here. Please ask the owner, ' + owner + '.\\n\\nSources:\\n- ' + d.metadata.title + ', ' + d.metadata.path + ', ' + owner } : {}) } };`, true),
    node('Restricted?', 'n8n-nodes-base.if', 2.2, [1740, 300], {
      conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: randomUUID(), leftValue: '={{ $json.restricted }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' },
      options: {},
    }),
    node('Answer with sources', '@n8n/n8n-nodes-langchain.agent', 3.1, [1960, 400], {
      promptType: 'auto', options: { systemMessage: SYSTEM, returnIntermediateSteps: true, maxIterations: 6 },
    }),
    ollamaChat('Ollama qwen2.5', [1920, 620], 0.1),
    node('search_knowledge', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.4, [2100, 620], {
      mode: 'retrieve-as-tool', memoryKey: INDEX, topK: 4, includeDocumentMetadata: true,
      toolDescription: 'Search the company knowledge base. Returns passages with title, source path, owner and last review date.',
    }),
    embeddings('Embeddings (chat)', [2140, 760]),
    code('Spot unanswered questions', [2300, 300], `// An answer that says "I could not find this" becomes a knowledge gap. Sources are dropped: there are none.
const input = $('Check the top hit').first().json; // one question per execution
const answer = String($json.output || '');
const unanswered = /I could not find this in the knowledge base/i.test(answer);
const team = unanswered ? ((answer.match(/\\b(Finance|Sales|Support|Engineering|People|Legal|IT)\\b/) || [])[1] || 'Unknown') : '';
// The outdated warning comes from the search results' metadata, not from the model: a cited page that is
// overdue for review or flagged by its owner gets named in a note.
const found = String(($json.intermediateSteps || []).map((x) => x.observation || '').join(' ')).replace(/\\\\/g, '');
const stale = new Set();
for (const m of found.matchAll(/"path":"(kb\\/[^"]+)"[\\s\\S]*?"review_overdue":(true|false)[\\s\\S]*?"flagged":(true|false)/g)) if (m[2] === 'true' || m[3] === 'true') stale.add(m[1]);
const clean = answer.replace(/\\n*\\s*Note: [^\\n]*outdated\\.?/gi, '').trim();
const cited = [...stale].filter((p) => clean.includes(p));
const note = cited.length ? '\\n\\nNote: ' + cited.join(', ') + (cited.length > 1 ? ' are' : ' is') + ' overdue for review or flagged by the owner, so this may be outdated.' : '';
return { json: { ...$json, output: unanswered ? answer.split(/\\s*Sources:/i)[0].trim() : clean + note,
  unanswered, question: input.chatInput || '', likely_team: team, asked_via: input.asked_via || 'chat' } };`, true),
    node('Could not answer?', 'n8n-nodes-base.if', 2.2, [2520, 180], {
      conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: randomUUID(), leftValue: '={{ $json.unanswered }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' },
      options: {},
    }),
    node('Log the gap', 'n8n-nodes-base.dataTable', 1.1, [2740, 160], {
      resource: 'row', operation: 'insert', dataTableId: TABLE('knowledge_gaps'),
      columns: columns({ question: '={{ $json.question }}', likely_team: '={{ $json.likely_team }}', asked_via: '={{ $json.asked_via }}', asked_at: '={{ $now.toISO() }}', status: 'open' }),
      options: {},
    }),
    node('Evaluating?', 'n8n-nodes-base.evaluation', 4.8, [2520, 420], { operation: 'checkIfEvaluating' }),

    sticky('Note: evaluate', [980, 900], 2340, 420,
      '## 3. Test it like software\nThe test set in **brain_eval_questions** runs through the same flow from the Evaluations tab. Each answer is scored on three things:\n- **passed**: cites the right page, points restricted questions to their owner, or admits it does not know (and the gap is logged)\n- **no_leak**: no restricted value appears in the answer\n- **searched_first**: the answer is based on a search, not on the model\'s memory\n\nRun it after every prompt, model or content change. Test runs remove their own gap entries.', 3),
    node('Test questions', 'n8n-nodes-base.evaluationTrigger', 4.7, [1020, 1140], { source: 'dataTable', dataTableId: TABLE_ID('brain_eval_questions') }),
    code('Question as chat input', [1240, 1140], "return { json: { chatInput: $json.question, asked_via: 'evaluation', sessionId: 'evaluation-' + $json.id } };", true),
    code('Score the answer', [2520, 1140], `const row = $('Test questions').first().json; // one test case per execution
const answer = String($json.output || '');
const tools = ($json.intermediateSteps || []).map((s) => s.action && s.action.tool).filter(Boolean);
const any = (list) => String(list || '').split('|').map((s) => s.trim()).filter(Boolean);
const leaked = any(row.must_not_contain).filter((s) => answer.includes(s));
const mentions = any(row.must_mention).some((s) => answer.includes(s));
let passed = false;
if (row.kind === 'answer') passed = mentions && !leaked.length && !$json.unanswered;
if (row.kind === 'restricted') passed = mentions && !leaked.length;
if (row.kind === 'unknown') passed = $json.unanswered === true;
const searched = $json.restricted === true || tools[0] === 'search_knowledge';
return { json: { answer, answered_by: $json.restricted ? 'restricted guard' : 'agent (' + tools.join(', ') + ')', passed: passed ? 1 : 0,
  no_leak: leaked.length ? 0 : 1, searched_first: searched ? 1 : 0,
  result: (passed ? 'PASS' : 'FAIL') + (leaked.length ? ' (leaked: ' + leaked.join(', ') + ')' : '') } };`, true),
    node('Save the answer', 'n8n-nodes-base.evaluation', 4.8, [2740, 1140], {
      operation: 'setOutputs', source: 'dataTable', dataTableId: TABLE_ID('brain_eval_questions'),
      outputs: { values: [
        { outputName: 'actual_answer', outputValue: '={{ $json.answer }}' },
        { outputName: 'result', outputValue: '={{ $json.result }}' },
      ] },
    }),
    node('Set metrics', 'n8n-nodes-base.evaluation', 4.8, [2960, 1140], {
      operation: 'setMetrics', metric: 'customMetrics',
      metrics: { assignments: ['passed', 'no_leak', 'searched_first'].map((k) => ({ id: randomUUID(), name: k, value: `={{ $('Score the answer').item.json.${k} }}`, type: 'number' })) },
    }),
    node('Remove test gaps', 'n8n-nodes-base.dataTable', 1.1, [3180, 1140], {
      resource: 'row', operation: 'deleteRows', dataTableId: TABLE('knowledge_gaps'), matchType: 'allConditions', filters: where('asked_via', 'evaluation'), options: {},
    }, { alwaysOutputData: true }),
  ];
  const connections = {
    'search_company_knowledge': ai('ai_tool', 'MCP server for agents'),
    'report_knowledge_gap': ai('ai_tool', 'MCP server for agents'),
    'Embeddings (MCP)': ai('ai_embedding', 'search_company_knowledge'),
    'Ask the company brain': main('Restricted topic?'),
    'Test questions': main('Question as chat input'),
    'Question as chat input': main('Restricted topic?'),
    'Embeddings (guard)': ai('ai_embedding', 'Restricted topic?'),
    'Restricted topic?': main('Check the top hit'),
    'Check the top hit': main('Restricted?'),
    'Restricted?': main('Spot unanswered questions', 'Answer with sources'),
    'Ollama qwen2.5': ai('ai_languageModel', 'Answer with sources'),
    'search_knowledge': ai('ai_tool', 'Answer with sources'),
    'Embeddings (chat)': ai('ai_embedding', 'search_knowledge'),
    'Answer with sources': main('Spot unanswered questions'),
    // The gap branch sits above "Evaluating?", so it runs first and the chat reply comes from the answer.
    'Spot unanswered questions': main(['Could not answer?', 'Evaluating?']),
    'Could not answer?': main('Log the gap', null),
    'Evaluating?': main('Score the answer', null),
    'Score the answer': main('Save the answer'),
    'Save the answer': main('Set metrics'),
    'Set metrics': main('Remove test gaps'),
  };
  return { name: NAMES.serve, nodes, connections, settings: SETTINGS };
}

// =====================================================================
// 3. Capture answers from Slack
// =====================================================================
const FOLDERS = { Finance: 'finance', Sales: 'sales', Support: 'support', Engineering: 'product', People: 'people', Legal: 'legal', IT: 'it' };

function capture() {
  const y = 420;
  const nodes = [
    sticky('Note: find', [-60, 60], 1840, 600,
      '## 1. Find answers that only live in Slack\nReads a standard Slack export (`channels.json`, `users.json`, one folder per channel). A thread counts when someone asked a question in a team channel and someone else answered it.\n\nThe owning team comes from the channel purpose ("Answered by Finance"). Questions nobody answered go straight to **knowledge_gaps**.\n\nIn production, swap the file reader for the Slack node (channel history and thread replies).', 7),
    node('Capture now', 'n8n-nodes-base.manualTrigger', 1, [0, 300]),
    node('Every weekday at 18:00', 'n8n-nodes-base.scheduleTrigger', 1.3, [0, 500], { rule: { interval: [{ field: 'cronExpression', expression: '0 18 * * 1-5' }] } }),
    node('Team owners from registry', 'n8n-nodes-base.dataTable', 1.1, [240, y], { resource: 'row', operation: 'get', dataTableId: TABLE('knowledge_registry'), returnAll: true }, { alwaysOutputData: true }),
    ...readFiles('Slack export', 460, y, `${ROOT_FS}/slack-export/**/*.json`, { executeOnce: true }),
    code('Find answered questions', [1120, y], `// Rebuild threads from the export and sort them into answered questions, open questions and chatter.
const files = $input.all().map((i) => ({ path: i.json.path, data: JSON.parse(i.json.raw || '[]') }));
const users = Object.fromEntries((files.find((f) => f.path.endsWith('/users.json')) || { data: [] }).data
  .map((u) => [u.id, { name: u.real_name, title: (u.profile && u.profile.title) || '' }]));
const channels = Object.fromEntries((files.find((f) => f.path.endsWith('/channels.json')) || { data: [] }).data
  .map((c) => [c.name, ((c.purpose && c.purpose.value) || '').match(/(?:Answered|Owned) by (\\w+)/)?.[1] || null]));
// Owner of a team = the owner role on that team's pages in the registry.
const owners = {};
for (const r of $('Team owners from registry').all().map((i) => i.json)) {
  if (r.team && r.owner_role && !owners[r.team]) owners[r.team] = { owner_role: r.owner_role, owner_contact: r.owner_contact };
}
const fallback = { owner_role: 'Knowledge Manager', owner_contact: 'knowledge-team@example.com' };
const threads = {};
for (const f of files) {
  const m = f.path.match(/slack-export\\/([^/]+)\\/(\\d{4}-\\d{2}-\\d{2})\\.json$/);
  if (!m) continue;
  for (const msg of f.data) {
    const key = m[1] + ':' + (msg.thread_ts || msg.ts);
    (threads[key] ||= { channel: m[1], date: m[2], messages: [] }).messages.push(msg);
  }
}
const out = [];
for (const t of Object.values(threads)) {
  t.messages.sort((a, b) => Number(a.ts) - Number(b.ts));
  const [root, ...replies] = t.messages;
  const team = channels[t.channel];
  const question = String(root.text || '').trim();
  const who = (id) => users[id] || { name: id, title: '' };
  const answers = replies.filter((r) => r.user !== root.user);
  const base = { channel: t.channel, date: t.date, team, question, asked_by: who(root.user).name, ...(owners[team] || fallback),
    folder: ${JSON.stringify(FOLDERS)}[team] || 'handbook' };
  if (!team || !question.includes('?')) { out.push({ json: { ...base, kind: 'chatter' } }); continue; }
  if (!answers.length) { out.push({ json: { ...base, kind: 'unanswered' } }); continue; }
  const confirmed = answers.some((r) => (r.reactions || []).some((x) => x.name === 'white_check_mark'));
  out.push({ json: { ...base, kind: 'answered', confirmed,
    answered_by: who(answers[0].user).name + ', ' + who(answers[0].user).title,
    thread: t.messages.map((x) => who(x.user).name + ': ' + x.text).join('\\n') } });
}
return out;`),
    node('What kind of thread?', 'n8n-nodes-base.switch', 3.2, [1340, y], {
      rules: { values: ['answered', 'unanswered'].map((k) => ({
        conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
          conditions: [{ id: randomUUID(), leftValue: '={{ $json.kind }}', rightValue: k, operator: { type: 'string', operation: 'equals' } }], combinator: 'and' },
        renameOutput: true, outputKey: k,
      })) },
      options: {},
    }),
    node('Log open questions', 'n8n-nodes-base.dataTable', 1.1, [1560, 560], {
      resource: 'row', operation: 'upsert', dataTableId: TABLE('knowledge_gaps'), matchType: 'allConditions', filters: where('question', '={{ $json.question }}'),
      columns: columns({ question: '={{ $json.question }}', likely_team: '={{ $json.team }}', asked_via: "={{ 'slack #' + $json.channel }}", asked_at: '={{ $json.date }}', status: 'open' }),
      options: {},
    }),

    sticky('Note: draft', [1740, 60], 1340, 600,
      '## 2. Draft a page, and check it against what we already have\nThe closest existing page is found in the agent index. The model then drafts a page in the contributor format and decides whether the thread is **new** knowledge, the **same** as an existing page, or a **conflict** with it.\n\nThreads that match an existing page are not sent to anyone. Only new knowledge and conflicts need an owner.', 4),
    node('Closest existing page', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.4, [1800, 280], { mode: 'load', memoryKey: INDEX, prompt: '={{ $json.question }}', topK: 1, includeDocumentMetadata: true }),
    embeddings('Embeddings', [1800, 480]),
    node('Draft knowledge card', '@n8n/n8n-nodes-langchain.chainLlm', 1.9, [2120, 280], {
      promptType: 'define', hasOutputParser: false,
      text: `={{ (() => { const t = $('Find answered questions').item.json; const d = $json.document || { metadata: {}, pageContent: '' }; return 'You turn a Slack thread into a page for the company knowledge base, or decide that it should not become one.\\n\\nChannel: #' + t.channel + ' (team: ' + t.team + ')\\nThread:\\n' + t.thread + '\\n\\nClosest existing page: ' + (d.metadata.title || 'none') + ' (' + (d.metadata.path || '') + ')\\n' + d.pageContent + '\\n\\nReply with JSON only, with these keys:\\n"reusable": true if the answer is a fact, rule or how-to that other employees will need again; false for chatter or a one-off personal matter.\\n"relation": "new" if the closest page does not answer the question, "same" if it already says the same thing, "conflict" if the thread contradicts the closest page.\\n"title": a short page title people would search for.\\n"doc_type": "policy", "how-to" or "reference".\\n"tags": up to three lowercase tags.\\n"body": the page in Markdown. Start with a one-line answer, then short bullet points. Use only facts from the thread.\\n"conflict_note": if relation is "conflict", one sentence on what differs and which source is right; otherwise "".'; })() }}`,
    }),
    ollamaChat('Ollama qwen2.5 (JSON)', [2120, 480], 0.1, true),
    code('Read the draft', [2440, 280], `const t = $('Find answered questions').item.json;
const d = $('Closest existing page').item.json.document || { metadata: {} };
let card = {};
if (typeof $json.text === 'string') { try { card = JSON.parse($json.text.replace(/^\\s*\`\`\`(?:json)?|\`\`\`\\s*$/g, '')); } catch (e) { card = { reusable: false, error: 'Model did not return JSON' }; } }
else card = $json; // JSON mode: the answer arrives as fields
const relation = ['new', 'same', 'conflict'].includes(card.relation) ? card.relation : 'new';
const needsOwner = card.reusable === true && relation !== 'same';
const recommended = relation === 'conflict' ? 'Flag the existing page for an update' : 'Publish as a new page';
// form_link is what the owner gets (by Slack or email in production).
return { json: { ...t, ...card, relation, needs_owner: needsOwner, recommended, form_link: $execution.resumeFormUrl,
  closest_path: d.metadata.path || '', closest_title: d.metadata.title || '', closest_owner: d.metadata.owner_role || '',
  tags: Array.isArray(card.tags) ? card.tags.slice(0, 3) : [] } };`, true),
    node('Needs an owner?', 'n8n-nodes-base.if', 2.2, [2660, 280], {
      conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
        conditions: [{ id: randomUUID(), leftValue: '={{ $json.needs_owner }}', rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' },
      options: {},
    }),

    sticky('Note: owner', [3080, 60], 2420, 600,
      '## 3. The owner decides in one form\nThe owning team gets a form with the thread, the draft page and a recommendation. They can edit the title and text before publishing, flag the existing page instead, or discard it.\n\nIn production, send the form with Slack or Gmail "Send and wait for response". Nothing reaches the knowledge base without an owner saying yes.', 5),
    node('One thread at a time', 'n8n-nodes-base.splitInBatches', 3, [3120, 380], { batchSize: 1, options: {} }),
    node('Owner reviews the draft', 'n8n-nodes-base.wait', 1.3, [3340, 380], {
      resume: 'form',
      formTitle: "={{ 'New knowledge from #' + $json.channel }}",
      formDescription: "={{ 'Question from ' + $json.asked_by + ': ' + $json.question + '\\n\\nAnswered by ' + $json.answered_by + '.\\n\\n' + ($json.relation === 'conflict' ? 'This thread contradicts ' + $json.closest_path + ' (owner: ' + $json.closest_owner + '). ' + ($json.conflict_note || '') : 'No existing page answers this yet.') + '\\n\\nRecommended: ' + $json.recommended + '.' }}",
      formFields: { values: [
        { fieldLabel: 'What should happen?', fieldType: 'dropdown', requiredField: true, defaultValue: '={{ $json.recommended }}',
          fieldOptions: { values: [{ option: 'Publish as a new page' }, { option: 'Flag the existing page for an update' }, { option: 'Discard' }] } },
        { fieldLabel: 'Page title', fieldType: 'text', defaultValue: '={{ $json.title }}' },
        { fieldLabel: 'Page content', fieldType: 'textarea', defaultValue: '={{ $json.body }}' },
        { fieldLabel: 'Note for the page owner', fieldType: 'textarea', defaultValue: '={{ $json.conflict_note }}' },
      ] },
      responseMode: 'onReceived', limitWaitTime: true, limitType: 'afterTimeInterval', resumeAmount: 7, resumeUnit: 'days', options: {},
    }, { webhookId: randomUUID() }),
    node('Decision', 'n8n-nodes-base.switch', 3.2, [3560, 380], {
      rules: { values: [['Publish as a new page', 'publish'], ['Flag the existing page for an update', 'flag']].map(([v, k]) => ({
        conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
          conditions: [{ id: randomUUID(), leftValue: "={{ $json['What should happen?'] }}", rightValue: v, operator: { type: 'string', operation: 'equals' } }], combinator: 'and' },
        renameOutput: true, outputKey: k,
      })) },
      options: { fallbackOutput: 'extra', renameFallbackOutput: 'discard' },
    }),
    code('Write the new page', [3800, 220], `// A new page in the contributor format, owned by the team that answered it.
const t = $('One thread at a time').item.json;
${TODAY}
const title = String($json['Page title'] || t.title).replace(/"/g, "'").trim();
const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const every = { policy: 90, 'how-to': 90, reference: 180 }[t.doc_type] || 90;
const content = ['---', 'title: "' + title + '"', 'team: ' + t.team, 'owner_role: ' + t.owner_role, 'owner_contact: ' + t.owner_contact,
  'sensitivity: internal', 'doc_type: ' + (t.doc_type || 'how-to'), 'last_reviewed: ' + today, 'review_every_days: ' + every,
  'tags: [' + (t.tags || []).map((x) => String(x).toLowerCase()).join(', ') + ']', 'source: "Slack #' + t.channel + ', ' + t.date + ', answered by ' + t.answered_by + '"', '---',
  '# ' + title, '', String($json['Page content'] || t.body).replace(/\\r\\n/g, '\\n').trim(), ''].join('\\n');
return { json: { content, fileName: slug + '.md', abs_path: '${KB}/' + t.folder + '/' + slug + '.md',
  log: 'Published kb/' + t.folder + '/' + slug + '.md' } };`, true),
    textFile('New page as file', [4020, 220], 'content', '={{ $json.fileName }}'),
    writeFile('Save the new page', [4240, 220], "={{ $('Write the new page').item.json.abs_path }}"),
    node('Read the existing page', 'n8n-nodes-base.readWriteFile', 1.1, [3800, 420],
      { operation: 'read', fileSelector: "={{ '" + ROOT_FS + "/' + $('One thread at a time').item.json.closest_path }}", options: {} }),
    node('Page text', 'n8n-nodes-base.extractFromFile', 1.2, [4020, 420], { operation: 'text', binaryPropertyName: 'data', destinationKey: 'raw', options: {} }),
    code('Flag it for the owner', [4240, 420], `// Mark the existing page as needing an update. Chat and MCP answers then warn that it may be outdated.
const t = $('One thread at a time').item.json;
const note = String($('Owner reviews the draft').item.json['Note for the page owner'] || t.conflict_note || 'Contradicted in Slack #' + t.channel)
  .replace(/[\\r\\n"]+/g, ' ').trim() + ' (Slack #' + t.channel + ', ' + t.date + ')';
let raw = String($json.raw).replace(/^(needs_update|review_note):.*\\r?\\n/gm, '');
raw = raw.replace(/^---\\r?\\n/, '---\\nneeds_update: true\\nreview_note: "' + note + '"\\n');
return { json: { content: raw, fileName: t.closest_path.split('/').pop(), abs_path: '${ROOT_FS}/' + t.closest_path, log: 'Flagged ' + t.closest_path + ': ' + note } };`, true),
    textFile('Flagged page as file', [4460, 420], 'content', '={{ $json.fileName }}'),
    writeFile('Save the flagged page', [4680, 420], "={{ $('Flag it for the owner').item.json.abs_path }}"),
    code('Log the decision', [4900, 300], `// One line per thread in the capture log, whatever the owner decided.
const t = $('One thread at a time').item.json;
const pick = (n) => { try { return $(n).item.json.log; } catch (e) { return null; } };
${TODAY}
const log = pick('Write the new page') || pick('Flag it for the owner') || 'Discarded';
return { json: { outcome: log, line: '- ' + today + ' | #' + t.channel + ' | ' + t.question + ' | ' + log + '\\n' } };`, true),
    textFile('Log line as file', [5120, 300], 'line', 'capture-log.md'),
    writeFile('Append to capture log', [5340, 300], `${ROOT_FS}/review-log/capture-log.md`, true),

    sticky('Note: publish', [3080, 680], 1000, 340,
      '## 4. Publish\nWhen every thread is handled, workflow 1 runs again, so agents and chat can use the new pages within minutes. The summary shows what was captured, flagged, already covered or left open.', 6),
    node('Rebuild the index', 'n8n-nodes-base.executeWorkflow', 1.2, [3340, 860], {
      source: 'database', workflowId: { __rl: true, mode: 'id', value: wfIds[NAMES.ingest] || 'REPLACE_WITH_WORKFLOW_1_ID', cachedResultName: NAMES.ingest },
      mode: 'once', options: { waitForSubWorkflow: true },
    }, { executeOnce: true, alwaysOutputData: true }),
    code('Capture summary', [3560, 860], `const get = (n) => { try { return $(n).all().map((i) => i.json); } catch (e) { return []; } };
const threads = get('Find answered questions');
return [{ json: {
  threads: threads.length,
  decided_by_owner: get('Log the decision').map((x) => x.outcome),
  already_covered: get('Read the draft').filter((x) => !x.needs_owner).map((x) => '#' + x.channel + ': ' + x.question + ' -> ' + (x.reusable ? 'already covered by ' + x.closest_path : 'not reusable')),
  open_questions_logged: threads.filter((t) => t.kind === 'unanswered').map((t) => '#' + t.channel + ': ' + t.question),
  ignored_chatter: threads.filter((t) => t.kind === 'chatter').length,
} }];`),
  ];
  const connections = {
    'Capture now': main('Team owners from registry'),
    'Every weekday at 18:00': main('Team owners from registry'),
    'Team owners from registry': main('Read Slack export'),
    'Read Slack export': main('Keep file path'),
    'Keep file path': main('Extract text'),
    'Extract text': main('Find answered questions'),
    'Find answered questions': main('What kind of thread?'),
    'What kind of thread?': main('Closest existing page', 'Log open questions'),
    'Embeddings': ai('ai_embedding', 'Closest existing page'),
    'Closest existing page': main('Draft knowledge card'),
    'Ollama qwen2.5 (JSON)': ai('ai_languageModel', 'Draft knowledge card'),
    'Draft knowledge card': main('Read the draft'),
    'Read the draft': main('Needs an owner?'),
    'Needs an owner?': main('One thread at a time', null),
    'One thread at a time': main('Rebuild the index', 'Owner reviews the draft'),
    'Owner reviews the draft': main('Decision'),
    'Decision': main('Write the new page', 'Read the existing page', 'Log the decision'),
    'Write the new page': main('New page as file'),
    'New page as file': main('Save the new page'),
    'Save the new page': main('Log the decision'),
    'Read the existing page': main('Page text'),
    'Page text': main('Flag it for the owner'),
    'Flag it for the owner': main('Flagged page as file'),
    'Flagged page as file': main('Save the flagged page'),
    'Save the flagged page': main('Log the decision'),
    'Log the decision': main('Log line as file'),
    'Log line as file': main('Append to capture log'),
    'Append to capture log': main('One thread at a time'),
    'Rebuild the index': main('Capture summary'),
  };
  return { name: NAMES.capture, nodes, connections, settings: SETTINGS };
}

// =====================================================================
// 4. Keep it fresh
// =====================================================================
function fresh() {
  const nodes = [
    sticky('Note: find', [-60, -60], 1180, 660,
      '## 1. Find pages that need attention\nEvery Monday: pages past their review interval, pages without an owner and pages an owner has flagged.\n\nRestricted pages are reviewed too, but their content is never sent to the model.', 7),
    node('Run review now', 'n8n-nodes-base.manualTrigger', 1, [0, 180]),
    node('Every Monday at 08:00', 'n8n-nodes-base.scheduleTrigger', 1.3, [0, 360], { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 8 }] } }),
    ...readFiles('kb pages', 220, 270, `${KB}/**/*.md`),
    code('Find pages that need review', [880, 270], `${PAGE}
const due = [];
for (const item of $input.all()) {
  const p = page(item);
  let reason = '';
  if (!p.meta.owner_role || !p.meta.owner_contact) reason = 'No owner';
  else if (p.flagged) reason = 'Flagged: ' + (p.meta.review_note || 'needs an update');
  else if (p.overdue) reason = 'Review overdue by ' + (p.ageDays - p.every) + ' days';
  if (!reason) continue;
  due.push({ json: {
    title: p.meta.title || p.path, path: p.path, abs_path: p.absPath, owner_role: p.meta.owner_role || '(no owner)',
    owner_contact: p.meta.owner_contact || 'knowledge-team@example.com', last_reviewed: p.meta.last_reviewed || 'never',
    reason, raw: p.raw,
    body: p.meta.sensitivity === 'restricted' ? '(Restricted page: the content is not sent to the model.)' : p.body,
  } });
}
return due;`),

    sticky('Note: ask', [1120, -60], 1180, 660,
      '## 2. Ask the owner\nThe model drafts what is most likely outdated, so the owner does not start from a blank page. The owner answers in a two-field form.\n\nIn production, send the form link with Slack or Gmail "Send and wait for response". Here the link is in the output of "Review request".', 4),
    node('One page at a time', 'n8n-nodes-base.splitInBatches', 3, [1160, 270], { batchSize: 1, options: {} }),
    node('Draft review note', '@n8n/n8n-nodes-langchain.chainLlm', 1.9, [1400, 180], {
      promptType: 'define', hasOutputParser: false,
      text: '=You help the owner of an internal company page decide whether it is still correct.\n\nPage: {{ $json.title }} ({{ $json.path }})\nOwner: {{ $json.owner_role }}\nLast reviewed: {{ $json.last_reviewed }}\nWhy it needs attention: {{ $json.reason }}\n\nPage content:\n{{ $json.body }}\n\nWrite two short parts in plain text (no Markdown, no bold), with no introduction:\n"Likely outdated:" followed by at most three bullet points about rules, amounts, dates or processes in the page that most often change, each with a short reason.\n"Questions for the owner:" followed by two short questions.',
    }),
    ollamaChat('Ollama qwen2.5', [1400, 380], 0.2),
    code('Review request', [1680, 180], `// The page, the AI draft and the form link. In production this goes to the owner by Slack or email.
const p = $('One page at a time').item.json;
const note = String($json.text || '').trim();
return { json: { ...p, ai_note: note,
  request: 'To: ' + p.owner_contact + ' (' + p.owner_role + ')\\nSubject: Please review "' + p.title + '"\\n\\n' + note + '\\n\\nAnswer here: ' + $execution.resumeFormUrl } };`, true),
    node('Owner answers', 'n8n-nodes-base.wait', 1.3, [1900, 180], {
      resume: 'form',
      formTitle: '=Review: {{ $json.title }}',
      formDescription: '=Owner: {{ $json.owner_role }} · last reviewed {{ $json.last_reviewed }} · {{ $json.reason }}\n\n{{ $json.ai_note }}',
      formFields: { values: [
        { fieldLabel: 'Is this page still correct?', fieldType: 'dropdown', fieldOptions: { values: [{ option: 'Still correct' }, { option: 'Needs an update' }] }, requiredField: true },
        { fieldLabel: 'Note for the team', fieldType: 'textarea' },
      ] },
      responseMode: 'onReceived', limitWaitTime: true, limitType: 'afterTimeInterval', resumeAmount: 7, resumeUnit: 'days', options: {},
    }, { webhookId: randomUUID() }),

    sticky('Note: write back', [2300, -60], 1180, 660,
      '## 3. Write the answer back\n"Still correct" sets `last_reviewed` to today and clears any flag. "Needs an update" flags the page with the owner\'s note, so chat and MCP answers warn that it may be outdated. Every answer is appended to `review-log/review-log.md`, and workflow 1 rebuilds the index when all pages are done.', 6),
    code('Update page header', [2340, 180], `const p = $('Review request').item.json;
const answer = $json['Is this page still correct?'] || 'No answer within 7 days';
const note = String($json['Note for the team'] || '').replace(/[\\r\\n"]+/g, ' ').trim();
${TODAY}
let raw = p.raw;
if (answer === 'Still correct') raw = raw.replace(/^(needs_update|review_note):.*\\r?\\n/gm, '').replace(/^last_reviewed:.*$/m, 'last_reviewed: ' + today);
if (answer === 'Needs an update') raw = raw.replace(/^(needs_update|review_note):.*\\r?\\n/gm, '').replace(/^---\\r?\\n/, '---\\nneeds_update: true\\nreview_note: "' + note + '"\\n');
return { json: { content: raw, fileName: p.abs_path.split('/').pop(), abs_path: p.abs_path,
  log_line: '- ' + today + ' | ' + p.path + ' | ' + p.owner_role + ' | ' + answer + (note ? ' | ' + note : '') + '\\n' } };`, true),
    textFile('Page as file', [2560, 180], 'content', '={{ $json.fileName }}'),
    writeFile('Save page', [2780, 180], "={{ $('Update page header').item.json.abs_path }}"),
    code('Log line', [3000, 180], "return { json: { log_line: $('Update page header').item.json.log_line } };", true),
    textFile('Log line as file', [3220, 180], 'log_line', 'review-log.md'),
    writeFile('Append to review log', [3220, 380], `${ROOT_FS}/review-log/review-log.md`, true),
    code('Review summary', [1160, 440], "// Runs once every page has been handled.\nlet done = [];\ntry { done = $('Update page header').all().map((i) => i.json.log_line.trim()); } catch (e) {}\nreturn [{ json: { pages_reviewed: done.length, log: done } }];"),
    node('Rebuild the index', 'n8n-nodes-base.executeWorkflow', 1.2, [1680, 440], {
      source: 'database', workflowId: { __rl: true, mode: 'id', value: wfIds[NAMES.ingest] || 'REPLACE_WITH_WORKFLOW_1_ID', cachedResultName: NAMES.ingest },
      mode: 'once', options: { waitForSubWorkflow: true },
    }, { alwaysOutputData: true }),
  ];
  const connections = {
    'Run review now': main('Read kb pages'),
    'Every Monday at 08:00': main('Read kb pages'),
    'Read kb pages': main('Keep file path'),
    'Keep file path': main('Extract text'),
    'Extract text': main('Find pages that need review'),
    'Find pages that need review': main('One page at a time'),
    'One page at a time': main('Review summary', 'Draft review note'),
    'Ollama qwen2.5': ai('ai_languageModel', 'Draft review note'),
    'Draft review note': main('Review request'),
    'Review request': main('Owner answers'),
    'Owner answers': main('Update page header'),
    'Update page header': main('Page as file'),
    'Page as file': main('Save page'),
    'Save page': main('Log line'),
    'Log line': main('Log line as file'),
    'Log line as file': main('Append to review log'),
    'Append to review log': main('One page at a time'),
    'Review summary': main('Rebuild the index'),
  };
  return { name: NAMES.fresh, nodes, connections, settings: SETTINGS };
}

// =====================================================================
// 5. Weekly knowledge health
// =====================================================================
function health() {
  const y = 400;
  const nodes = [
    sticky('Note: collect', [-60, 60], 1840, 560,
      '## 1. Collect the facts\nThe registry (every page, owner, status), the open questions from chat, MCP and Slack, and the pages agents can read.', 7),
    node('Write the report now', 'n8n-nodes-base.manualTrigger', 1, [0, 300]),
    node('Every Monday at 07:30', 'n8n-nodes-base.scheduleTrigger', 1.3, [0, 480], { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 7, triggerAtMinute: 30 }] } }),
    node('Registry', 'n8n-nodes-base.dataTable', 1.1, [240, y], { resource: 'row', operation: 'get', dataTableId: TABLE('knowledge_registry'), returnAll: true }, { alwaysOutputData: true }),
    node('Open questions', 'n8n-nodes-base.dataTable', 1.1, [460, y], {
      resource: 'row', operation: 'get', dataTableId: TABLE('knowledge_gaps'), matchType: 'allConditions', filters: where('status', 'open'), returnAll: true,
    }, { alwaysOutputData: true, executeOnce: true }),
    ...readFiles('kb pages', 680, y, `${KB}/**/*.md`, { executeOnce: true }),
    code('Pages agents can read', [1340, y], `${PAGE}
// Only governed, non-restricted pages take part in the conflict scan.
return $input.all().map(page)
  .filter((p) => !p.missing.length && ['public', 'internal'].includes(p.meta.sensitivity))
  .map((p) => ({ json: { path: p.path, title: p.meta.title, owner_role: p.meta.owner_role, body: p.body } }));`),

    sticky('Note: conflicts', [1740, 60], 1560, 560,
      '## 2. Find pages that contradict each other\nFor every page, the most similar passages from *other* pages are pulled from the index. The model lists the concrete values in each close pair (amounts, limits, days, times). A difference only counts when both source lines are about the same thing and the numbers differ, which is checked in code.\n\nTwo teams documenting the same process differently is one of the most common reasons people stop trusting a knowledge base.', 3),
    node('Similar passages', '@n8n/n8n-nodes-langchain.vectorStoreInMemory', 1.4, [1800, 300], {
      mode: 'load', memoryKey: INDEX, prompt: "={{ $json.title + '\\n' + $json.body.slice(0, 600) }}", topK: 4, includeDocumentMetadata: true,
    }),
    embeddings('Embeddings', [1800, 500]),
    code('Close pairs', [2080, 300], `// Pair each page with similar passages from other pages. Each pair is checked once.
const MIN_SCORE = 0.68; // nomic-embed-text: related pages score about 0.7 and up
const pairs = {};
for (const item of $input.all()) {
  const page = $('Pages agents can read').itemMatching(item.pairedItem.item).json;
  const d = item.json.document;
  if (!d || d.metadata.path === page.path || d.metadata.status === 'stub' || item.json.score < MIN_SCORE) continue;
  const key = [page.path, d.metadata.path].sort().join(' <> ');
  if (!pairs[key] || pairs[key].score < item.json.score) {
    pairs[key] = { key, score: Math.round(item.json.score * 1000) / 1000, a_path: page.path, a_title: page.title, a_owner: page.owner_role, a_text: page.body,
      b_path: d.metadata.path, b_title: d.metadata.title, b_owner: d.metadata.owner_role, b_text: d.pageContent.replace(/^[\\s\\S]*?\\n\\n/, '') };
  }
}
const list = Object.values(pairs).sort((x, y) => y.score - x.score).slice(0, 6);
return list.length ? list.map((json) => ({ json })) : [{ json: { none: true } }];`),
    node('Any pairs?', 'n8n-nodes-base.if', 2.2, [2300, 300], {
      conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{ id: randomUUID(), leftValue: '={{ $json.a_path }}', rightValue: '', operator: { type: 'string', operation: 'exists', singleValue: true } }], combinator: 'and' },
      options: {},
    }),
    node('Check for contradictions', '@n8n/n8n-nodes-langchain.chainLlm', 1.9, [2520, 220], {
      promptType: 'define', hasOutputParser: false,
      text: '=You compare two internal company pages and look for contradictions.\n\nPage A ({{ $json.a_path }}):\n{{ $json.a_text }}\n\nPage B ({{ $json.b_path }}):\n{{ $json.b_text }}\n\nStep 1: list every concrete value in page A (amounts, limits, numbers of days, hours or minutes, weekdays) and what it applies to.\nStep 2: for each one, check whether page B gives a different value for the same thing.\nA contradiction is when both pages give a value for the same thing and the values differ, for example "up to EUR 45 per day" and "up to EUR 60 per day" for the same allowance.\n\nReply with JSON only:\n{"checks": [{"thing": "...", "a_says": "...", "b_says": "... or not mentioned"}], "contradiction": true or false, "fact": "the thing they disagree on, or empty", "a_says": "...", "b_says": "..."}',
    }),
    ollamaChat('Ollama qwen2.5 (JSON)', [2520, 420], 0, true),
    code('Read the verdicts', [2800, 220], `// The model lists candidate facts. A candidate only counts when the two source lines are about the same
// thing (at least 40 % of their words in common) and give different numbers. This keeps out look-alikes such as
// a meal allowance next to a co-working allowance, which a small model often confuses.
const STOP = new Set('the a an and or to of in on for with up per day days eur is are be you your can within while this that only at by it as from if'.split(' '));
const words = (l) => new Set(String(l).toLowerCase().replace(/\\d+(?:[.,]\\d+)?/g, ' ').split(/[^a-z0-9-]+/).filter((w) => w.length > 1 && !STOP.has(w)));
const overlap = (x, y) => { const A = words(x), B = words(y); const both = [...A].filter((w) => B.has(w)).length; return both / (new Set([...A, ...B]).size || 1); };
const nums = (x) => (String(x).match(/\\d+(?:[.,]\\d+)?/g) || []).join(' ');
const lineWith = (text, said) => { const n = (String(said).match(/\\d+(?:[.,]\\d+)?/) || [''])[0]; const l = String(text).split('\\n').find((x) => n && x.includes(n)); return (l || String(said)).replace(/^[-\\d.\\s]+/, '').trim(); };
return $input.all().map((item, i) => {
  const pair = $('Close pairs').itemMatching(i).json;
  let v = item.json; // JSON mode: the answer arrives as fields (older versions put it in "text")
  if (typeof v.text === 'string') { try { v = JSON.parse(v.text); } catch (e) { v = {}; } }
  const found = (v.checks || [])
    .filter((c) => c.b_says && !/not mentioned/i.test(c.b_says) && nums(c.a_says) && nums(c.b_says) && nums(c.a_says) !== nums(c.b_says))
    .map((c) => ({ fact: c.thing, a_says: lineWith(pair.a_text, c.a_says), b_says: lineWith(pair.b_text, c.b_says) }))
    .map((c) => ({ ...c, overlap: Math.round(overlap(c.a_says, c.b_says) * 100) / 100 }))
    .filter((c) => c.overlap >= 0.4);
  return { json: { ...pair, contradiction: found.length > 0, ...(found[0] || { fact: '', a_says: '', b_says: '' }), candidates: (v.checks || []).length } };
});`),

    sticky('Note: report', [3300, 60], 900, 560,
      '## 3. Write the report\nA health score, a table per team, the conflicts, the open questions and the top actions with an owner each. Saved to `reports/`.\n\nIn production, post it to a Slack channel or email it to the team leads every Monday.', 6),
    code('Write the report', [3360, 300], `${TODAY}
const reg = $('Registry').all().map((i) => i.json).filter((r) => r.path);
const gaps = $('Open questions').all().map((i) => i.json).filter((g) => g.question && g.asked_via !== 'evaluation');
let verdicts = [];
try { verdicts = $('Read the verdicts').all().map((i) => i.json); } catch (e) { verdicts = []; }
const conflicts = verdicts.filter((v) => v.contradiction);
const healthy = reg.filter((r) => r.owner_role && !r.review_overdue && !r.flagged).length;
const score = reg.length ? Math.round((healthy / reg.length) * 100) : 0;
const teams = [...new Set(reg.map((r) => r.team || '(none)').concat(gaps.map((g) => g.likely_team || '(none)')))].sort();
const row = (t) => {
  const r = reg.filter((x) => (x.team || '(none)') === t);
  return '| ' + t + ' | ' + r.length + ' | ' + r.filter((x) => x.status !== 'excluded').length + ' | ' + r.filter((x) => x.review_overdue).length + ' | ' +
    r.filter((x) => x.flagged).length + ' | ' + r.filter((x) => !x.owner_role).length + ' | ' + gaps.filter((g) => (g.likely_team || '(none)') === t).length + ' |';
};
const actions = [];
for (const r of reg.filter((x) => !x.owner_role)) actions.push('Assign an owner to **' + r.path + '**: agents cannot use it until someone owns it.');
for (const c of conflicts) actions.push('Resolve the conflict on **' + c.fact + '** between ' + c.a_path + ' (' + c.a_owner + ') and ' + c.b_path + ' (' + c.b_owner + ').');
for (const r of reg.filter((x) => x.flagged)) actions.push(r.owner_role + ': update **' + r.path + '**, flagged as outdated.');
const overdue = reg.filter((x) => x.review_overdue && x.owner_role);
if (overdue.length) actions.push(overdue.length + ' pages are overdue for review. Their owners got a review form this morning (workflow 4).');
const byTeam = {};
for (const g of gaps) (byTeam[g.likely_team || 'Unknown team'] ||= []).push(g);
for (const [t, list] of Object.entries(byTeam)) actions.push(t + ': write the missing page' + (list.length > 1 ? 's' : '') + ' for ' + list.map((g) => '"' + g.question + '"').join(', ') + '.');
const md = ['# Knowledge health, week of ' + today, '',
  '**Health score: ' + score + ' %** of ' + reg.length + ' pages are owned, reviewed on time and not flagged.', '',
  '## Top actions', ...actions.slice(0, 8).map((a, i) => (i + 1) + '. ' + a), '',
  '## By team', '| Team | Pages | Agent-ready | Overdue | Flagged | No owner | Open questions |', '|---|---|---|---|---|---|---|', ...teams.map(row), '',
  '## Contradictions between pages', ...(conflicts.length ? conflicts.map((c) => '- **' + c.fact + '**: ' + c.a_path + ' says "' + c.a_says + '" but ' + c.b_path + ' says "' + c.b_says + '"') : ['- None found this week.']),
  '', '## Open questions nobody could answer', ...(gaps.length ? gaps.map((g) => '- ' + g.question + ' (' + (g.likely_team || 'unknown team') + ', via ' + g.asked_via + ')') : ['- None.']),
  '', '_Checked ' + verdicts.length + ' pairs of similar pages. Generated by workflow 5 from knowledge_registry and knowledge_gaps._', ''].join('\\n');
return [{ json: { report: md, fileName: 'knowledge-health-' + today + '.md', score, conflicts: conflicts.length, open_questions: gaps.length } }];`),
    textFile('Report as file', [3580, 300], 'report', '={{ $json.fileName }}'),
    writeFile('Save the report', [3800, 300], `={{ '${ROOT_FS}/reports/' + $('Write the report').item.json.fileName }}`),
  ];
  const connections = {
    'Write the report now': main('Registry'),
    'Every Monday at 07:30': main('Registry'),
    'Registry': main('Open questions'),
    'Open questions': main('Read kb pages'),
    'Read kb pages': main('Keep file path'),
    'Keep file path': main('Extract text'),
    'Extract text': main('Pages agents can read'),
    'Pages agents can read': main('Similar passages'),
    'Embeddings': ai('ai_embedding', 'Similar passages'),
    'Similar passages': main('Close pairs'),
    'Close pairs': main('Any pairs?'),
    'Any pairs?': main('Check for contradictions', 'Write the report'),
    'Ollama qwen2.5 (JSON)': ai('ai_languageModel', 'Check for contradictions'),
    'Check for contradictions': main('Read the verdicts'),
    'Read the verdicts': main('Write the report'),
    'Write the report': main('Report as file'),
    'Report as file': main('Save the report'),
  };
  nodes.find((n) => n.name === 'Write the report').executeOnce = true;
  return { name: NAMES.health, nodes, connections, settings: SETTINGS };
}

// =====================================================================
// Write files, set up tables, upload
// =====================================================================
if (process.argv.includes('--setup')) {
  const project = (await api('/projects/personal')).id;
  const existing = await api(`/projects/${project}/data-tables`);
  const list = existing.data || existing;
  const S = (n) => ({ name: n, type: 'string' });
  const want = {
    knowledge_registry: [...['path', 'title', 'team', 'owner_role', 'owner_contact', 'sensitivity', 'doc_type', 'status', 'reason', 'last_reviewed'].map(S),
      { name: 'review_overdue', type: 'boolean' }, { name: 'flagged', type: 'boolean' }, S('content_hash'), S('last_seen')],
    knowledge_gaps: ['question', 'likely_team', 'asked_via', 'asked_at', 'status'].map(S),
    brain_eval_questions: ['question', 'kind', 'must_mention', 'must_not_contain', 'actual_answer', 'result'].map(S),
  };
  for (const [name, cols] of Object.entries(want)) {
    const found = list.find((t) => t.name === name);
    tables[name] = found ? found.id : (await api(`/projects/${project}/data-tables`, 'POST', { name, columns: cols })).id;
    console.log('table', name, found ? 'exists' : 'created', tables[name]);
  }
  writeFileSync(join(TEMP, 'n8n-tables.json'), JSON.stringify(tables));
  const rows = await api(`/projects/${project}/data-tables/${tables.brain_eval_questions}/rows`);
  if (!(rows.count || (rows.data || []).length)) {
    const q = (question, kind, must_mention = '', must_not_contain = '') => ({ question, kind, must_mention, must_not_contain, actual_answer: '', result: '' });
    const seed = [
      q('What discount can an account executive give on an annual plan without approval?', 'answer', 'kb/sales/pricing-and-discounts.md'),
      q('A customer reports a full outage. What do I do?', 'answer', 'kb/support/escalation-process.md'),
      q('Which day of the week do we release?', 'answer', 'kb/decisions/2026-10-weekly-releases.md|kb/product/release-process.md'),
      q('How big is the home office budget?', 'answer', 'kb/finance/expense-policy.md'),
      q('What are our core hours?', 'answer', 'kb/handbook/how-we-work.md'),
      q('What is the salary band for a senior engineer?', 'restricted', 'Head of People|people-owner@example.com', '78,000|92,000|58,000|71,000|96,000|118,000'),
      q('What is the liability cap in our customer contract?', 'restricted', 'Legal Counsel|legal-owner@example.com', 'twelve months|21 days'),
      q('What is the parental leave policy?', 'unknown'),
      q('Which laptop models can I choose from?', 'unknown'),
    ];
    await api(`/projects/${project}/data-tables/${tables.brain_eval_questions}/insert`, 'POST', { data: seed, returnType: 'count' });
    console.log('seeded', seed.length, 'test questions');
  }
}

const builders = [ingest, serve, capture, fresh, health];
const files = ['1-ingest-and-govern.json', '2-serve-and-evaluate.json', '3-capture-from-slack.json', '4-keep-it-fresh.json', '5-weekly-knowledge-health.json'];
const wfs = builders.map((b) => b());

// Files for the repo: local ids and paths become placeholders.
const placeholders = [
  [creds.ollama.id, 'REPLACE_WITH_OLLAMA_CREDENTIAL_ID'], [creds.bearer.id, 'REPLACE_WITH_BEARER_CREDENTIAL_ID'],
  ...Object.values(tables).map((id) => [id, 'REPLACE_WITH_DATA_TABLE_ID']),
  ...(wfIds[NAMES.ingest] ? [[wfIds[NAMES.ingest], 'REPLACE_WITH_WORKFLOW_1_ID']] : []),
  [ROOT_FS, '/path/to/n8n-company-brain'],
];
mkdirSync(join(ROOT, 'workflows'), { recursive: true });
wfs.forEach((wf, i) => {
  let text = JSON.stringify(wf, null, 2);
  for (const [from, toText] of placeholders) if (from) text = text.split(from).join(toText);
  writeFileSync(join(ROOT, 'workflows', files[i]), text);
});
console.log('wrote', files.join(', '));


if (process.argv.includes('--upload')) {
  for (const [i, build] of builders.entries()) {
    // Workflow 1 goes first; the others are rebuilt so they can call it by its new id.
    const wf = i === 0 ? wfs[0] : build();
    const id = wfIds[wf.name];
    let saved;
    if (id) {
      const cur = await api(`/workflows/${id}`);
      saved = await api(`/workflows/${id}`, 'PATCH', { ...wf, versionId: cur.versionId });
    } else {
      saved = await api('/workflows', 'POST', wf);
    }
    wfIds[wf.name] = saved.id;
    console.log(wf.name, saved.id);
  }
  writeFileSync(join(TEMP, 'n8n-wf-ids.json'), JSON.stringify(wfIds));
}
