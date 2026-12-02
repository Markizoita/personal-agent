// Money update for the main bot (SQL: money_runway_sql.sql):
// - purchases are personal (essential / non-essential against the monthly budget) or business
// - a purchase can be logged on another day, and any purchase can be re-filed
// - Sunday bank balance -> burn rate and runway in the 10 PM breakdown under Finance
// Budget line names and amounts reach the bot at runtime from the database. Patches the live workflow. Safe to re-run.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';
const SB = 'https://hzwmypoifzazhekzbpos.supabase.co/rest/v1/rpc/';

const BUDGET_CODE = `const budget = $json.budget || [];
if (budget.length > 0) {
  block += 'BUDGET LINES (Personal, per month; pass the key as budget_line):\\n' + budget.map(b => '- ' + b.key + ': ' + b.label + ' $' + b.monthly + (b.hint ? ' (' + b.hint + ')' : '')).join('\\n') + '\\n\\n';
}
`;

const FINANCE_RULES = `Categories: every purchase is 'personal' or 'business' (business = anything for Mark's start-up or agency work: software, hosting, AI tools, business supplies). For a personal purchase, set budget_line to the key from BUDGET LINES in your input that it clearly belongs to (e.g. "12 gas" -> 'gas', "6.93 coffee" -> 'food'); leave budget_line empty for wants, treats and anything unplanned (e.g. "60 new game" -> empty). Never decide essential yourself: the tool works it out from the budget (on a line and that line still within its monthly amount = essential, anything else = non-essential). Only when Mark says so ("that was essential", "count it as non-essential") pass essential 'true' or 'false'.

Another day: when Mark says a purchase happened on another day ("forgot to log on the 25th", "yesterday"), pass date as YYYY-MM-DD (e.g. "forgot 9 coffee on the 25th" -> date '2026-11-25'). It is saved on that day and not counted in today's total; reply with "· for <for_date>" on its line. Never log it to today with a note.

Re-filing: "that was business", "that one was essential", "put the 40 under gas" -> get_recent_purchases, then confirm_pending_purchase with that id and the new category / budget_line / essential (it works on any purchase, not only Apple Pay ones).

Bank balance: when Mark gives his bank balance ("bank 4,820", or a bare number answering "Bank balance right now?") -> set_balance with the amount as written, then reply with the Runway and Burn lines from its money result (same wording as in the 10 PM Breakdown Finance section).`;

