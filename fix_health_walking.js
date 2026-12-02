// Health update for the main bot (SQL: health_checks_sql.sql):
// - food is no longer tracked (logging, check-ins, daily form)
// - walking is logged per walk; reminders (walks now, injections later) come from the 5-minute poll and are answered z / x
// - tools log_check and manage_check (doses, on/off, reminder time, stats)
// Item names and doses live only in the database. Patches the live workflow in place. Safe to re-run.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';
const SB = 'https://hzwmypoifzazhekzbpos.supabase.co/rest/v1/rpc/';

const FORMAT_PING = `const items = $json.items || [];
const lines = items.map(it => {
  if (it.kind === 'walk') {
    const miles = Number(it.walked_miles) || 0;
    const soFar = miles > 0 ? ' · ' + miles.toFixed(1) + ' / 2 mi so far' : '';
    return '🚶 *' + it.title + '*' + soFar + ': done? z / x' + (it.follow_up ? '' : ' (add miles: "z 1.5")');
  }
  const dose = it.dose ? ' · ' + it.dose : '';
  return it.follow_up
    ? '💉 *' + it.title + '*' + dose + ': did you do it? z / x'
    : '💉 *' + it.title + '*' + dose + ': time for it. Done? z / x';
});
return [{ json: { text: lines.join('\\n') } }];`;

const SECTION = `## Walking and injection reminders (z / x checklist)
Reminders arrive on their own and show in your earlier messages as "🚶 Morning walk: done? z / x" or "💉 <name> · <dose>: done? z / x". The names, times and doses come from the database; you never need to know them in advance.
- Answering a reminder: when the newest reminder in history is a 🚶 or 💉 one and Mark replies "z"/"done"/"yes" or "x"/"no", optionally with miles ("z 1.5"), call log_check ONCE with p_item empty (the tool knows which reminder he is answering), p_status 'done' or 'skipped', and p_miles if he gave miles. E.g. after "🚶 *Evening walk* · 1.0 / 2 mi so far: done? z / x", "z 1" -> log_check(p_item '', p_status 'done', p_miles '1'), reply "🚶 Evening walk ✅ · today **2.0 / 2 mi**".
- A walk logged with no miles counts as 1 mile (assumed_miles true): add "(logged 1 mi, tell me if it was more)".
- Every number is a NEW walk that adds to the day, never a replacement: 1.5 in the morning then "did 2 miles" at 2 PM = 3.5 mi.
- Deleting a walk ("delete that walk", "remove the 2 miles", "that was wrong") -> log_check(p_item 'walk', p_status 'remove', p_miles only if he named the miles), reply "🚶 Removed <removed_miles> mi · today **<walking.miles> / 2 mi**". To fix a wrong number, remove it and log the right one (two calls). Undoing an injection ("undo ghk") -> p_status 'remove' with its name.
- Naming an injection ("did my <name>", "x <name> this week", "took <name> at 9") -> log_check with p_item exactly as he wrote the name, p_at in 24-hour HH:MM only if he gave a time. Reply "💉 <check> ✅ · <stats.dose> · streak <stats.streak>" (leave the dose out if null; ❌ for skipped). If already is true, say it was already marked.
- Doses: a dose stays exactly as set until Mark changes it. Never suggest, question or comment on a dose. "<name> dose 2.5mg" -> manage_check(p_item '<name>', p_action 'set_dose', p_value '2.5mg'), reply "💉 <name>: 2.5mg from today". "delete the <name> dose" -> p_action 'remove_dose'.
- When Mark means the whole group by its group name, not one item ("start them", "stop the injection reminders") -> manage_check(p_item 'all', p_action 'on' or 'off'). "move the <name> reminder to 9pm" -> p_action 'set_time', p_value '21:00'.
- "<group name> stats" / "how am I doing on <name>" -> manage_check p_action 'status' (p_item 'all' for the group). Show each item: dose (since dose_since), streak, done_last_30_days, missed days, weeks_on, then the dose history as one line ("1mg Dec 7 → 2mg Dec 21").
- A ok:false answer: tell Mark the error in plain words and ask, never guess.`;

