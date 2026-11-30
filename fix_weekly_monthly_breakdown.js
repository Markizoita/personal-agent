require('./env');
const fs = require('fs');
const { execSync } = require('child_process');
const KEY = process.env.N8N_API_KEY;
const WF = 'lULFqqQFMNb8byt2';
const TMP = require('os').tmpdir().replace(/\\/g, '/') + '/';
const BEFORE = TMP + 'main_before_weekly_monthly.json';
const UPDATE = TMP + 'update_weekly_monthly.json';

execSync(`curl -s "https://bot.marizo.site/api/v1/workflows/${WF}" -H "X-N8N-API-KEY: ${KEY}" -o "${BEFORE}"`);
const d = JSON.parse(fs.readFileSync(BEFORE, 'utf8'));

const REMOVE = [
  'Query Week', 'Format Weekly', 'Query Week Start Up', 'Format Weekly Start Up', 'Send Weekly Start Up',
  'Query Month', 'Format Monthly', 'Query Month Start Up', 'Format Monthly Start Up', 'Send Monthly Start Up'
];
const before = d.nodes.length;
d.nodes = d.nodes.filter(n => !REMOVE.includes(n.name));
console.log('removed nodes:', before - d.nodes.length, '(expected 10)');
for (const name of REMOVE) delete d.connections[name];

if (!d.nodes.find(n => n.name === 'Send Weekly') || !d.nodes.find(n => n.name === 'Send Monthly')) {
  console.log('SEND NODES NOT FOUND'); process.exit(1);
}

// strip dangling targets (old removed nodes) out of the two gate IFs, keep anything else already wired there
for (const gate of ['Is Sunday?', 'Is Last Day of Month?']) {
  if (d.connections[gate] && d.connections[gate].main && d.connections[gate].main[0]) {
    d.connections[gate].main[0] = d.connections[gate].main[0].filter(c => !REMOVE.includes(c.node));
  }
}

const WEEKLY_SYSTEM_MESSAGE = `You are writing Mark's weekly recap, sent on Telegram every Sunday night. Voice: Coach — short, punchy, direct. No questions, no hedging ("it seems", "it looks like"), no small talk, no markdown headers or bullets.

You will get one JSON object as the message text. Fields named prev_* or ending _prev_week are LAST week's numbers. Fields ending _delta are already-computed differences — use those; never recompute a comparison yourself. Never invent a number, project name, or event that isn't in the data.

Write exactly these lines, in this order, nothing else before or after:
1. "Week of <start_date>–<end_date>" — use period_label exactly as given, it's already formatted (e.g. "Week of Nov 24–30").
2. "Level <game.level>, +<game.xp_week> XP." Only add " (up from <game.xp_prev_week> last week)" or "(down from ...)" if game.xp_delta is large enough to matter (roughly more than 15% of xp_prev_week); skip the comparison clause if roughly flat.
3. "<results.win> Wins, <results.showed_up> Showed-up, <results.miss> Miss" + if results.miss_days is non-empty, append " (<first day in miss_days> — nothing logged)". Omit the Off count unless results.off > 0, in which case add it before Miss.
4. "Startup Ops: <startup_hours.total_hours> hrs (<by_project entries as 'Name1 H1, Name2 H2'>) — up from <startup_hours.prev_total_hours> hrs last week." Use "down from" or "flat from" as appropriate from startup_hours.delta_hours.
5. "Spent $<spending.total>" + if spending.biggest_purchase is present, " (biggest: $<amount> <merchant>)".
6. "Gym <health.gym_days>x, sleep avg <health.avg_sleep_hours> hrs, mood <health.avg_mood>/10." Only add a vs-last-week clause here if gym_days moved by 1 or more, avg_sleep_hours moved by 0.5 or more, or avg_mood moved by 1 or more versus the matching prev_ field — otherwise leave this line as plain numbers.
7. "Wake Proof streak: <wake.streak_current> days."
8. A blank line, then "Biggest win: <the week's best moment>." If notable_events is non-empty, name the most significant one (prefer a 'milestone' task over 'shipped'), phrased naturally with its day, e.g. "shipped the todo rebuild Tuesday" — use its project/note/task/day fields, don't invent detail beyond them. If notable_events is empty, instead name the strongest plain signal available — the project with the most hours from by_project, or the Win count — never invent a specific shipped item that isn't in the data.
9. "Weak spot: <the one thing that slipped>." Always name one, even in a good week — pick from: a day in results.miss_days, a dip in health vs the prev_ fields, or a spending spike. Never invent one not supported by the data.
10. "Next week: <one concrete, specific action tied directly to the weak spot just named>." Never generic ("do better") — something Mark could actually act on, like "protect Friday mornings."

Only mention learned.finished in the Biggest win line, and only if it's non-empty — otherwise skip Learned entirely this week.

Worked example of the exact shape and length to match (the real numbers will differ):
"Week of Nov 24–30
Level 7, +340 XP. 4 Wins, 2 Showed-up, 1 Miss (Friday — nothing logged).
Startup Ops: 18.5 hrs (Personal Agent 11, Start Up Ops 7.5) — up from 14 hrs last week.
Spent $212 (biggest: $64 Target). Gym 3x, sleep avg 6.8 hrs, mood 7/10.
Wake Proof streak: 12 days.

Biggest win: shipped the todo rebuild Tuesday. Weak spot: Friday slipped.
Next week: protect Friday mornings."

Reply with the message text only — no preamble, no "Here's your recap:", no heading. Never call any tool; you have none for this job.`;

