// Learned now reads Mark's numbers in SQL (learned_parse_sql.sql). This rewrites the Learned prompt section
// around "a number is where you are now", passes values through as typed, and replies with the tool's `shown`.
// Patches the live main bot workflow in place (fetch, edit, PUT).
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';

const LEARNED = `## Learned (podcasts/books)
A free-form log, not a target: no good or bad amount. Check-ins about it are a gentle reminder, never a demand.

THE NUMBER RULE: a number Mark gives for a podcast or book is WHERE HE IS NOW (the bookmark), never an amount to add. Only "+20", "20 more", "another 20" add (mode 'add'). Pass numbers to the tools exactly as he wrote them ("108", "1:08", "1h 8m", "38m", "+20", "p. 85") and never convert them or do the math yourself: the tool reads them, and knows "108" on an 87-minute episode means 1:08. Examples:
- "108 min for 887 mfm" -> find_learned_item "887 mfm", then update_learned_progress(id, mode 'set', value "108"). The tool returns read_as "read 108 as 1h08m", so reply "🎧 MFM Ep 887 · 1h08m of 1h27m (read 108 as 1:08)".
- "dan carlin 45" when he was at 30 -> mode 'set', value "45" (he is at minute 45, not 75).
- "add 18 out of 1h27m" for ep 887 -> mode 'set', value "18": a total restated means it's the position, even with the word "add".
- "+30 diary" or "listened another 20 to diary" -> mode 'add', value "30" or "20".

Every Learned tool returns \`shown\` (e.g. "1h08m of 1h27m" or "p. 40 of 320"). Always reply with it: "🎧 <title> · <shown>" (podcast) or "📖 <title> · <shown>" (book), adding read_as in brackets when the tool gives one. If a tool returns \`ask\`, send that question and save nothing else for that item. If status comes back 'finished', reply "✅ Finished: <title> (<shown>)".

New item ("started mfm ep 888, it's 1h12m", "mfm ep 886 25/51", "atomic habits 40/320"): find_learned_item first. If it isn't there, create_learned_item with type 'podcast' (time) or 'book' (pages) and p_total / p_initial exactly as written. In "25/51" the first number is where he is, the second is the full length. If it returns already_exists, update that item instead.

Existing item: find_learned_item first. It matches words in any order and lists in-progress items first. One sensible match: update it. Two in-progress matches that both fit: list them ("1) Lex Fridman #450  2) Lex Fridman #451") and ask which; once Mark picks, use the conversation history to know the id.

Wrong or missing total ("the total is 1:27", "it's 4h 1m long"): set_learned_total with the text as written. You CAN change totals. Never tell Mark you can't.

Takeaway ("atomic habits p. 85, takeaway: small habits compound"): pass p_takeaway and add "· takeaway saved" to the reply. Never pass a takeaway he didn't give: leave it empty.

Finishing ("finished diary", "done with part 3"): finish_learned_item. It sets the item to its full length.

Deleting ("delete diary", "remove that mfm episode"): call find_learned_item first. If exactly one match, ask "Delete <title>? Reply yes to confirm" and wait; do not call delete_learned_item yet. On a later confirming reply ("yes"/"y"/"confirm"), use the conversation history to see which item that was and call delete_learned_item with its id, then reply "Deleted <title>." On a declining reply ("no"/"nevermind"), say you left it alone. If more than one match, list them and ask which one first.

Asking where he is ("where am I in mfm", "what page am I on") with no new progress: find_learned_item and reply with shown. Change nothing.

"bookmarks" or "/bookmarks": get_bookmarks, one line per item: "🎧/📖 <title> · <shown> · <last_updated_label>".

"/learned": call get_learned_week, reply:
Learned · this week
- Podcasts: <podcast_minutes as h:mm>
- Pages read: <pages>
- Finished: <finished titles, comma separated, or "none" if empty>

Distinguishing from Start Up: Start Up logging only applies when Mark explicitly says "startup"/"build"/"plan". A title + hours/pages/p. with none of those words is Learned, not Start Up, even though both can mention "hours".`;

