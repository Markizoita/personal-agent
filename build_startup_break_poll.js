// Adds one HTTP node calling check_startup_break_due() onto the existing 5-min "Schedule Poll"
// fan-out (same pattern as "Check TikTok Elapsed"). No Telegram message needed: the auto-resume
// is silent, so this is just the one HTTP call each poll - no IF/branch node.
// Patches the live main bot workflow in place (fetch, edit, PUT), same pattern as fix_bot_haiku.js.
require('./env');
const h = { 'X-N8N-API-KEY': process.env.N8N_API_KEY, 'Content-Type': 'application/json' };
const url = 'https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2';
const SB_URL = 'https://hzwmypoifzazhekzbpos.supabase.co';
const SB_KEY = process.env.SUPABASE_SERVICE_KEY;

(async () => {
  const d = await (await fetch(url, { headers: h })).json();

  if (d.nodes.find(n => n.name === 'Check Startup Break')) {
    console.log('ALREADY PRESENT - nothing to do');
    return;
  }
  if (!d.connections['Schedule Poll']) throw new Error('Schedule Poll node not found');

  const checkStartupBreak = {
    parameters: {
      method: 'POST',
      url: SB_URL + '/rest/v1/rpc/check_startup_break_due',
      sendHeaders: true,
      headerParameters: { parameters: [
        { name: 'apikey', value: SB_KEY },
        { name: 'Authorization', value: 'Bearer ' + SB_KEY },
        { name: 'Content-Type', value: 'application/json' }
      ] },
      sendBody: true,
      specifyBody: 'json',
      jsonBody: '{}',
      options: {}
    },
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: [288, 2950],
    id: 'sb000001-0001-4000-8000-000000000001',
    name: 'Check Startup Break',
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 2000
  };

  d.nodes.push(checkStartupBreak);
  const existing = d.connections['Schedule Poll'].main[0];
  d.connections['Schedule Poll'] = { main: [[...existing, { node: 'Check Startup Break', type: 'main', index: 0 }]] };

  const body = JSON.stringify({ name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings });
  const put = await fetch(url, { method: 'PUT', headers: h, body });
  if (!put.ok) throw new Error('save failed: ' + put.status + ' ' + (await put.text()).slice(0, 300));

  const saved = await (await fetch(url, { headers: h })).json();
  console.log('active:', saved.active, '| nodes:', saved.nodes.length);
  console.log('node present:', !!saved.nodes.find(n => n.name === 'Check Startup Break'));
  console.log('wired into Schedule Poll:', saved.connections['Schedule Poll'].main[0].some(c => c.node === 'Check Startup Break'));
})().catch(e => { console.error(e.message); process.exit(1); });