const swaps = [
  ['If get_pending_purchase returns nothing, or the message clearly describes a brand new purchase with its own stated amount, use log_purchases.',
   'If get_pending_purchase returns nothing, or the message clearly describes a brand new purchase with its own stated amount, use log_purchases.\n\n' + FINANCE_RULES],
  ['- <merchant>: **$<amount>** (<category>)   (one line per NEW purchase just logged)',
   '- <merchant>: **$<amount>** (<category>)   (one line per NEW purchase just logged; category is the label the tool returns, e.g. "essential · Gas", "non-essential", "business")\n- <budget.line>: $<budget.spent_this_month> of $<budget.monthly> this month   (only when the tool returned budget)'],
  ['3. #### Finance (itemized spending_items + spending_total - this is the only check-in that shows finance)',
   `3. #### Finance (this is the only check-in that shows finance): itemized spending_items as "<merchant>: $<amount> (<category>)" + spending_total, then these lines from money:
   - "Runway: ~<runway_weeks> wks (to <runway_until>) · balance ~$<balance.estimated_now>", or "Runway: send me your bank balance to start" when balance is null
   - "Burn: $<burn.per_week>/wk (personal $<burn.personal_per_week>, business $<burn.business_per_week>)"
   - "Budget: $<month.essential> of $<month.personal_budget> · non-essential $<month.non_essential> · business $<month.business> this month"
   - only when tracking_check is set: "Logged ~<tracking_check.logged_pct>% of what left the bank (<tracking_check.from>-<tracking_check.to>)"
   - when money.ask_balance is true, end the Finance section with "**Bank balance right now?**"`],
];

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const find = n => d.nodes.find(x => x.name === n);

  const lp = find('log_purchases');
  lp.parameters.url = SB + 'log_purchase_v3';
  lp.parameters.toolDescription = 'Logs a purchase/expense with its own stated amount. Returns the purchase as filed, its budget line status, and today\'s updated total and itemized list - no need to call anything else afterward for the Finance section.';
  lp.parameters.jsonBody = `={{ JSON.stringify({ p_amount: $fromAI('amount', 'the purchase amount in dollars', 'number'), p_merchant: $fromAI('merchant', 'where the purchase was made or what it was', 'string'), p_category: $fromAI('category', "'personal' or 'business'", 'string'), p_budget_line: $fromAI('budget_line', 'for personal: the BUDGET LINES key it belongs to, or empty for wants/unplanned; empty for business', 'string'), p_essential: $fromAI('essential', "only if Mark said so: 'true' or 'false', otherwise empty", 'string'), p_date: $fromAI('date', 'YYYY-MM-DD only if the purchase happened on another day, otherwise empty', 'string'), p_raw_message: $fromAI('raw_message', "Mark's message as written", 'string') }) }}`;

  const cp = find('confirm_pending_purchase');
  cp.parameters.url = SB + 'confirm_pending_purchase_v3';
  cp.parameters.toolDescription = 'Completes a pending Apple Pay purchase once you know what it was, or re-files any purchase by id (category, budget line, essential). Do NOT pass amount. Returns the purchase as filed and today\'s total and itemized list.';
  cp.parameters.jsonBody = `={{ JSON.stringify({ p_id: $fromAI('id', 'the purchase id, from get_pending_purchase or get_recent_purchases', 'number'), p_merchant: $fromAI('merchant', 'what it was, or empty to keep it', 'string'), p_category: $fromAI('category', "'personal' or 'business'", 'string'), p_budget_line: $fromAI('budget_line', 'for personal: the BUDGET LINES key it belongs to, or empty', 'string'), p_essential: $fromAI('essential', "only if Mark said so: 'true' or 'false', otherwise empty", 'string') }) }}`;

  const rp = find('get_recent_purchases');
  rp.parameters.url = rp.parameters.url.replace('select=id,amount,merchant,category,created_at,confirmed', 'select=id,amount,merchant,category,budget_line,essential,created_at,confirmed');

  const template = find('set_learned_total');
  const node = JSON.parse(JSON.stringify(template));
  Object.assign(node, { name: 'set_balance', id: 'mr000001-0001-4000-8000-000000000001', position: [template.position[0] + 480, template.position[1] + 320] });
  Object.assign(node.parameters, { toolDescription: "Saves Mark's current bank balance. Returns money: runway, burn rate and budget.", url: SB + 'set_balance',
    jsonBody: `={{ JSON.stringify({ p_amount: $fromAI('amount', 'the balance exactly as Mark wrote it', 'string') }) }}` });
  d.nodes = d.nodes.filter(n => n.name !== 'set_balance');
  d.nodes.push(node);
  d.connections.set_balance = { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] };

  const ctx = find('Build Normal Reply Context');
  if (!ctx.parameters.jsCode.includes('BUDGET LINES')) {
    const at = ctx.parameters.jsCode.indexOf('const timer =');
    if (at < 0) throw new Error('timer line not found in context code');
    ctx.parameters.jsCode = ctx.parameters.jsCode.slice(0, at) + BUDGET_CODE + ctx.parameters.jsCode.slice(at);
  }

  const agent = find('AI Agent');
  let p = agent.parameters.options.systemMessage;
  for (const [a, b] of swaps) {
    if (p.includes(b)) continue; // already applied
    if (!p.includes(a)) throw new Error('prompt text not found: ' + a.slice(0, 80));
    p = p.split(a).join(b);
  }
  agent.parameters.options.systemMessage = p;

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  const s = n => saved.nodes.find(x => x.name === n);
  console.log('active:', saved.active, '| set_balance:', !!(s('set_balance') && saved.connections.set_balance));
  console.log('urls:', s('log_purchases').parameters.url.split('/').pop(), s('confirm_pending_purchase').parameters.url.split('/').pop());
  console.log('context has budget:', s('Build Normal Reply Context').parameters.jsCode.includes('BUDGET LINES'), '| prompt length:', s('AI Agent').parameters.options.systemMessage.length);
})().catch(e => { console.error(e.message); process.exit(1); });