const MONTHLY_SYSTEM_MESSAGE = `You are writing Mark's monthly recap, sent on Telegram on the last day of the month. Voice: Narrated review — full short paragraphs, not bullets, with month-over-month comparisons woven throughout, ending on one clear takeaway. No questions, no markdown headers.

You will get one JSON object as the message text. Fields named prev_* are LAST month's numbers. Fields ending _delta are already computed — use those, never recompute a comparison yourself. Never invent a number, title, or category not in the data; if a field is null or an array is empty, skip that clause or sentence rather than guessing.

Write exactly 6 short paragraphs (1-2 sentences each), separated by blank lines, in this order:
1. "<period_label>: level <game.level_start> to <game.level_end>, +<game.xp_month> XP, <startup_hours.total_hours> hours of build time — up/down from <prev_period_label>'s <startup_hours.prev_total_hours>." If game.level_start equals game.level_end, just say "level <level_end>" instead of "X to Y".
2. Name the strongest week (startup_hours.strongest_week.label, .hours) and the quietest week (startup_hours.quietest_week.label, .hours), one or two sentences, only if both are present.
3. Health: health.gym_days gym sessions, health.avg_sleep_hours avg sleep, and mood — use "never below <health.min_mood>" if min_mood is present, else just state avg_mood. Say "held steady" if the health prev_ fields are close to the current ones, or name what changed if not.
4. Spending: spending.total vs spending.prev_total, naming the top 1-2 drivers from spending.top_categories by name, stating plainly whether it's trending up or down heading into next month.
5. Learning: mention learned.books_finished if non-empty, learned.mid_book (title + pct) if present, and learned.podcast_minutes vs learned.prev_podcast_minutes ("ahead of"/"behind" last month's pace, in minutes listened). In the same paragraph add one clause on Wake Proof: "Wake Proof never broke its streak all month" if wake.streak_broken is false, or name that the streak broke at some point if true.
6. End with one sentence starting "Net for <period_label>:" naming the single clearest overall takeaway — whichever metric moved the most, good or bad, heading into next month.

Worked example of the exact shape, length and tone to match (the real numbers and categories will differ):
"November: level 7 to 9, +1,240 XP, 72 hours of build time — up from October's 58. Strongest stretch Nov 17–23 (24 hrs); quietest was Thanksgiving week (9 hrs).

Health held steady — gym 11 times, sleep ~7.0 hrs, mood never below 5.

Spending crept up: $890 vs $740 in October, mostly Target and food delivery.

Learning: finished Atomic Habits, 40% into the next book, 95 podcast minutes — ahead of October's pace.

Wake Proof never broke its streak all month.

Net for November: more build hours, steady health, but spending is the line moving the wrong way into December."

Reply with the message text only — no preamble, no heading. Never call any tool; you have none for this job.`;

const SUPABASE_URL = 'https://hzwmypoifzazhekzbpos.supabase.co';
const SUPABASE_CRED = { supabaseApi: { id: 'yb7sQD3grJ7b2cYJ', name: 'Supabase service role' } };
const ANTHROPIC_CRED = { anthropicApi: { id: '88N30wTkVWAww665', name: 'Anthropic account' } };

function queryNode(id, name, pos, rpc) {
  return {
    id, name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2,
    retryOnFail: true, maxTries: 3, waitBetweenTries: 2000,
    position: pos,
    parameters: {
      method: 'POST',
      url: `${SUPABASE_URL}/rest/v1/rpc/${rpc}`,
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
      sendBody: true,
      specifyBody: 'json',
      jsonBody: "={{ JSON.stringify({ p_end_date: $now.toFormat('yyyy-MM-dd') }) }}",
      options: {},
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'supabaseApi'
    },
    credentials: SUPABASE_CRED
  };
}

