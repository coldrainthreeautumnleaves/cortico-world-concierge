import type { WorldSection } from 'cortico/world.ts';

/** config.json 的 worlds.concierge 段。第一版没有可调项，只保留 enabled。 */
export interface ConciergeConfigSection extends WorldSection {}

export const CONCIERGE_DEFAULTS: ConciergeConfigSection = { enabled: false };
