/** 包入口：默认导出 WorldDefinition，加载器按 cortico.kind === 'world' 认它。 */
import { CONCIERGE } from './definition.ts';

export default CONCIERGE;
export { CONCIERGE };
export type { ConciergeConfigSection } from './config.ts';
