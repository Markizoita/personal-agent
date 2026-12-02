// #154: the automatic wrap-up. Adds a "Wrapup:" chain to the live Dashboard Actions API workflow (fetch, edit, PUT).
//   hourly 4-9 AM Eastern -> startup_wrapup_day() -> due? -> auto_wrapup_start -> GitHub commits -> Claude writes the
//   breakdown + points -> auto_wrapup_finish. It is a copy of the app's Submit chain (the live "Submit:" nodes are
//   cloned, so the prompt can't drift), with no login token: only the server role can call the auto_* functions.
// A day is only wrapped up when: yesterday, no timer running, not an Off day, and it was never submitted (with real
// work), has new work since its last submit (an add-on), or its breakdown write failed (retry).
// build_dashboard_actions_api.js rebuilds this whole workflow and would drop these nodes: run this script after it.
// Optional test hook: node build_auto_wrapup.js --test-hook <webhook-path>  also adds a webhook that wraps up a given
// date ({"date":"YYYY-MM-DD"}); deactivate/remove it afterwards (never leave it in).
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const BASE = 'https://bot.marizo.site/api/v1';
const WF = 'BC820PWXlDWsV9Jo';
const SB_URL = 'https://hzwmypoifzazhekzbpos.supabase.co';
const testHook = process.argv.includes('--test-hook') ? process.argv[process.argv.indexOf('--test-hook') + 1] : null;

const G = "$('Wrapup: record and gather').first().json";
const clone = o => JSON.parse(JSON.stringify(o));
const rename = o => JSON.parse(JSON.stringify(o).split('Submit: record and gather').join('Wrapup: record and gather')
  .split('Submit: build prompt').join('Wrapup: build prompt'));

