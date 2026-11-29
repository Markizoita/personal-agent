// Runs both of the bot's agents on Claude Haiku 5.5 with thinking off.
// With thinking on, a tool call failed with "Invalid signature in thinking block".
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const models = d.nodes.filter(n => n.type === '@n8n/n8n-nodes-langchain.lmChatAnthropic');
  if (models.length !== 2) throw new Error('expected 2 model nodes, found ' + models.length);

  for (const n of models) {
    n.parameters.model = { __rl: true, mode: 'list', value: 'claude-haiku-5-5', cachedResultName: 'Claude Haiku 5.5' };
    const { effort, ...options } = n.parameters.options || {};
    n.parameters.options = { ...options, thinkingMode: 'disabled' };
  }

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  console.log('active:', saved.active, '| nodes:', saved.nodes.length);
  for (const n of saved.nodes.filter(n => /lmChatAnthropic/.test(n.type)))
    console.log(n.name, '->', n.parameters.model.value, JSON.stringify(n.parameters.options));
})().catch(e => { console.error(e.message); process.exit(1); });
