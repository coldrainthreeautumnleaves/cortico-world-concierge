/** 写出 describe.json：与 WorldDefinition.describe 和 ENV_PROMPT.md 保持一致。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CONCIERGE } from '../src/definition.ts';

const declared = CONCIERGE.describe ?? { tools: [], events: [] };
const content = readFileSync(fileURLToPath(new URL('../src/ENV_PROMPT.md', import.meta.url)), 'utf8');

const describe = {
  tools: declared.tools,
  events: declared.events,
  prompts: [
    {
      key: 'worlds.concierge.envPrompt',
      title: 'Concierge · 环境提示词',
      role: 'envPrompt',
      content,
    },
  ],
};

writeFileSync(
  fileURLToPath(new URL('../describe.json', import.meta.url)),
  `${JSON.stringify(describe, null, 2)}\n`,
  'utf8',
);
console.log('wrote describe.json');
