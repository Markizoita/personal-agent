// The "Adding time to an EXISTING item" rule always said mode 'add', with no exception for when
// the message also restates a total (the fraction format) - so "add 18 out of 1h27m" used mode
// 'add' on top of whatever was already logged instead of setting the absolute position 18.
// Patches the live main bot workflow in place (fetch, edit, PUT), same pattern as fix_bot_haiku.js.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const agent = d.nodes.find(n => n.name === 'AI Agent');
  if (!agent) throw new Error('AI Agent node not found');
  let prompt = agent.parameters.options.systemMessage;

  const marker = `Adding time/pages to an EXISTING item ("+30 diary"): call find_learned_item with the given word first.
- No match: say you couldn't find anything matching that, ask if it's a new item.
- Exactly one match: call update_learned_progress with mode 'add' and that item's id, then reply the same shape as above.`;
  const replacement = `Adding time/pages to an EXISTING item ("+30 diary"): call find_learned_item with the given word first. If the message ALSO restates a total ("18 out of 87", "18/87", "ep 887 time 18/87") - the fraction format - that always means the absolute position: use mode 'set' with that first number, never 'add', even if the word "add" is also in the sentence. Only use mode 'add' when a bare amount is given with no total restated (e.g. "+30 diary", "listened another 20").
- No match: say you couldn't find anything matching that, ask if it's a new item.
- Exactly one match: call update_learned_progress with mode 'add' (or 'set', per the fraction rule just above) and that item's id, then reply the same shape as above.`;

  if (!prompt.includes(marker)) { console.log('MARKER NOT FOUND'); process.exit(1); }
  prompt = prompt.replace(marker, replacement);
  agent.parameters.options.systemMessage = prompt;

  console.log('rule added:', prompt.includes('never \'add\', even if the word "add"'));

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  const savedAgent = saved.nodes.find(n => n.name === 'AI Agent');
  console.log('active:', saved.active, '| nodes:', saved.nodes.length);
  console.log('live rule present:', savedAgent.parameters.options.systemMessage.includes('never \'add\', even if the word "add"'));
})().catch(e => { console.error(e.message); process.exit(1); });
