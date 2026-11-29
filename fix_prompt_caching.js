require('./env');
const fs = require('fs');
const { execSync } = require('child_process');
const KEY = process.env.N8N_API_KEY;
execSync(`curl -s "https://bot.marizo.site/api/v1/workflows/lULFqqQFMNb8byt2" -H "X-N8N-API-KEY: ${KEY}" -o workflow_promptcache1.json`);

const d = JSON.parse(fs.readFileSync('workflow_promptcache1.json', 'utf8'));

const chatModels = d.nodes.filter(n => n.type === '@n8n/n8n-nodes-langchain.lmChatAnthropic');
if (chatModels.length === 0) { console.log('NO ANTHROPIC CHAT MODEL NODES FOUND'); process.exit(1); }

for (const node of chatModels) {
  node.parameters.options = node.parameters.options || {};
  node.parameters.options.promptCaching = '5m';
  console.log('updated:', node.name);
}

const payload = { name: d.name, nodes: d.nodes, connections: d.connections, settings: d.settings };
fs.writeFileSync('update_workflow_promptcache1.json', JSON.stringify(payload));
console.log('nodeCount:', payload.nodes.length);
