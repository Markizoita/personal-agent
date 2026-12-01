// Creates/updates the "Bot Review" workflow: 10:05 PM New York, Sonnet reads the day's chats, /tweaks and errors,
// proposes lessons (lessons_sql.sql) and sends them to Telegram for approval. Nothing changes until Mark answers.
// Manual run / backfill: POST /webhook/bot-review {"secret": CLAUDE_HOOK_SECRET, "from": "...", "kind": "backfill"}.
require('./env');
const N8N = 'https://bot.marizo.site/api/v1';
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const SB = 'https://hzwmypoifzazhekzbpos.supabase.co/rest/v1/rpc/';
const NAME = 'Bot Review (nightly)';

const api = async (method, path, body) => {
  const r = await fetch(N8N + path, { method, headers: h, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + (await r.text()).slice(0, 300));
  return r.json();
};

(async () => {
  const main = await api('GET', '/workflows/lULFqqQFMNb8byt2');
  const find = n => main.nodes.find(x => x.name === n);
  const supabaseCred = find('Get Recent Conversation').credentials;
  const anthropicCred = find('Anthropic Chat Model').credentials;
  const telegramUrl = find('Confirm Tweak').parameters.url;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  const abilities = main.nodes.filter(n => n.type.endsWith('Tool'))
    .map(n => '- ' + n.name + ': ' + String(n.parameters.toolDescription || n.parameters.description || '').slice(0, 160)).join('\n');

  const SYSTEM = `You review how Mark's Telegram bot did, so it can learn. Mark texts it to log health, spending, podcasts/books, schedule and notes. He types fast, loosely and often by voice; the bot should work out what he meant without making him phrase things exactly.

Find the moments where the two got their wires crossed: Mark correcting it ("no", "not 26", "take out"), repeating or rephrasing a request, the bot asking something it could have worked out, the bot saying it can't do something, wrong or duplicated saves, replies that missed part of his message, his /tweak notes, and workflow errors. Ignore anything that went fine, and one-off typos with nothing to learn.

What the bot can do (its tools):
${abilities}

For each real mix-up propose ONE item:
- what_happened: one short plain sentence to Mark, quoting his words where useful ("You wrote 'x' and I did y.").
- lesson: one instruction to the bot, general enough to cover similar messages, not just that one. Plain English.
- example: Mark's own words that it applies to (short).
- kind: "rule" if following an instruction fixes it; "build" if the bot's tools, data or automations must change in code.
- area: health, finance, learned, schedule, notes, general.
- replaces: ids of approved lessons this one should merge or supersede (usually []).
- tweak_id: the id of the /tweak it answers, if any. Every open tweak must get an item.
Never repeat an approved or rejected lesson, or something listed under ALREADY FIXED. Fewer, better items: at most the limit given. If nothing went wrong, return an empty list.

Reply with ONLY this JSON: {"summary": "one line", "items": [ {"area": "", "what_happened": "", "lesson": "", "example": "", "kind": "rule", "replaces": [], "tweak_id": null} ]}`;

  const rpc = (name, id, fn, jsonBody, position) => ({
    id, name, type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position, credentials: supabaseCred,
    retryOnFail: true, maxTries: 3, waitBetweenTries: 2000,
    parameters: {
      method: 'POST', url: SB + fn, authentication: 'predefinedCredentialType', nodeCredentialType: 'supabaseApi',
      sendHeaders: true, headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
      sendBody: true, specifyBody: 'json', jsonBody, options: {},
    },
  });
  const code = (name, id, jsCode, position) => ({ id, name, type: 'n8n-nodes-base.code', typeVersion: 2, position, parameters: { jsCode } });
  const iff = (name, id, leftValue, position) => ({
    id, name, type: 'n8n-nodes-base.if', typeVersion: 2, position,
    parameters: { conditions: { options: { caseSensitive: true, typeValidation: 'loose' }, combinator: 'and',
      conditions: [{ leftValue, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }] } },
  });

  const nodes = [
    { id: 'br01', name: 'Nightly 10:05 PM', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 0],
      parameters: { rule: { interval: [{ field: 'cronExpression', expression: '5 22 * * *' }] } } },
    { id: 'br02', name: 'Manual Review Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 220], webhookId: 'bot-review',
      parameters: { httpMethod: 'POST', path: 'bot-review', responseMode: 'onReceived', options: {} } },
    rpc('Check Secret', 'br03', 'check_hook_secret', '={{ JSON.stringify({ p_secret: $json.body.secret || null }) }}', [220, 220]),
    iff('Secret OK?', 'br04', '={{ $json.ok }}', [440, 220]),
    code('Review Range', 'br05', `const hook = $('Manual Review Webhook').isExecuted ? $('Manual Review Webhook').first().json.body : {};
const to = new Date();
const from = hook.from ? new Date(hook.from) : new Date(to.getTime() - 24 * 3600 * 1000);
const kind = hook.kind === 'backfill' ? 'backfill' : 'nightly';
return [{ json: { from: from.toISOString(), to: to.toISOString(), kind, fixed: hook.fixed || '' } }];`, [660, 0]),
    rpc('Get Review Input', 'br06', 'get_review_input', '={{ JSON.stringify({ p_from: $json.from, p_to: $json.to }) }}', [880, 0]),
    code('Build Review Prompt', 'br07', `const input = $json;
const range = $('Review Range').first().json;
const worth = input.messages.some(m => m.who === 'Mark') || input.tweaks.length > 0 || input.errors.length > 0;
const limit = range.kind === 'backfill' ? 8 : 5;
const user = 'Item limit: ' + limit
  + '\\n\\nALREADY FIXED:\\n' + (range.fixed || 'nothing listed')
  + '\\n\\nAPPROVED LESSONS:\\n' + JSON.stringify(input.approved_lessons)
  + '\\n\\nREJECTED LESSONS:\\n' + JSON.stringify(input.rejected_lessons)
  + '\\n\\nOPEN TWEAKS:\\n' + JSON.stringify(input.tweaks)
  + '\\n\\nWORKFLOW ERRORS:\\n' + JSON.stringify(input.errors)
  + '\\n\\nCONVERSATION:\\n' + input.messages.map(m => m.at + ' ' + m.who + ': ' + m.text).join('\\n');
return [{ json: { worth, request: { model: 'claude-sonnet-5-5', max_tokens: 8000, system: ${JSON.stringify(SYSTEM)}, messages: [{ role: 'user', content: user }] } } }];`, [1100, 0]),
    iff('Anything To Review?', 'br08', '={{ $json.worth }}', [1320, 0]),
    { id: 'br09', name: 'Ask Reviewer', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [1540, 0], credentials: anthropicCred,
      retryOnFail: true, maxTries: 3, waitBetweenTries: 5000,
      parameters: { method: 'POST', url: 'https://api.anthropic.com/v1/messages', authentication: 'predefinedCredentialType', nodeCredentialType: 'anthropicApi',
        sendHeaders: true, headerParameters: { parameters: [{ name: 'anthropic-version', value: '2023-06-01' }] },
        sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.request) }}', options: { timeout: 180000 } } },
    rpc('Save Review', 'br10', 'save_bot_review',
      `={{ JSON.stringify({ p_chat_id: ${chatId}, p_from: $('Review Range').first().json.from, p_to: $('Review Range').first().json.to, p_kind: $('Review Range').first().json.kind, p_result: ($json.content || []).filter(c => c.type === 'text').map(c => c.text).join('') }) }}`, [1760, 0]),
    code('Check Result', 'br11', `if ($json.error) throw new Error('Bot review failed: ' + $json.error);
return [{ json: { send: ($json.count || 0) > 0, text: $json.text || '' } }];`, [1980, 0]),
    iff('Has Items?', 'br12', '={{ $json.send }}', [2200, 0]),
    { id: 'br13', name: 'Send Review', type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, position: [2420, 0],
      parameters: { method: 'POST', url: telegramUrl, sendHeaders: true, headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/json' }] },
        sendBody: true, specifyBody: 'json', jsonBody: `={{ JSON.stringify({ chat_id: '${chatId}', rich_message: { markdown: $json.text } }) }}`, options: {} } },
  ];

  const link = (...names) => names.map(n => ({ node: n, type: 'main', index: 0 }));
  const to = (...names) => ({ main: [link(...names)] });
  const connections = {
    'Nightly 10:05 PM': to('Review Range'),
    'Manual Review Webhook': to('Check Secret'),
    'Check Secret': to('Secret OK?'),
    'Secret OK?': to('Review Range'),
    'Review Range': to('Get Review Input'),
    'Get Review Input': to('Build Review Prompt'),
    'Build Review Prompt': to('Anything To Review?'),
    'Anything To Review?': to('Ask Reviewer'),
    'Ask Reviewer': to('Save Review'),
    'Save Review': to('Check Result'),
    'Check Result': to('Has Items?'),
    'Has Items?': to('Send Review'),
  };
  const wf = { name: NAME, nodes, connections,
    settings: { executionOrder: 'v1', timezone: 'America/New_York', errorWorkflow: '05G7JjklTqG52UyO' } };

  const existing = (await api('GET', '/workflows?limit=100')).data.find(w => w.name === NAME);
  const saved = existing ? await api('PUT', '/workflows/' + existing.id, wf) : await api('POST', '/workflows', wf);
  await api('POST', '/workflows/' + saved.id + '/activate');
  const check = await api('GET', '/workflows/' + saved.id);
  console.log(existing ? 'updated' : 'created', check.id, '| active:', check.active, '| nodes:', check.nodes.length);
})().catch(e => { console.error(e.message); process.exit(1); });
