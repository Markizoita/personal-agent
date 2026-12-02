// Timer assistant (plans/timer-assistant.md, step 2). Patches the live main bot (fetch, edit, PUT).
// * Replaces the silent "Check Startup Break" node (it restarted the timer by itself) with a watcher on the
//   5-minute Schedule Poll: get_timer_watch() -> only when something looks off, Haiku decides whether to send a
//   short, human check-in -> Telegram -> log_timer_checkin() (cooldown log + the bot's conversation memory).
// * Gives the Sonnet bot timer tools back: timer_status, start_timer, stop_timer, fix_timer_session, add_timer_session.
// * The bot's context gets a WORK TIMER RIGHT NOW line (from get_chat_context) so fixes need no lookup first.
// Nothing here starts or stops the timer by itself. Safe to re-run: it removes its own nodes first.
// No secrets in this file: the Telegram URL and chat id are copied from the existing "Send Schedule Ping" node.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';
const SB_URL = 'https://hzwmypoifzazhekzbpos.supabase.co';

const WATCH_NODES = ['Get Timer Watch', 'Timer Check-in Due?', 'Build Timer Watch Context', 'Timer Watch Agent',
  'Timer Watch Model', 'Parse Timer Check-in', 'Send Timer Check-in?', 'Send Timer Check-in', 'Log Timer Check-in'];
const TOOL_NODES = ['timer_status', 'start_timer', 'stop_timer', 'fix_timer_session', 'add_timer_session'];
const OLD_NODES = ['Check Startup Break'];

// ---------------------------------------------------------------- Haiku: should I say something?
// Each rule sits inside the example it changes (lesson 10).
const WATCH_PROMPT = `You are Mark's work-timer assistant on Telegram. A cheap watcher noticed something that MIGHT be off with his Start Up Ops work timer and woke you. Decide whether it's worth saying something right now, and if so write the message, the way a thoughtful human assistant would text him.

You never change the timer yourself and never say you did. If Mark replies (e.g. "I left at 3:30, back now"), the main assistant fixes the times then, so it's fine to say "just tell me when you stopped".

You get the current date and time, the flagged reasons, and facts: the timer (running session, today's sessions, any break), the last Claude Code activity, today's schedule, recent check-ins and recent chat.

How to handle each reason (each example shows the tone; use the real times from the facts, 12-hour like 3:48pm):
- break_over: "Hey, your break ended about 40 min ago and the timer's still off. You back, or still out?" - but if recent_chat shows Mark said he's out until a time that hasn't come yet ("errands, back at 6"), stay quiet.
- long_stretch: "You've been going since 9:30, about 3.5h straight. Still on it, or did you step away at some point? Just tell me when and I'll fix the time." - a gentle check that the hours are real, never a lecture about rest.
- claude_idle: "Timer's still running on Automation agency, but I haven't seen Claude Code activity since 10:58. Still working, just outside Claude?" - this is a weak hint (lots of his work happens outside Claude Code), so if it's the ONLY reason and the session is under 3h, stay quiet.
- late_timer: "It's 11:20 and the timer's been on since 4:50pm. Still working, or did you stop earlier? Tell me when and I'll fix it." - always worth sending.
- no_start: "Morning! You're usually going by 9. Starting soon, or a slow day?" - but if schedule_today has something he's at right now (class, appointment, work shift), stay quiet.
- unsubmitted: "You logged 6.5h today but haven't submitted yet. Want to wrap it up before bed?" - one gentle nudge.
- day_open (it's after midnight and the day isn't submitted): "Still going? If I don't hear from you, I'll submit Tuesday for you around 4 AM - or you can do it yourself in the app." - one short question, written as a person would. If he's still working with the timer off, his reply "I'm still working, started at 1" gets the time fixed by the main assistant.
- wrapup_report (the automatic wrap-up already ran): "Morning! I wrapped up Tuesday for you: 12h 20m, a Win. Tell me if anything's off." - ALWAYS send this one, never stay quiet; use the real day, hours and result from the reason, and for an add-on say "added the extra work to Tuesday" instead.
- untimed_work (Claude Code was busy with no timer running): "Saw Claude Code activity on Personal agent from about 8:10 to 9:40pm with the timer off. Want me to add that as work time, or was that Claude running on its own?" - ask once, plainly. If recent_chat shows he's out (a walk, errands) the answer is probably "Claude alone", so still ask, never assume. Never write that you added anything.
- Several reasons at once: write ONE message covering the most important one or two, e.g. "It's 11:30 and the timer's been on since 4:50pm, 6.7h straight. Still at it, or did you stop at some point?"
- If recent_checkins already asked basically the same thing and Mark hasn't answered in recent_chat, stay quiet - don't nag.

Style: one or two short sentences, casual, first person, like a person texting. No headers, no lists, no bold, at most one emoji. Never invent times or numbers that aren't in the facts.

Answer with ONLY a JSON object, nothing before or after it:
{"send": true, "text": "Hey, your break ended about 40 min ago and the timer's still off. You back, or still out?"}
or, to stay quiet:
{"send": false, "text": ""}`;

