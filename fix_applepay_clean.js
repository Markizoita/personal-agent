// Apple Pay: clean what the iPhone Shortcut sends before the bot reads it.
// On Nov 27 the Shortcut sent {"amount ": 0, "merchant ": "$7.26"}: field names with a trailing space and the
// amount in the merchant field, so the bot couldn't read the amount and had to ask. This adds a
// "Clean Apple Pay Data" Code node right after the webhook that trims field names, reads "$7.26"-style amounts,
// and moves an amount found in the merchant field back to amount. Safe to re-run.
//   node fix_applepay_clean.js --test   checks the cleaning on real payloads, changes nothing
//   node fix_applepay_clean.js          applies it to the live workflow
require('./env');
const BASE = 'https://bot.marizo.site/api/v1';
const MAIN_ID = 'lULFqqQFMNb8byt2';
const NODE = 'Clean Apple Pay Data';

const CLEAN = `const raw = ($json.body && typeof $json.body === 'object') ? $json.body : {};
const b = {};
for (const [k, v] of Object.entries(raw)) b[String(k).trim().toLowerCase()] = typeof v === 'string' ? v.trim() : v;
const money = v => { if (typeof v === 'number') return v; const m = String(v == null ? '' : v).replace(/,/g, '').match(/\\d+(\\.\\d+)?/); return m ? Number(m[0]) : 0; };
const looksMoney = v => typeof v === 'string' && /^[-+]?\\s*\\$?\\s*\\d[\\d,]*(\\.\\d{1,2})?\\s*(usd)?$/i.test(v);
let amount = money(b.amount);
let merchant = typeof b.merchant === 'string' ? b.merchant : (typeof b.name === 'string' ? b.name : '');
if (looksMoney(merchant)) {
  if (!(amount > 0)) amount = money(merchant);
  merchant = (typeof b.amount === 'string' && !/\\d/.test(b.amount)) ? b.amount : '';
}
return [{ json: Object.assign({}, $json, { body: Object.assign({}, b, { amount: amount > 0 ? Math.round(amount * 100) / 100 : 0, merchant }) }) }];`;

if (process.argv.includes('--test')) {
  const run = body => new Function('$json', CLEAN)({ body })[0].json.body;
  const cases = [
    [{ 'amount ': 0, 'merchant ': '$7.26' }, 7.26, ''],          // Nov 27, the coffee tap
    [{}, 0, ''],                                                  // Nov 26, nothing sent
    [{ amount: '31.63', merchant: 'Shell' }, 31.63, 'Shell'],    // a correct Shortcut
    [{ amount: 'Wawa', merchant: '$1,204.50' }, 1204.5, 'Wawa'], // swapped both ways
    [{ amount: 12, merchant: 'Chipotle ' }, 12, 'Chipotle']
  ];
  let fails = 0;
  for (const [body, amount, merchant] of cases) {
    const out = run(body); const ok = out.amount === amount && out.merchant === merchant;
    if (!ok) fails++;
    console.log((ok ? 'ok   ' : 'FAIL ') + JSON.stringify(body) + ' -> ' + JSON.stringify({ amount: out.amount, merchant: out.merchant }));
  }
  console.log(fails ? fails + ' FAILED' : 'ALL PASSED');
  process.exit(fails ? 1 : 0);
}

const api = async (method, url, body) => {
  const r = await fetch(BASE + url, { method, headers: { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${j.message || r.status}`);
  return j;
};

(async () => {
  const wf = await api('GET', `/workflows/${MAIN_ID}`);
  const hook = wf.nodes.find(n => n.name === 'Apple Pay Webhook');
  if (!hook) throw new Error('Apple Pay Webhook not found');
  let node = wf.nodes.find(n => n.name === NODE);
  if (!node) {
    node = { id: 'applepay-clean', name: NODE, type: 'n8n-nodes-base.code', typeVersion: 2,
      position: [hook.position[0] + 110, hook.position[1] + 160], parameters: {} };
    wf.nodes.push(node);
    const next = wf.connections['Apple Pay Webhook'];
    wf.connections[NODE] = next;
    wf.connections['Apple Pay Webhook'] = { main: [[{ node: NODE, type: 'main', index: 0 }]] };
  }
  node.parameters = { jsCode: CLEAN };
  let refs = 0;
  for (const n of wf.nodes) {
    if (n.name === NODE || !n.parameters) continue;
    const before = JSON.stringify(n.parameters);
    const after = before.split("$('Apple Pay Webhook')").join(`$('${NODE}')`);
    if (after !== before) { n.parameters = JSON.parse(after); refs++; }
  }
  if (wf.active) await api('POST', `/workflows/${MAIN_ID}/deactivate`);
  await api('PUT', `/workflows/${MAIN_ID}`, { name: wf.name, nodes: wf.nodes, connections: wf.connections, settings: wf.settings });
  const act = (await api('POST', `/workflows/${MAIN_ID}/activate`)).active;
  const check = await api('GET', `/workflows/${MAIN_ID}`);
  console.log(`Saved | active: ${act} | nodes now reading the cleaned data: ${refs}`);
  console.log('Webhook goes to:', JSON.stringify(check.connections['Apple Pay Webhook'].main[0].map(x => x.node)),
    '| then:', JSON.stringify(check.connections[NODE].main[0].map(x => x.node)));
  console.log('Still reading the raw webhook:', check.nodes.filter(n => n.name !== NODE && JSON.stringify(n.parameters || {}).includes("$('Apple Pay Webhook')")).map(n => n.name).join(', ') || 'none');
})().catch(e => { console.error(e.message); process.exitCode = 1; });
