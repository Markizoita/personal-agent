// Main bot side of the lessons system (lessons_sql.sql): approved lessons ride along with every message from Mark,
// tools to answer the nightly review / teach / list lessons, and /tweak now says it goes to tonight's review.
// Patches the live main bot workflow in place (fetch, edit, PUT). Safe to re-run.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';
const SB = 'https://hzwmypoifzazhekzbpos.supabase.co/rest/v1/rpc/';

const CODE = `const msgText = $('Telegram Trigger').item.json.message.text || '';
const history = $json.items || [];
const lessons = $json.lessons || [];
let block = '';
if (lessons.length > 0) {
  block += 'LESSONS FROM PAST MIX-UPS (Mark approved these - follow them):\\n' + lessons.map(l => '- ' + l).join('\\n') + '\\n\\n';
}
if (history.length > 0) {
  const lines = history.map(h => (h.role === 'user' ? 'Mark' : 'You') + ': ' + h.content);
  block += 'EARLIER MESSAGES (oldest to newest). These are ALREADY HANDLED: everything they asked for is already saved. Use them only to understand references like "that one" or "the second one". Never log, add, update or delete anything again because of them.\\n' + lines.join('\\n') + '\\n\\n';
}
const context = block + 'NEW MESSAGE FROM MARK (act only on this):\\n' + msgText;
return [{ json: { context, raw_user_text: msgText } }];`;

const SECTION = `## Learning from mix-ups
A nightly "Bot review" message (it appears in your earlier messages) lists numbered mix-ups and proposed lessons.
- When Mark answers it ("yes 1 3, no 2", "all good", "1 yes", "2: no, I meant ..."), call decide_lessons ONCE with every number he answered, e.g. [{"n":1,"decision":"approve"},{"n":2,"decision":"reject"},{"n":3,"decision":"approve"}]. "All good"/"yes all" approves every number in that review. When he explains what he actually meant, approve that number with "text" set to one instruction in your words, e.g. [{"n":2,"decision":"approve","text":"\\"lunch\\" notes are food, not a schedule item"}]. Then reply with one line per item: learned / dropped / added to the to-do list. Numbers he didn't mention stay open.
- A bare "yes"/"x"/"z" with no numbers right after a schedule ping is about the schedule, not the review.
- He teaches you directly ("from now on when I say X I mean Y", "remember that ..." about how to behave): call add_lesson with one clear instruction, reply "Learned: <instruction>". Facts he wants saved for later are still notes.
- "what have you learned" or "/lessons": call get_lessons and list them numbered. To forget one ("forget the lunch one"), call decide_lessons with its id: [{"id":4,"decision":"reject"}].`;

(async () => {
  const d = await (await fetch(url, { headers: h })).json();
  const find = n => d.nodes.find(x => x.name === n);

  const mem = find('Get Recent Conversation');
  mem.parameters.url = SB + 'get_chat_context';
  find('Build Normal Reply Context').parameters.jsCode = CODE;

  const template = find('set_learned_total');
  const tools = [
    { name: 'decide_lessons', id: 'ls000001-0001-4000-8000-000000000001',
      desc: "Saves Mark's answers to the latest Bot review (all numbers in ONE call), or drops an approved lesson by id.",
      body: `={{ JSON.stringify({ p_decisions: $fromAI('decisions', 'JSON list, e.g. [{"n":1,"decision":"approve"},{"n":2,"decision":"reject"}]; add "text" to reword a lesson; use "id" instead of "n" to drop an approved lesson', 'string') }) }}` },
    { name: 'add_lesson', id: 'ls000001-0001-4000-8000-000000000002',
      desc: 'Saves a new lesson Mark is teaching you about how to read or handle his messages.',
      body: `={{ JSON.stringify({ p_lesson: $fromAI('lesson', 'one clear instruction to yourself', 'string'), p_example: $fromAI('example', "Mark's words it applies to, or empty", 'string') }) }}` },
    { name: 'get_lessons', id: 'ls000001-0001-4000-8000-000000000003',
      desc: "Lists approved lessons (with ids) and any still waiting for Mark's answer.", body: '={{ JSON.stringify({}) }}' },
  ];
  tools.forEach((t, i) => {
    const node = JSON.parse(JSON.stringify(template));
    Object.assign(node, { name: t.name, id: t.id, position: [template.position[0] + 160 * (i + 1), template.position[1] + 160] });
    Object.assign(node.parameters, { toolDescription: t.desc, url: SB + t.name, jsonBody: t.body });
    d.nodes = d.nodes.filter(n => n.name !== t.name);
    d.nodes.push(node);
    d.connections[t.name] = { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] };
  });

  const agent = find('AI Agent');
  let prompt = agent.parameters.options.systemMessage;
  const at = prompt.indexOf('## Learning from mix-ups');
  if (at >= 0) {
    const end = prompt.indexOf('\n## ', at + 5);
    prompt = prompt.slice(0, at) + (end >= 0 ? prompt.slice(end + 1) : '');
  }
  const before = prompt.indexOf('## /today and /form commands');
  if (before < 0) throw new Error('/today heading not found');
  agent.parameters.options.systemMessage = prompt.slice(0, before) + SECTION + '\n\n' + prompt.slice(before);

  const tweak = find('Confirm Tweak');
  tweak.parameters.jsonBody = tweak.parameters.jsonBody.replace(/We(\\)?'ll go through it in Claude\./, "It comes up in tonight\\'s review.");

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  const s = n => saved.nodes.find(x => x.name === n);
  console.log('active:', saved.active, '| tools:', tools.every(t => s(t.name) && saved.connections[t.name]));
  console.log('context url:', s('Get Recent Conversation').parameters.url.split('/').pop(), '| section:', s('AI Agent').parameters.options.systemMessage.includes('## Learning from mix-ups'));
  console.log('tweak text:', (s('Confirm Tweak').parameters.jsonBody.match(/It comes up[^']*'[^']*review\./) || ['NOT CHANGED'])[0]);
})().catch(e => { console.error(e.message); process.exit(1); });
