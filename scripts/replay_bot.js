// Replays messages through the live bot prompt and tool definitions to see which tools the model would call.
// Tool results are faked here, so nothing is saved. Uses n8n's Anthropic credential via a temporary workflow.
//   node scripts/replay_bot.js [model] [cases.json]      (default claude-sonnet-5-5, built-in cases)
// A cases file is a JSON list of { name, msg, before, items?, history?: [{role, content}] added after the real history, fake?: { toolName: result } }.
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('../env');
const { Client } = require('pg');

const model = process.argv[2] || 'claude-sonnet-5-5';
const N8N = 'https://bot.marizo.site';
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };

const item = (id, title, current, total, shown, status = 'in_progress') => ({ id, title, type: 'podcast', current, total, status, shown });
const DEFAULT_CASES = [
  { name: '108 on an 87-min episode', msg: 'z , sleep - 10pm-7am , oat meal , 108 min for 887 mfm', before: '2026-12-01 08:37:00', items: [item(5, 'MFM Ep 887', 24, 87, '24m of 1h27m')] },
  { name: '"add 18 out of" is a position', msg: 'For episode 887 add 18 out of one hour and 27 minutes', before: '2026-11-30 17:02:00', items: [item(5, 'MFM Ep 887', 8, 87, '8m of 1h27m')] },
  { name: 'coffee must not replay a podcast', msg: '6.93 coffee', before: '2026-11-26 08:41:00', items: [item(3, 'Dan Carlin Part 3', 88, 251, '1h28m of 4h11m')] },
  { name: 'total correction', msg: 'no take out the 2h 7m its 1h27m', before: '2026-12-01 08:42:00', items: [item(5, 'MFM Ep 887', 68, 127, '1h08m of 2h07m')] },
  { name: 'later check-in number is position', msg: "yeah it's at 45", before: '2026-11-30 17:40:00', items: [item(5, 'MFM Ep 887', 30, 87, '30m of 1h27m')] },
  { name: 'answer a bot review', msg: 'yes 1 3, no 2', before: '2099-01-01', items: [] },
];

const CASES = process.argv[3] ? JSON.parse(require('fs').readFileSync(process.argv[3], 'utf8')) : DEFAULT_CASES;

