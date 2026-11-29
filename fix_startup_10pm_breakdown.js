require('./env');
const fs = require('fs');
const { execSync } = require('child_process');
const KEY = process.env.N8N_API_KEY;
const WF = 'lULFqqQFMNb8byt2';
const TMP = require('os').tmpdir().replace(/\\/g, '/') + '/';
const BEFORE = TMP + 'main_before_10pm.json';
const UPDATE = TMP + 'update_10pm.json';

execSync(`curl -s "https://bot.marizo.site/api/v1/workflows/${WF}" -H "X-N8N-API-KEY: ${KEY}" -o "${BEFORE}"`);
const d = JSON.parse(fs.readFileSync(BEFORE, 'utf8'));
const agent = d.nodes.find(n => n.name === 'AI Agent');
let prompt = agent.parameters.options.systemMessage;

const pausedOld = "(Start Up and Mood are both paused for now - don't ask about either or show them in the Breakdown or /today, even though their fields still exist)";
const pausedNew = "(Mood is paused for now - don't ask about it or show it in the Breakdown or /today. Start Up is never asked about in check-ins; it is shown only in the 10 PM Breakdown, as described in the Start Up Ops section.)";
if (!prompt.includes(pausedOld)) { console.log('PAUSED RULE NOT FOUND'); process.exit(1); }
prompt = prompt.replace(pausedOld, pausedNew);

const startMarker = 'Display (10 PM Breakdown, `/today`, and the whole-form order below)';
const endMarker = 'instead of listing anything.';
const s = prompt.indexOf(startMarker);
const e = prompt.indexOf(endMarker);
if (s < 0 || e < 0 || e < s) { console.log('DISPLAY BLOCK NOT FOUND'); process.exit(1); }
const displayNew = [
  'Display in the 10 PM Breakdown: one Start Up Ops block from startup (game, todos_today, todos_tomorrow, proof_today). Round XP to whole numbers, drop the title if null. Lines, in this order:',
  '- Game line: title · Level · total XP · streak',
  '- Done today: 2 to 4 short bullets in plain words, from proof_today and from todos_today with done true. Drop any "— proof:" wording and commit hashes, and merge duplicates. Do not repeat the to-do list word for word.',
  '- Still open: todos_today with done false, or leave this line out if none',
  '- Tomorrow: every item in todos_tomorrow, or "Nothing planned for tomorrow" if the list is empty',
  'Keep the whole block under 8 lines. In /today, show only the short version below.',
  '#### Start Up Ops',
  '- Seller · Level 4 · 340 XP today · Streak 3',
  '- Today: pitched someone, shipped something',
  'If today_tasks is empty, use "Nothing logged yet today" as the second line instead of listing anything.'
].join('\n');
prompt = prompt.slice(0, s) + displayNew + prompt.slice(e + endMarker.length);

agent.parameters.options.systemMessage = prompt;
console.log('paused rule updated:', prompt.includes('Mood is paused for now'));
console.log('display updated:', prompt.includes('Done today: 2 to 4 short bullets'));

const payload = { name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings };
fs.writeFileSync(UPDATE, JSON.stringify(payload));
execSync(`curl -s -X PUT "https://bot.marizo.site/api/v1/workflows/${WF}" -H "X-N8N-API-KEY: ${KEY}" -H "Content-Type: application/json" --data-binary @"${UPDATE}" -o "${TMP}put_10pm_result.json"`);
const r = JSON.parse(fs.readFileSync(TMP + 'put_10pm_result.json', 'utf8'));
console.log('saved workflow:', r.id || r.message || 'unknown response');
