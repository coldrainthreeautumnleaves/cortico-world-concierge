import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { CONCIERGE_DEFAULTS, type ConciergeConfigSection } from './config.ts';
import { CONCIERGE_TOOL_DECLS, ConciergeWorld } from './world.ts';

export const CONCIERGE: WorldDefinition<ConciergeConfigSection> = {
  id: 'concierge',
  label: 'Concierge',
  defaults: () => ({ ...CONCIERGE_DEFAULTS }),
  create: (ctx) =>
    new ConciergeWorld({
      dataDir: ctx.dataDir,
      secret: (name) => ctx.secret(name),
      storeSecret: (name, value) => ctx.storeSecret(name, value),
    }),
  describe: {
    tools: describeTools(CONCIERGE_TOOL_DECLS, {
      concierge_search: {
        zh: '在记忆和知识库里按关键词查一查。',
        en: 'Searches the memories and knowledge base by keyword.',
      },
      concierge_remember: {
        zh: '记下一条关于用户的事实或偏好。',
        en: 'Saves one fact or preference about the user.',
      },
      concierge_add_knowledge: {
        zh: '把一份完整资料存进知识库。',
        en: 'Adds a complete document to the knowledge base.',
      },
    }),
    events: [
      {
        type: 'concierge.recall',
        description: {
          zh: '自动回忆：每轮结束后按最后一句用户消息预取的记忆/资料线索，搭下一批投递。',
          en: 'Auto-recall: memory/knowledge clues retrieved from the last user message after a turn, piggybacking on the next batch.',
        },
        trigger: 'piggyback',
      },
    ],
  },
};
