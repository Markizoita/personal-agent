require('./env');
const fs = require('fs');
const { execSync } = require('child_process');
const KEY = process.env.N8N_API_KEY;
execSync(`curl -s "https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2" -H "X-N8N-API-KEY: ${KEY}" -o workflow_wakehaiku1.json`);

const d = JSON.parse(fs.readFileSync('workflow_wakehaiku1.json', 'utf8'));

const node = d.nodes.find(n => n.name === 'Wake Anthropic Chat Model' && n.type === '@n8n/n8n-nodes-langchain.lmChatAnthropic');
if (!node) { console.log('NODE NOT FOUND'); process.exit(1); }

node.parameters.model = {
  __rl: true,
  mode: 'list',
  value: 'claude-haiku-5-5',
  cachedResultName: 'Claude Haiku 5.5'
};
console.log('updated:', node.name, '->', node.parameters.model.value);

const payload = { name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings };
fs.writeFileSync('update_workflow_wakehaiku1.json', JSON.stringify(payload));
console.log('nodeCount:', payload.nodes.length);