(async () => {
  const main = await (await fetch(N8N + '/api/v1/workflows/lULFqqQFMNb8byt2', { headers: h })).json();
  const find = n => main.nodes.find(x => x.name === n);
  const tools = main.nodes.filter(n => n.type.endsWith('Tool')).map(n => {
    const props = {};
    for (const m of String(n.parameters.jsonBody || n.parameters.url || '').matchAll(/\$fromAI\('(\w+)',\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")(?:,\s*'(\w+)')?/g)) {
      props[m[1]] = { type: m[4] === 'number' ? 'number' : m[4] === 'boolean' ? 'boolean' : 'string', description: m[2] || m[3] || '' };
    }
    return { name: n.name, description: n.parameters.toolDescription || n.parameters.description || n.name, input_schema: { type: 'object', properties: props } };
  });

  const db = new Client({ connectionString: process.env.PG_CONN, ssl: { rejectUnauthorized: false } });
  await db.connect();
  const budgetRows = (await db.query('select key, label, monthly, hint from budget_lines order by sort')).rows;

  const hook = 'replay-' + require('crypto').randomBytes(12).toString('hex');
  const wf = { name: 'TEMP bot replay', settings: { executionOrder: 'v1' }, nodes: [
    { id: '1', name: 'Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0], webhookId: hook, parameters: { path: hook, httpMethod: 'POST', responseMode: 'lastNode' } },
    { id: '2', name: 'Ask', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [220, 0], credentials: find('Anthropic Chat Model').credentials,
      parameters: { method: 'POST', url: 'https://api.anthropic.com/v1/messages', authentication: 'predefinedCredentialType', nodeCredentialType: 'anthropicApi',
        sendHeaders: true, headerParameters: { parameters: [{ name: 'anthropic-version', value: '2023-06-01' }] },
        sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.body) }}', options: { timeout: 120000 } } }],
    connections: { Webhook: { main: [[{ node: 'Ask', type: 'main', index: 0 }]] } } };
  const temp = await (await fetch(N8N + '/api/v1/workflows', { method: 'POST', headers: h, body: JSON.stringify(wf) })).json();
  const usage = { input: 0, cached: 0, output: 0 };
  try {
    await fetch(N8N + '/api/v1/workflows/' + temp.id + '/activate', { method: 'POST', headers: h });
    for (const c of CASES) {
      const rows = (await db.query(
        "select chat_id, role, content from conversation_messages where created_at < ($1::timestamp at time zone 'America/New_York') order by created_at desc, id desc limit 20", [c.before])).rows.reverse().concat(c.history || []);
      const lines = rows.map(r => (r.role === 'user' ? 'Mark' : 'You') + ': ' + r.content);
      const code = find('Build Normal Reply Context').parameters.jsCode;
      const context = new Function('$', '$json', code)(() => ({ item: { json: { message: { text: c.msg } } } }),
        { items: rows, lessons: [], budget: budgetRows })[0].json.context;
      const when = new Date((c.before.startsWith('2099') ? new Date() : new Date(c.before.replace(' ', 'T') + '-05:00')));
      const f = o => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...o }).format(when);
      const system = main.nodes.find(n => n.name === 'AI Agent').parameters.options.systemMessage.replace(/^=/, '')
        .replace(/\{\{\s*\$now\.format\('([^']+)'\)\s*\}\}/g, (_, fmt) =>
          fmt === 'M/d/yy' ? f({ month: 'numeric', day: 'numeric', year: '2-digit' })
            : fmt === 'yyyy-MM-dd' ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(when)
              : fmt === 'HH:mm' ? f({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : f({ hour: 'numeric', minute: '2-digit' }));
      const messages = [{ role: 'user', content: context }];
      console.log(`\n=== ${c.name}: "${c.msg}"  (history ${lines.length})`);
      for (let turn = 0; turn < 5; turn++) {
        const r = await fetch(N8N + '/webhook/' + hook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, max_tokens: 4000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], tools, messages }) });
        const text = await r.text();
        if (!r.ok || !text.includes('"content"')) { console.log('API failed', r.status, text.slice(0, 300)); break; }
        const res = JSON.parse(text);
        usage.input += res.usage.input_tokens + (res.usage.cache_creation_input_tokens || 0);
        usage.cached += res.usage.cache_read_input_tokens || 0;
        usage.output += res.usage.output_tokens;
        const calls = res.content.filter(b => b.type === 'tool_use');
        if (!calls.length) { console.log('reply:', res.content.filter(b => b.type === 'text').map(b => b.text).join('').replace(/\n+/g, ' | ').slice(0, 320)); break; }
        messages.push({ role: 'assistant', content: res.content });
        messages.push({ role: 'user', content: calls.map(call => {
          console.log('call:', call.name, JSON.stringify(call.input));
          const out = c.fake && call.name in c.fake ? c.fake[call.name]
            : call.name === 'find_learned_item' || call.name === 'get_bookmarks' ? c.items
            : call.name === 'get_pending_purchase' ? []
              : call.name === 'decide_lessons' ? { ok: true, decided: [{ n: 1, result: 'learned' }, { n: 2, result: 'dropped' }, { n: 3, result: 'learned' }] }
                : /learned/.test(call.name) ? { saved: true, title: c.items[0]?.title, shown: '(new position) of (total)' }
                  : { ok: true, note: 'replay: nothing saved' };
          return { type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(out) };
        }) });
      }
    }
  } finally {
    await db.end();
    await fetch(N8N + '/api/v1/workflows/' + temp.id + '/deactivate', { method: 'POST', headers: h });
    let del;
    for (let i = 0; i < 5 && !del?.ok; i++) {
      if (i) await new Promise(s => setTimeout(s, 3000));
      del = await fetch(N8N + '/api/v1/workflows/' + temp.id, { method: 'DELETE', headers: h });
    }
    console.log(`\n${model} tokens: input ${usage.input}, cached ${usage.cached}, output ${usage.output} | temp workflow deleted: ${del.ok}`);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
