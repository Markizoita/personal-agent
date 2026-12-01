// Mark's own messages go to Sonnet (better at working out what he meant); the scheduled check-ins and breakdown
// keep Haiku. A run that went through "Build Normal Reply Context" is a message from Mark.
// Patches the live main bot workflow in place (fetch, edit, PUT). Run with "haiku" to undo.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';

const ROUTED = { __rl: true, mode: 'id', value: "={{ $('Build Normal Reply Context').isExecuted ? 'claude-sonnet-5-5' : 'claude-haiku-5-5' }}" };
const HAIKU = { __rl: true, mode: 'list', value: 'claude-haiku-5-5', cachedResultName: 'Claude Haiku 5.5' };

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const model = d.nodes.find(n => n.name === 'Anthropic Chat Model');
  if (!model) throw new Error('Anthropic Chat Model not found');
  model.parameters.model = process.argv[2] === 'haiku' ? HAIKU : ROUTED;

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  console.log('active:', saved.active, '| model:', JSON.stringify(saved.nodes.find(n => n.name === 'Anthropic Chat Model').parameters.model));
})().catch(e => { console.error(e.message); process.exit(1); });
