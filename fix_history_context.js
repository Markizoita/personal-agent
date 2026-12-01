// The bot re-ran actions from its memory: "6.93 coffee" re-applied an earlier "+38m Dan Carlin", so 38 minutes
// were counted twice. The history now says outright that it's already handled, and the new message gets its own header.
// Patches the live main bot workflow in place (fetch, edit, PUT).
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';

const CODE = `const msgText = $('Telegram Trigger').item.json.message.text || '';
const history = $json.items || $json || [];
let historyBlock = '';
if (Array.isArray(history) && history.length > 0) {
  const lines = history.map(h => (h.role === 'user' ? 'Mark' : 'You') + ': ' + h.content);
  historyBlock = 'EARLIER MESSAGES (oldest to newest). These are ALREADY HANDLED: everything they asked for is already saved. Use them only to understand references like "that one" or "the second one". Never log, add, update or delete anything again because of them.\\n' + lines.join('\\n') + '\\n\\n';
}
const context = historyBlock + 'NEW MESSAGE FROM MARK (act only on this):\\n' + msgText;
return [{ json: { context, raw_user_text: msgText } }];`;

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const node = d.nodes.find(n => n.name === 'Build Normal Reply Context');
  if (!node) throw new Error('Build Normal Reply Context not found');
  if (!node.parameters.jsCode.includes('Recent conversation')) throw new Error('unexpected code in Build Normal Reply Context');
  node.parameters.jsCode = CODE;

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  console.log('active:', saved.active, '| new header live:',
    saved.nodes.find(n => n.name === 'Build Normal Reply Context').parameters.jsCode.includes('NEW MESSAGE FROM MARK'));
})().catch(e => { console.error(e.message); process.exit(1); });
