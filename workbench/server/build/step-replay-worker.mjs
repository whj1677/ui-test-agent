import fs from 'node:fs/promises';
import { renderStepReplay } from './step-replay.mjs';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const options = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const result = await renderStepReplay({ ...options, useWorker: false });
await fs.writeFile(process.argv[2], JSON.stringify(result));