const BUILD_WATCH_CONTEXT = `const w = $json;
const now = $now.setZone('America/New_York');
const reasons = (w.reasons || []).map(r => '- ' + String(r.key).split(':')[0] + ': ' + r.what).join('\\n');
const context = 'Right now: ' + now.toFormat('cccc LLL d, yyyy, h:mm a') + ' (America/New_York).\\n\\n' +
  'FLAGGED BY THE WATCHER:\\n' + reasons + '\\n\\nFACTS:\\n' + JSON.stringify(w.facts || {}, null, 1);
return [{ json: { context, reasons: w.reasons || [], facts: w.facts || {} } }];`;

const PARSE_CHECKIN = `const raw = String($json.output || '');
let send = false, text = '';
try {
  const m = raw.match(/\\{[\\s\\S]*\\}/);
  const o = JSON.parse(m ? m[0] : raw);
  send = o.send === true || o.send === 'true';
  text = String(o.text || '').trim();
} catch (e) { send = false; }
if (!text) send = false;
const w = $('Build Timer Watch Context').first().json;
return [{ json: { send, text, reasons: w.reasons, facts: w.facts, raw } }];`;

// ---------------------------------------------------------------- the Sonnet bot's timer instructions
const STARTUP_OLD_START = 'Read-only from here - no buttons, no commands, nothing for you to log. Start/Stop, to-dos and proof all happen on the separate dashboard web app now, not Telegram.';
const STARTUP_OLD_FULL = STARTUP_OLD_START + " Your only job is a short automatic summary, using what's already in get_daily_form's `startup` field (game, today_tasks) - never call a separate tool for this, never ask about it, never treat any message as input for it.";
const TIMER_MARK = '### Work timer (you can fix it)';
const STARTUP_NEW = `To-dos and proof happen on the separate dashboard web app, not Telegram - never log those from here. For the summary, use what's already in get_daily_form's \`startup\` field (game, today_tasks) - never call a separate tool for it.

${TIMER_MARK}
Mark's logged hours go wrong when life interrupts (a break that turns into errands, a timer he forgot to stop), and a separate timer assistant checks in about it ("break ended 40 min ago, you back?"). When Mark replies or tells you about his times, fix them with the timer tools. Every message you get has a WORK TIMER RIGHT NOW line (running session, today's and yesterday's sessions with their #ids, any break) - read ids and times from it; call timer_status only if that line isn't enough. Times you pass are America/New_York as 'YYYY-MM-DD HH:MM', worked out from today's date and the current time above. At most 2 timer calls per message.
- Timer is ON and Mark says "I stopped at 7" / "forgot to stop, I left at 3:30" -> stop_timer with at = that time. Reply: "Done: stopped at 3:30pm. Today: 6h 10m."
- Timer is OFF (it stopped for a break) and Mark says "I left at 3:30, back now" -> fix_timer_session on the latest session id from the timer line with stop = 3:30, then start_timer with no time. Reply: "Done: your Automation agency session now ends at 3:30pm, and the timer's running again from 5:12pm. Today: 6h 40m."
- Timer is ON since before he left and Mark says "I left at 3:30, back now" -> stop_timer at 3:30, then start_timer with no time.
- "Started at 9, not 9:30" / "that last one was Automation agency" -> fix_timer_session with that session's id and only what changes (start, stop or project).
- "Back" / "starting now" / "start automation agency" / "I started at 5" -> start_timer (project only if he names one, at only if he gives a time).
- "What's my timer at" / "how long today" -> answer from the timer line, no tool call.
- A tool answers ok false (overlap, a time in the future, stop before start) -> nothing changed. Tell Mark the reason in plain words and ask what he meant; never retry with a guessed time.
- A check-in asked whether to add Claude Code activity (the UNTIMED CLAUDE ACTIVITY line in the message lists those stretches) as work time: Mark says yes / add it -> add_timer_session with the project and the start/stop shown on that line (or the times he corrects it to). Reply: "Added: Personal agent 8:10-9:40pm (1h 30m). Today: 6h 10m." He says no / that was Claude alone / he was out -> add nothing, reply "Okay, left it out." Never add a session he didn't say yes to.
- A check-in question is not an instruction: never start, stop or change the timer unless Mark's own message asks for it or says when he stopped or started.
After a change, always confirm with the real times from the tool result and today's total (today_minutes or day_minutes, written as Xh Ym).`;