const swaps = [
  ['Your job: Health (sleep, food, gym)', 'Your job: Health (sleep, walking, gym, injections)'],
  ['(e.g. "- No new food since 2" under #### Health,', '(e.g. "- Gym: not yet" under #### Health,'],
  ['(a dollar amount, a food/drink mentioned, "slept"/hours, "gym"/a workout,', '(a dollar amount, "slept"/hours, miles walked, "gym"/a workout,'],
  ['- Food (any meal/snack, e.g. "eggs and toast", "chicken bowl") -> upsert_daily_log with p_food_item (combine multiple foods mentioned in one message into one p_food_item string - call upsert_daily_log only once per message even if several foods are mentioned).',
   '- Walking ("walked 1 mile at 8am", "another mile", "did 1.5 mi") -> log_check with p_item \'walk\', p_status \'done\', p_miles as said, and p_at in 24-hour HH:MM only if he gave a time (e.g. "walked 1 mile at 8am" -> p_miles \'1\', p_at \'08:00\'). Every walk adds to the day.\n- Food is NOT tracked anymore: if Mark mentions what he ate ("oatmeal", "chicken bowl"), don\'t log it, ask about it or mention it. Food with a price ("14 chipotle") is still a purchase.'],
  ['If a message has BOTH health/mood/startup content AND a new purchase, call upsert_daily_log once AND log_purchases once (two calls, not more)',
   'If a message has BOTH health/mood/startup content AND a new purchase (or a walk), call each tool once (two calls, not more)'],
  ['- Food: <food items, comma separated>   (only if just changed)', '- Walking: **<walking.miles> / 2 mi**   (only if a walk was just logged)'],
  ['- 8 AM: ask "sleep last night? · breakfast?" unless both already logged (then state them instead).', '- 8 AM: ask "sleep last night?" unless already logged (then state it instead).'],
  ['- 2 PM: ask "food since 8?" unless already answered since 8am. Learned:', '- 2 PM: no Health question (food is not tracked; walks have their own reminders). Learned:'],
  ['- 5 PM: same shape as 2 PM, "food since 2?". Learned:', '- 5 PM: same shape as 2 PM, no Health question. Learned:'],
  ['ask only for whichever of these is still missing - food since 5 PM, gym ✅/⬜,', 'ask only for whichever of these is still missing - gym ✅/⬜,'],
  ['2. #### Health (sleep, food list, gym)', '2. #### Health (sleep; walking as "<walking.miles> / 2 mi"; gym; then one line per entry in injections as "💉 <title> <dose>: ✅/❌/⬜", leaving the injection lines out when injections is empty)'],
  ['Health: sleep last night? · breakfast?', 'Health: sleep last night?'],
  ['#### 2 PM check-in\nHealth: food since 8?', '#### 2 PM check-in\nLearned: anything read or listened to since this morning?'],
  ['Replying to a schedule check: if the message is short/ambiguous (a bare number, "x", "done", "yes", or similar) and could plausibly be answering a schedule check, call get_schedule_clarification FIRST.',
   'Replying to a schedule check: if the message is short/ambiguous (a bare number, "x", "done", "yes", or similar) and could plausibly be answering a schedule check, call get_schedule_clarification FIRST. Exception: when the newest ping in history is a 🚶 walk or 💉 injection reminder, the z / x is for that reminder (log_check, see Walking and injection reminders), not the schedule.'],
];

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const find = n => d.nodes.find(x => x.name === n);

  // 1. Daily log tool: never sends food again (the SQL still accepts the parameter, so it gets an empty string).
  const up = find('upsert_daily_log');
  up.parameters.jsonBody = up.parameters.jsonBody.replace(/p_food_item: \$fromAI\('food_item', '[^']*', 'string'\)/, "p_food_item: ''");
  if (up.parameters.jsonBody.includes("$fromAI('food_item'")) throw new Error('food param not removed');
  up.parameters.toolDescription = up.parameters.toolDescription.replace('Health/Mood/Start-Up fields', 'sleep, gym, mood and Start-Up fields (not walks, not food)');
  find('get_daily_form').parameters.toolDescription = "Gets the full daily form for a date: health (sleep, walking miles, gym, injections), finance totals, start-up, wake result/streak, schedule items, tiktok minutes. Call this to check what's already logged before asking in a scheduled check-in, or to answer /today and /form.";

  // 2. Tools.
  const template = find('set_learned_total');
  const tools = [
    { name: 'log_check', id: 'hc000001-0001-4000-8000-000000000001',
      desc: 'Marks a walk or injection reminder done/skipped (z / x), logs a walk with its miles, or removes a walk / undoes an injection. Returns the day\'s walking total, or the injection\'s dose and streak.',
      body: `={{ JSON.stringify({ p_item: $fromAI('item', "'walk' for walking, the injection name as Mark wrote it, or empty when answering the latest reminder", 'string'), p_status: $fromAI('status', "'done', 'skipped', or 'remove' to delete a walk / undo an injection", 'string'), p_miles: $fromAI('miles', 'miles walked as a number, or empty', 'string'), p_at: $fromAI('at', 'time it happened in 24-hour HH:MM, only if Mark said one, otherwise empty', 'string') }) }}` },
    { name: 'manage_check', id: 'hc000001-0001-4000-8000-000000000002',
      desc: 'Injection doses, on/off, reminder time and stats. Actions: set_dose, remove_dose, on, off, set_time, status.',
      body: `={{ JSON.stringify({ p_item: $fromAI('item', "the injection name as Mark wrote it, or 'all'", 'string'), p_action: $fromAI('action', 'set_dose, remove_dose, on, off, set_time or status', 'string'), p_value: $fromAI('value', "the dose exactly as Mark wrote it (e.g. '2.5mg') for set_dose, a 24-hour HH:MM for set_time, otherwise empty", 'string') }) }}` },
  ];
  tools.forEach((t, i) => {
    const node = JSON.parse(JSON.stringify(template));
    Object.assign(node, { name: t.name, id: t.id, position: [template.position[0] + 160 * (i + 1), template.position[1] + 320] });
    Object.assign(node.parameters, { toolDescription: t.desc, url: SB + t.name, jsonBody: t.body });
    d.nodes = d.nodes.filter(n => n.name !== t.name);
    d.nodes.push(node);
    d.connections[t.name] = { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] };
  });

  // 3. Reminder branch on the 5-minute poll: copies of the schedule ping nodes.
  const chain = [
    ['Check Due Pings', 'Get Due Checks', 'hc000002-0001-4000-8000-000000000001'],
    ['Has Due Pings?', 'Has Due Checks?', 'hc000002-0001-4000-8000-000000000002'],
    ['Format Schedule Ping', 'Format Check Ping', 'hc000002-0001-4000-8000-000000000003'],
    ['Send Schedule Ping', 'Send Check Ping', 'hc000002-0001-4000-8000-000000000004'],
    ['Save Schedule Ping Turn', 'Save Check Ping Turn', 'hc000002-0001-4000-8000-000000000005'],
  ];
  chain.forEach(([src, name, id]) => {
    const node = JSON.parse(JSON.stringify(find(src)));
    Object.assign(node, { name, id, position: [node.position[0], node.position[1] + 200] });
    d.nodes = d.nodes.filter(n => n.name !== name);
    d.nodes.push(node);
  });
  find('Get Due Checks').parameters.url = SB + 'get_due_checks';
  find('Format Check Ping').parameters.jsCode = FORMAT_PING;
  const save = find('Save Check Ping Turn');
  save.parameters.jsonBody = save.parameters.jsonBody.replace("$('Format Schedule Ping')", "$('Format Check Ping')");
  if (!save.parameters.jsonBody.includes("$('Format Check Ping')")) throw new Error('save turn reference not updated');
  for (let i = 0; i < chain.length - 1; i++) {
    d.connections[chain[i][1]] = { main: [[{ node: chain[i + 1][1], type: 'main', index: 0 }]] };
  }
  d.connections['Has Due Checks?'] = { main: [[{ node: 'Format Check Ping', type: 'main', index: 0 }], []] };
  delete d.connections['Save Check Ping Turn'];
  const poll = d.connections['Schedule Poll'].main[0];
  if (!poll.some(c => c.node === 'Get Due Checks')) poll.push({ node: 'Get Due Checks', type: 'main', index: 0 });

  // 4. Prompt.
  const agent = find('AI Agent');
  let p = agent.parameters.options.systemMessage;
  for (const [a, b] of swaps) {
    if (p.includes(b) && !p.includes(a)) continue; // already applied
    if (!p.includes(a)) throw new Error('prompt text not found: ' + a.slice(0, 80));
    p = p.split(a).join(b);
  }
  const at = p.indexOf('## Walking and injection reminders');
  if (at >= 0) {
    const end = p.indexOf('\n## ', at + 5);
    p = p.slice(0, at) + (end >= 0 ? p.slice(end + 1) : '');
  }
  const before = p.indexOf('## Learning from mix-ups');
  if (before < 0) throw new Error('lessons heading not found');
  p = p.slice(0, before) + SECTION + '\n\n' + p.slice(before);
  if (/food since|breakfast|p_food_item/.test(p)) throw new Error('food still in prompt: ' + p.match(/.{40}(food since|breakfast|p_food_item).{40}/)[0]);
  agent.parameters.options.systemMessage = p;

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  const s = n => saved.nodes.find(x => x.name === n);
  console.log('active:', saved.active, '| tools:', tools.every(t => s(t.name) && saved.connections[t.name]));
  console.log('poll branch:', saved.connections['Schedule Poll'].main[0].map(c => c.node).join(', '));
  console.log('prompt has section:', s('AI Agent').parameters.options.systemMessage.includes('## Walking and injection reminders'), '| length:', s('AI Agent').parameters.options.systemMessage.length);
})().catch(e => { console.error(e.message); process.exit(1); });
