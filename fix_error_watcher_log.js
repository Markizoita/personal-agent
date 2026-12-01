// The Error Watcher only sent a Telegram alert. It now also saves each error to bot_errors, so the nightly
// review can see them. Patches the live Error Watcher workflow in place (fetch, edit, PUT). Safe to re-run.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const base = 'https://bot.marizo.site/api/v1/workflows/';

(async () => {
  const main = await (await fetch(base + 'lULFqqQFMNb8byt2', { headers: h })).json();
  const supabaseCred = main.nodes.find(n => n.name === 'Get Recent Conversation').credentials;
  const url = base + '05G7JjklTqG52UyO';
  const d = await (await fetch(url, { headers: h })).json();
  const trigger = d.nodes.find(n => n.type === 'n8n-nodes-base.errorTrigger');
  if (!trigger) throw new Error('error trigger not found');

  d.nodes = d.nodes.filter(n => n.name !== 'Save Error');
  d.nodes.push({
    id: 'er000001-0001-4000-8000-000000000001', name: 'Save Error', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    position: [trigger.position[0] + 220, trigger.position[1] + 180], credentials: supabaseCred, onError: 'continueRegularOutput',
    parameters: {
      method: 'POST', url: 'https://hzwmypoifzazhekzbpos.supabase.co/rest/v1/rpc/log_bot_error',
      authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
      sendHeaders: true, headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
      sendBody: true, specifyBody: 'json', options: {},
      jsonBody: "={{ JSON.stringify({ p_workflow: $json.workflow?.name || null, p_node: $json.execution?.lastNodeExecuted || null, p_message: $json.execution?.error?.message || $json.trigger?.error?.message || null, p_execution_id: String($json.execution?.id || '') }) }}",
    },
  });
  const outs = (d.connections[trigger.name]?.main?.[0] || []).filter(c => c.node !== 'Save Error');
  d.connections[trigger.name] = { main: [[...outs, { node: 'Save Error', type: 'main', index: 0 }]] };

  const settings = Object.fromEntries(Object.entries(d.settings || {}).filter(([k]) => ['executionOrder', 'timezone', 'errorWorkflow'].includes(k)));
  const put = await fetch(url, { method: 'PUT', headers: h, body: JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings }) });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));
  const saved = await (await fetch(url, { headers: h })).json();
  console.log('active:', saved.active, '| outputs:', saved.connections[trigger.name].main[0].map(c => c.node).join(', '));
})().catch(e => { console.error(e.message); process.exit(1); });
