// Refreshes the vendored Studio API bindings from studio.edgeimpulse.com.
// Same approach as update-studio-api-js.js in edgeimpulse/example-studio-extension.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'site/public/assets/studio-api');
const files = ['edge-impulse-api.js', 'edge-impulse-api.d.ts'];

await fs.mkdir(dir, { recursive: true });
const sources = [];
for (const name of files) {
    const url = `https://studio.edgeimpulse.com/api-bindings/browser/${name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
    await fs.writeFile(path.join(dir, name), Buffer.from(await res.arrayBuffer()));
    sources.push(res.url);
}
await fs.writeFile(path.join(dir, 'SOURCE.txt'), sources.join('\n') + '\n');
console.log('Updated', dir);
