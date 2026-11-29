import { ENDPOINTS } from './quota.mjs';

const key = process.argv[2];
const region = process.argv[3] === 'global' ? 'global' : 'cn';
if (!key) {
  console.error('usage: node probe-quota.mjs <subscription-key> [cn|global]');
  process.exit(1);
}

const response = await fetch(ENDPOINTS[region], {
  headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
});
console.log(`status: ${response.status}`);
console.log(await response.text());