const TIMER_CONTEXT_CODE = `const timer = $json.timer || null;
if (timer) {
  const hm = m => { m = Math.round(Number(m) || 0); return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; };
  const ses = x => '#' + x.id + ' ' + x.project + ' ' + x.start + '-' + x.stop + ' (' + hm(x.minutes) + ')';
  let line = 'WORK TIMER RIGHT NOW: ' + (timer.running ? 'ON since ' + timer.running.start + ' (' + timer.running.project + ', session #' + timer.running.id + ')' : 'OFF');
  if (timer.break) line += '. Break started ' + timer.break.started + ', ' + (timer.break.over ? 'ended ' : 'ends ') + timer.break.ends;
  line += '. Today: ' + hm(timer.today_minutes) + ((timer.today_sessions || []).length ? ', sessions ' + timer.today_sessions.map(ses).join(', ') : ', no sessions yet');
  if ((timer.yesterday_sessions || []).length) line += '. Yesterday: ' + timer.yesterday_sessions.map(ses).join(', ');
  block += line + '\\n\\n';
}
const untimed = $json.untimed || [];
if (untimed.length) {
  block += 'UNTIMED CLAUDE ACTIVITY TODAY (no timer was running; only add it as work time if Mark says yes): ' + untimed.map(u => u.start + '-' + u.end + ' ' + u.project + ' (start ' + u.start_at + ', stop ' + u.end_at + ')').join('; ') + '\\n\\n';
}
`;

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  if (!d.nodes) throw new Error('fetch failed: ' + JSON.stringify(d).slice(0, 200));
  const g = n => d.nodes.find(x => x.name === n);

  // reuse existing pieces (no secrets in this file)
  const ping = g('Send Schedule Ping');
  const pingTurn = g('Save Schedule Ping Turn');
  const wakeModel = g('Wake Anthropic Chat Model');
  const toolTpl = g('check_schedule_item');
  const ifTpl = g('Has Due Pings?');
  if (!ping || !pingTurn || !wakeModel || !toolTpl || !ifTpl || !g('Schedule Poll') || !g('AI Agent')) throw new Error('template node missing');
  const chatId = (ping.parameters.jsonBody.match(/chat_id:\s*'(\d+)'/) || [])[1];
  if (!chatId) throw new Error('chat id not found in Send Schedule Ping');
  const sbCred = pingTurn.credentials;

  // remove old + our own nodes (re-run safe)
  const drop = new Set([...WATCH_NODES, ...TOOL_NODES, ...OLD_NODES]);
  d.nodes = d.nodes.filter(n => !drop.has(n.name));
  for (const k of Object.keys(d.connections)) {
    if (drop.has(k)) { delete d.connections[k]; continue; }
    for (const type of Object.keys(d.connections[k])) {
      d.connections[k][type] = d.connections[k][type].map(outs => (outs || []).filter(c => !drop.has(c.node)));
    }
  }

  const rpc = (id, name, fn, body, pos) => ({
    parameters: {
      method: 'POST', url: SB_URL + '/rest/v1/rpc/' + fn,
      authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
      sendHeaders: true, headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
      sendBody: true, specifyBody: 'json', jsonBody: body, options: {}
    },
    type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: pos, id, name,
    credentials: sbCred, retryOnFail: true, maxTries: 3, waitBetweenTries: 2000
  });
  const ifNode = (id, name, expr, pos) => ({
    parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 1 },
      conditions: [{ id: 'cond1', leftValue: expr, rightValue: '={{ 1 }}', operator: { type: 'number', operation: 'equals' } }],
      combinator: 'and' }, options: {} },
    type: ifTpl.type, typeVersion: ifTpl.typeVersion, position: pos, id, name
  });
  const code = (id, name, js, pos) => ({ parameters: { jsCode: js }, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos, id, name });

  const X = 288, Y = 3150;
  d.nodes.push(
    rpc('tw000002-0001-4000-8000-000000000001', 'Get Timer Watch', 'get_timer_watch', '{}', [X, Y]),
    ifNode('tw000002-0001-4000-8000-000000000002', 'Timer Check-in Due?', '={{ $json.flag === true ? 1 : 0 }}', [X + 220, Y]),
    code('tw000002-0001-4000-8000-000000000003', 'Build Timer Watch Context', BUILD_WATCH_CONTEXT, [X + 440, Y]),
    {
      parameters: { promptType: 'define', text: '={{ $json.context }}', options: { systemMessage: WATCH_PROMPT, maxIterations: 2 } },
      type: '@n8n/n8n-nodes-langchain.agent', typeVersion: 1.9, position: [X + 660, Y],
      id: 'tw000002-0001-4000-8000-000000000004', name: 'Timer Watch Agent'
    },
    { ...JSON.parse(JSON.stringify(wakeModel)), id: 'tw000002-0001-4000-8000-000000000005', name: 'Timer Watch Model', position: [X + 660, Y + 200] },
    code('tw000002-0001-4000-8000-000000000006', 'Parse Timer Check-in', PARSE_CHECKIN, [X + 960, Y]),
    ifNode('tw000002-0001-4000-8000-000000000007', 'Send Timer Check-in?', '={{ $json.send === true ? 1 : 0 }}', [X + 1180, Y]),
    {
      ...JSON.parse(JSON.stringify(ping)), id: 'tw000002-0001-4000-8000-000000000008', name: 'Send Timer Check-in', position: [X + 1400, Y - 100],
      parameters: { ...JSON.parse(JSON.stringify(ping.parameters)),
        jsonBody: `={{ JSON.stringify({ chat_id: '${chatId}', rich_message: { markdown: $('Parse Timer Check-in').item.json.text } }) }}` }
    },
    rpc('tw000002-0001-4000-8000-000000000009', 'Log Timer Check-in', 'log_timer_checkin',
      `={{ JSON.stringify({ p_send: String($('Parse Timer Check-in').item.json.send), p_text: $('Parse Timer Check-in').item.json.text, p_reasons: $('Parse Timer Check-in').item.json.reasons, p_facts: $('Parse Timer Check-in').item.json.facts, p_chat_id: '${chatId}' }) }}`,
      [X + 1620, Y])
  );
  d.connections['Schedule Poll'].main[0].push({ node: 'Get Timer Watch', type: 'main', index: 0 });
  d.connections['Get Timer Watch'] = { main: [[{ node: 'Timer Check-in Due?', type: 'main', index: 0 }]] };
  d.connections['Timer Check-in Due?'] = { main: [[{ node: 'Build Timer Watch Context', type: 'main', index: 0 }], []] };
  d.connections['Build Timer Watch Context'] = { main: [[{ node: 'Timer Watch Agent', type: 'main', index: 0 }]] };
  d.connections['Timer Watch Model'] = { ai_languageModel: [[{ node: 'Timer Watch Agent', type: 'ai_languageModel', index: 0 }]] };
  d.connections['Timer Watch Agent'] = { main: [[{ node: 'Parse Timer Check-in', type: 'main', index: 0 }]] };
  d.connections['Parse Timer Check-in'] = { main: [[{ node: 'Send Timer Check-in?', type: 'main', index: 0 }]] };
  d.connections['Send Timer Check-in?'] = { main: [[{ node: 'Send Timer Check-in', type: 'main', index: 0 }], [{ node: 'Log Timer Check-in', type: 'main', index: 0 }]] };
  d.connections['Send Timer Check-in'] = { main: [[{ node: 'Log Timer Check-in', type: 'main', index: 0 }]] };

  // ---------------------------------------------------------------- timer tools for the Sonnet bot
  const AT = "'YYYY-MM-DD HH:MM' in America/New_York";
  const tool = (id, name, fn, desc, body, pos) => ({
    ...JSON.parse(JSON.stringify(toolTpl)), id, name, position: pos,
    parameters: { ...JSON.parse(JSON.stringify(toolTpl.parameters)), toolDescription: desc,
      url: SB_URL + '/rest/v1/rpc/' + fn, jsonBody: body }
  });
  const TX = 3600, TY = 900;
  d.nodes.push(
    tool('tm000001-0001-4000-8000-000000000001', 'timer_status', 'get_timer_status',
      "Work timer status: running session, today's and yesterday's sessions with ids, any break. Only needed when the WORK TIMER RIGHT NOW line in the message isn't enough.",
      '{}', [TX, TY]),
    tool('tm000001-0001-4000-8000-000000000002', 'start_timer', 'start_startup_session',
      "Starts the work timer (stops a running one at that moment first). Only when Mark asks to start or says when he started. Returns ok false with a reason if the time is in the future or overlaps another session.",
      `={{ JSON.stringify({ p_project: $fromAI('project', "project name only if Mark names one, else leave blank", 'string'), p_at: $fromAI('at', "when he started, as ${AT}; leave blank for right now", 'string') }) }}`,
      [TX + 160, TY]),
    tool('tm000001-0001-4000-8000-000000000003', 'stop_timer', 'stop_startup_session',
      "Stops the running work timer, optionally at an earlier time Mark gives (\"I stopped at 3:30\"). Hour points follow automatically. Returns ok false with a reason if nothing is running or the time is before the start.",
      `={{ JSON.stringify({ p_at: $fromAI('at', "when he stopped, as ${AT}; leave blank for right now", 'string') }) }}`,
      [TX + 320, TY]),
    tool('tm000001-0001-4000-8000-000000000004', 'fix_timer_session', 'edit_startup_session',
      "Changes one past or running work session's start, stop or project. Pass only what changes. Hour points and a submitted day's totals follow automatically. Returns ok false with a reason on overlap, a future time, or stop before start.",
      `={{ JSON.stringify({ p_id: $fromAI('id', "session id from the timer line (the number after #), or 'last' for the latest one", 'string'), p_start: $fromAI('start', "new start as ${AT}, or blank to keep it", 'string'), p_stop: $fromAI('stop', "new stop as ${AT}, or blank to keep it", 'string'), p_project: $fromAI('project', "new project name, or blank to keep it", 'string') }) }}`,
      [TX + 480, TY]),
    tool('tm000001-0001-4000-8000-000000000005', 'add_timer_session', 'add_startup_session',
      "Adds a finished work session Mark forgot to clock (a past time only). Use it only when Mark says yes to adding Claude Code activity as work time, or tells you he worked from X to Y with no timer. Hour points follow automatically. Returns ok false with a reason on overlap or a future time.",
      `={{ JSON.stringify({ p_project: $fromAI('project', "project name, or blank to use the latest session's project", 'string'), p_start: $fromAI('start', "when it started, as ${AT}", 'string'), p_stop: $fromAI('stop', "when it ended, as ${AT}", 'string') }) }}`,
      [TX + 640, TY])
  );
  for (const t of TOOL_NODES) d.connections[t] = { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] };

  // ---------------------------------------------------------------- prompt + context
  const agent = g('AI Agent');
  let sys = agent.parameters.options.systemMessage;
  const LAST_LINE = "After a change, always confirm with the real times from the tool result and today's total (today_minutes or day_minutes, written as Xh Ym).";
  if (!sys.includes(TIMER_MARK)) {
    if (!sys.includes(STARTUP_OLD_FULL)) throw new Error('Start Up Ops paragraph not found in system message');
    sys = sys.replace(STARTUP_OLD_FULL, () => STARTUP_NEW);
  } else {  // re-run: swap the existing timer section for the current text
    const a = sys.indexOf(TIMER_MARK), b = sys.indexOf(LAST_LINE, a);
    if (b < 0) throw new Error('end of the timer section not found');
    sys = sys.slice(0, a) + STARTUP_NEW.slice(STARTUP_NEW.indexOf(TIMER_MARK)) + sys.slice(b + LAST_LINE.length);
  }
  agent.parameters.options.systemMessage = sys;
  const ctx = g('Build Normal Reply Context');
  {
    const anchor = 'if (history.length > 0) {';
    let code = ctx.parameters.jsCode;
    if (!code.includes(anchor)) throw new Error('context anchor not found');
    const old = code.indexOf('const timer = $json.timer || null;');
    if (old >= 0) code = code.slice(0, old) + code.slice(code.indexOf(anchor));  // re-run: drop the previous timer block
    ctx.parameters.jsCode = code.replace(anchor, () => TIMER_CONTEXT_CODE + anchor);
  }

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 400));

  const saved = await (await fetch(url, { headers: h })).json();
  const names = new Set(saved.nodes.map(n => n.name));
  console.log('active:', saved.active, '| nodes:', saved.nodes.length);
  console.log('old break node gone:', !names.has('Check Startup Break'));
  console.log('watch nodes:', WATCH_NODES.every(n => names.has(n)), '| tools:', TOOL_NODES.every(n => names.has(n)));
  console.log('poll wired:', saved.connections['Schedule Poll'].main[0].map(c => c.node).join(', '));
  console.log('prompt updated:', saved.nodes.find(n => n.name === 'AI Agent').parameters.options.systemMessage.includes(TIMER_MARK));
  console.log('context updated:', saved.nodes.find(n => n.name === 'Build Normal Reply Context').parameters.jsCode.includes('WORK TIMER RIGHT NOW'));
})().catch(e => { console.error(e.message); process.exit(1); });
