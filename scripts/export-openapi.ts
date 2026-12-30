import { mkdir, writeFile } from 'node:fs/promises';
import { buildApp } from '../src/app.js';

const app = await buildApp();
await app.ready();
const spec = app.swagger();

await mkdir('docs', { recursive: true });
await writeFile('docs/openapi.json', `${JSON.stringify(spec, null, 2)}\n`);
await app.close();
console.log(`Wrote docs/openapi.json (${Object.keys(spec.paths ?? {}).length} paths)`);