(async () => {
  const url = `${BASE}/workflows/${WF}`;
  const d = await (await fetch(url, { headers: h })).json();
  if (!d.nodes) throw new Error('fetch failed: ' + JSON.stringify(d).slice(0, 200));
  const get = n => { const x = d.nodes.find(k => k.name === n); if (!x) throw new Error('live node missing: ' + n); return x; };
  const sbCall = get('Submit: record and gather');

  // drop our own nodes (re-run safe)
  d.nodes = d.nodes.filter(n => !n.name.startsWith('Wrapup:'));
  for (const k of Object.keys(d.connections)) {
    if (k.startsWith('Wrapup:')) { delete d.connections[k]; continue; }
    for (const type of Object.keys(d.connections[k])) d.connections[k][type] = d.connections[k][type].map(o => (o || []).filter(c => !c.node.startsWith('Wrapup:')));
  }

  const rpc = (id, name, fn, body, pos) => ({
    ...clone(sbCall), id, name, position: pos,
    parameters: { ...clone(sbCall.parameters), url: `${SB_URL}/rest/v1/rpc/${fn}`, jsonBody: body }
  });
  const cl = (id, srcName, name, pos) => ({ ...rename(get(srcName)), id, name, position: pos });
  delete sbCall.webhookId;

  const Y = 6000, X = 0;
  const nodes = [
    { id: 'wr000001-0001-4000-8000-000000000001', name: 'Wrapup: hourly 4-9 AM', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [X, Y],
      parameters: { rule: { interval: [{ field: 'cronExpression', expression: '0 4-9 * * *' }] } } },
    rpc('wr000001-0001-4000-8000-000000000002', 'Wrapup: pick day', 'startup_wrapup_day', '={{ JSON.stringify({}) }}', [X + 220, Y]),
    { ...clone(get('Submit: ok?')), id: 'wr000001-0001-4000-8000-000000000003', name: 'Wrapup: due?', position: [X + 440, Y],
      parameters: { conditions: { options: { caseSensitive: true, typeValidation: 'loose', version: 1 }, combinator: 'and',
        conditions: [{ id: 'due', leftValue: '={{ $json.due }}', rightValue: true, operator: { type: 'boolean', operation: 'true', singleValue: true } }] }, options: {} } },
    rpc('wr000001-0001-4000-8000-000000000004', 'Wrapup: record and gather', 'auto_wrapup_start', '={{ JSON.stringify({ p_date: $json.date }) }}', [X + 660, Y]),
    { ...rename(get('Submit: ok?')), id: 'wr000001-0001-4000-8000-000000000005', name: 'Wrapup: ok?', position: [X + 880, Y] },
    cl('wr000001-0001-4000-8000-000000000006', 'Submit: branches', 'Wrapup: branches', [X + 1100, Y]),
    cl('wr000001-0001-4000-8000-000000000007', 'Submit: commits', 'Wrapup: commits', [X + 1320, Y]),
    cl('wr000001-0001-4000-8000-000000000008', 'Submit: build prompt', 'Wrapup: build prompt', [X + 1540, Y]),
    cl('wr000001-0001-4000-8000-000000000009', 'Submit: ask Claude', 'Wrapup: ask Claude', [X + 1760, Y]),
    cl('wr000001-0001-4000-8000-000000000010', 'Submit: read answer', 'Wrapup: read answer', [X + 1980, Y]),
    rpc('wr000001-0001-4000-8000-000000000011', 'Wrapup: save breakdown', 'auto_wrapup_finish',
      `={{ JSON.stringify({ p_date: ${G}.date, p_text: $json.text, p_actions: $json.actions || [], p_checked: $('Wrapup: build prompt').first().json.checked || [], p_mode: ${G}.mode }) }}`, [X + 2200, Y])
  ];
  // the "ok?" check must test auto_wrapup_start's answer (cloned from Submit: ok?, which already tests $json.ok)
  if (testHook) {
    nodes.push(
      { id: 'wr000001-0001-4000-8000-000000000012', name: 'Wrapup: TEST webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [X, Y + 200], webhookId: 'wr000001-0001-4000-8000-000000000012',
        parameters: { httpMethod: 'POST', path: testHook, responseMode: 'onReceived', options: {} } },
      { id: 'wr000001-0001-4000-8000-000000000013', name: 'Wrapup: TEST date', type: 'n8n-nodes-base.code', typeVersion: 2, position: [X + 220, Y + 200],
        parameters: { jsCode: "return [{ json: { date: $json.body.date, due: true } }];" } });
  }
  d.nodes.push(...nodes);

  const link = (a, b, i = 0) => { d.connections[a] = d.connections[a] || { main: [] }; d.connections[a].main[i] = [{ node: b, type: 'main', index: 0 }]; };
  link('Wrapup: hourly 4-9 AM', 'Wrapup: pick day');
  link('Wrapup: pick day', 'Wrapup: due?');
  d.connections['Wrapup: due?'] = { main: [[{ node: 'Wrapup: record and gather', type: 'main', index: 0 }], []] };
  link('Wrapup: record and gather', 'Wrapup: ok?');
  d.connections['Wrapup: ok?'] = { main: [[{ node: 'Wrapup: branches', type: 'main', index: 0 }], []] };
  ['Wrapup: branches', 'Wrapup: commits', 'Wrapup: build prompt', 'Wrapup: ask Claude', 'Wrapup: read answer', 'Wrapup: save breakdown']
    .forEach((n, i, a) => { if (a[i + 1]) link(n, a[i + 1]); });
  if (testHook) { link('Wrapup: TEST webhook', 'Wrapup: TEST date'); link('Wrapup: TEST date', 'Wrapup: record and gather'); }

  // the test hook goes straight to auto_wrapup_start, so the "date" it sends must reach p_date: it does ($json.date)
  const wasActive = d.active;
  if (wasActive) await fetch(`${BASE}/workflows/${WF}/deactivate`, { method: 'POST', headers: h });
  const put = await fetch(url, { method: 'PUT', headers: h, body: JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings }) });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 400));
  const act = await (await fetch(`${BASE}/workflows/${WF}/activate`, { method: 'POST', headers: h })).json();
  const saved = await (await fetch(url, { headers: h })).json();
  console.log('active:', act.active, '| nodes:', saved.nodes.length, '| wrapup nodes:', saved.nodes.filter(n => n.name.startsWith('Wrapup:')).length, testHook ? '| TEST HOOK ON: ' + testHook : '');
})().catch(e => { console.error(e.message); process.exit(1); });
