// The Telegram bot answers only the owner's chat: messages from any other chat are dropped by the
// trigger before anything runs. The chat id comes from .env, never from this file.
// Patches the live main bot workflow in place (fetch, edit, PUT). Run with "off" to undo.
// A copy of the workflow as it was is saved to plans/private/ (git-ignored).
require('./env');
const fs = require('fs');
const path = require('path');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';
const isTrigger = n => n.type === 'n8n-nodes-base.telegramTrigger';

(async () => {
  const off = process.argv[2] === 'off';
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!off && !/^-?\d+$/.test(chatId)) throw new Error('TELEGRAM_CHAT_ID missing or not a number');

  const res = await fetch(url, { headers: h });
  if (!res.ok) throw new Error('read failed: ' + res.status);
  const d = await res.json();
  const trigger = d.nodes.find(isTrigger);
  if (!trigger) throw new Error('Telegram trigger not found');

  const dir = path.join(__dirname, 'plans', 'private');
  fs.mkdirSync(dir, { recursive: true });
  const copy = path.join(dir, 'main-workflow-before-sender-check-' + Date.now() + '.json');
  fs.writeFileSync(copy, JSON.stringify(d, null, 2));
  console.log('saved a copy:', path.relative(__dirname, copy));

  const fields = { ...trigger.parameters.additionalFields };
  if (off) delete fields.chatIds;
  else fields.chatIds = chatId;
  trigger.parameters.additionalFields = fields;

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  const restricted = nodes => nodes.find(isTrigger).parameters.additionalFields?.chatIds === chatId;
  console.log('active:', saved.active, '| restricted to owner chat:', restricted(saved.nodes),
    '| running version restricted:', saved.activeVersion ? restricted(saved.activeVersion.nodes) : 'not reported',
    '| node count:', d.nodes.length, '->', saved.nodes.length);
})().catch(e => { console.error(e.message); process.exit(1); });
