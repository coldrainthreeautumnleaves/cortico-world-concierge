import { describeTools, type WorldDefinition } from 'cortico/world.ts';
import { CONCIERGE_DEFAULTS, type ConciergeConfigSection } from './config.ts';
import { CONCIERGE_TOOL_DECLS, ConciergeWorld } from './world.ts';

export const CONCIERGE: WorldDefinition<ConciergeConfigSection> = {
  id: 'concierge',
  label: 'Concierge',
  defaults: () => ({ ...CONCIERGE_DEFAULTS }),
  create: (ctx) => new ConciergeWorld({ dataDir: ctx.dataDir }),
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
    events: [],
  },
};