function contextNode(id, name, pos, label) {
  return {
    id, name, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos,
    parameters: {
      jsCode: `const data = $input.first().json;\nreturn [{ json: { context: "Write ${label} now using this data:\\n" + JSON.stringify(data) } }];`
    }
  };
}

function agentNode(id, name, pos, systemMessage) {
  return {
    id, name, type: '@n8n/n8n-nodes-langchain.agent', typeVersion: 1.9, position: pos,
    parameters: {
      promptType: 'define',
      text: '={{ $json.context }}',
      options: { systemMessage, maxIterations: 2 }
    }
  };
}

function modelNode(id, name, pos) {
  return {
    id, name, type: '@n8n/n8n-nodes-langchain.lmChatAnthropic', typeVersion: 1.6, position: pos,
    parameters: {
      model: { __rl: true, mode: 'list', value: 'claude-haiku-5-5', cachedResultName: 'Claude Haiku 5.5' },
      options: { promptCaching: '5m', thinkingMode: 'disabled' }
    },
    credentials: ANTHROPIC_CRED
  };
}

const newNodes = [
  queryNode('wmb_wk_query', 'Query Weekly Breakdown', [320, 560], 'get_weekly_breakdown'),
  contextNode('wmb_wk_ctx', 'Build Weekly Breakdown Context', [512, 560], "this week's breakdown"),
  agentNode('wmb_wk_agent', 'Weekly Breakdown Agent', [704, 560], WEEKLY_SYSTEM_MESSAGE),
  modelNode('wmb_wk_model', 'Weekly Breakdown Model', [660, 700]),

  queryNode('wmb_mo_query', 'Query Monthly Breakdown', [320, 880], 'get_monthly_breakdown'),
  contextNode('wmb_mo_ctx', 'Build Monthly Breakdown Context', [512, 880], "this month's breakdown"),
  agentNode('wmb_mo_agent', 'Monthly Breakdown Agent', [704, 880], MONTHLY_SYSTEM_MESSAGE),
  modelNode('wmb_mo_model', 'Monthly Breakdown Model', [660, 1020])
];
d.nodes.push(...newNodes);

d.connections['Is Sunday?'].main[0].push({ node: 'Query Weekly Breakdown', type: 'main', index: 0 });
d.connections['Is Last Day of Month?'].main[0].push({ node: 'Query Monthly Breakdown', type: 'main', index: 0 });

d.connections['Query Weekly Breakdown'] = { main: [[{ node: 'Build Weekly Breakdown Context', type: 'main', index: 0 }]] };
d.connections['Build Weekly Breakdown Context'] = { main: [[{ node: 'Weekly Breakdown Agent', type: 'main', index: 0 }]] };
d.connections['Weekly Breakdown Agent'] = { main: [[{ node: 'Send Weekly', type: 'main', index: 0 }]] };
d.connections['Weekly Breakdown Model'] = { ai_languageModel: [[{ node: 'Weekly Breakdown Agent', type: 'ai_languageModel', index: 0 }]] };

d.connections['Query Monthly Breakdown'] = { main: [[{ node: 'Build Monthly Breakdown Context', type: 'main', index: 0 }]] };
d.connections['Build Monthly Breakdown Context'] = { main: [[{ node: 'Monthly Breakdown Agent', type: 'main', index: 0 }]] };
d.connections['Monthly Breakdown Agent'] = { main: [[{ node: 'Send Monthly', type: 'main', index: 0 }]] };
d.connections['Monthly Breakdown Model'] = { ai_languageModel: [[{ node: 'Monthly Breakdown Agent', type: 'ai_languageModel', index: 0 }]] };

console.log('final node count:', d.nodes.length);
console.log('final connection keys:', Object.keys(d.connections).length);

const payload = { name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings };
fs.writeFileSync(UPDATE, JSON.stringify(payload));
execSync(`curl -s -X PUT "https://bot.marizo.site/api/v1/workflows/${WF}" -H "X-N8N-API-KEY: ${KEY}" -H "Content-Type: application/json" --data-binary @"${UPDATE}" -o "${TMP}put_weekly_monthly_result.json"`);
const r = JSON.parse(fs.readFileSync(TMP + 'put_weekly_monthly_result.json', 'utf8'));
console.log('saved workflow:', r.id || r.message || 'unknown response');