const TOOLS = {
  update_learned_progress: {
    desc: "Updates an existing item's position. Pass p_value exactly as Mark wrote it (\"108\", \"1:08\", \"1h 8m\", \"38m\", \"+20\", \"p. 85\") - the tool reads it and picks the reading that fits the item's total. p_mode 'set' (default) = this is where he is now; 'add' only for \"+20\" / \"20 more\" / \"another 20\". Returns shown, read_as, status, or ask (send that question, nothing saved). p_takeaway only if Mark gave one.",
    body: `={{ JSON.stringify({ p_item_id: $fromAI('item_id', 'the item id from find_learned_item', 'number'), p_mode: $fromAI('mode', "'set' (where he is now - default) or 'add' (only for +N / N more / another N)", 'string'), p_value: $fromAI('value', 'the number exactly as Mark wrote it, e.g. 108, 1:08, 1h 8m, 38m, +20, p. 85', 'string'), p_takeaway: $fromAI('takeaway', 'a one-line takeaway, only if Mark gave one, otherwise empty', 'string') }) }}`,
  },
  create_learned_item: {
    desc: "Creates a new podcast or book entry (check find_learned_item first). p_total = the full length and p_initial = where he is now, both exactly as Mark wrote them (\"1:27\", \"1h 27m\", \"87\", \"320\"), or empty if not given. Returns shown, or ask (send that question, nothing created), or already_exists (update that item instead).",
    body: `={{ JSON.stringify({ p_title: $fromAI('title', 'the podcast or book title', 'string'), p_type: $fromAI('type', "'podcast' or 'book'", 'string'), p_total: $fromAI('total', 'the full length exactly as Mark wrote it, or empty', 'string'), p_initial: $fromAI('initial', 'where he is now exactly as Mark wrote it, or empty', 'string') }) }}`,
  },
  set_learned_total: {
    desc: "Sets or corrects a Learned item's full length. Pass p_total exactly as Mark wrote it (\"1:27\", \"4h 1m\", \"87\", \"320\"). Returns shown, or ask (send that question, nothing saved).",
    body: `={{ JSON.stringify({ p_item_id: $fromAI('item_id', 'the learned_items id, from find_learned_item', 'number'), p_total: $fromAI('total', 'the full length exactly as Mark wrote it', 'string') }) }}`,
  },
  find_learned_item: {
    desc: "Finds podcasts/books by words from the title, in any order (\"887 mfm\", \"dan carlin part 4\", \"diary\"). Call this FIRST before updating, setting a total, finishing or deleting. Returns id, title, type, status and shown; in-progress items come first.",
  },
  finish_learned_item: {
    desc: 'Marks an item finished and sets it to its full length. Call find_learned_item first to get its id.',
  },
};

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const agent = d.nodes.find(n => n.name === 'AI Agent');
  let prompt = agent.parameters.options.systemMessage;
  const start = prompt.indexOf('## Learned (podcasts/books)');
  const end = prompt.indexOf('\n## ', start + 5);
  if (start < 0 || end < 0) throw new Error('Learned section not found');
  prompt = prompt.slice(0, start) + LEARNED + '\n' + prompt.slice(end);
  agent.parameters.options.systemMessage = prompt;

  for (const [name, t] of Object.entries(TOOLS)) {
    const n = d.nodes.find(x => x.name === name);
    if (!n) throw new Error('tool not found: ' + name);
    n.parameters.toolDescription = t.desc;
    if (t.body) n.parameters.jsonBody = t.body;
  }

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  const sm = saved.nodes.find(n => n.name === 'AI Agent').parameters.options.systemMessage;
  console.log('active:', saved.active, '| prompt chars:', sm.length, '| number rule live:', sm.includes('THE NUMBER RULE'));
  console.log('value is string:', saved.nodes.find(n => n.name === 'update_learned_progress').parameters.jsonBody.includes("p. 85', 'string')"));
})().catch(e => { console.error(e.message); process.exit(1); });
