/** thinking：从 world.ts 拆出的功能模块。 */
import type { ConciergeWorld } from './world.ts';

import { readFileSync } from 'node:fs';

import { resolve } from 'node:path';

export function clearThinkingTimerImpl(self: ConciergeWorld): void {
    if (self.smartThinkingOffTimer) {
      clearTimeout(self.smartThinkingOffTimer);
      self.smartThinkingOffTimer = null;
    }
  }

export function scheduleThinkingOffImpl(self: ConciergeWorld): void {
    if (!self.settings.smartThinking) return;
    self.clearThinkingTimer();
    const timer = setTimeout(() => {
      self.smartThinkingOffTimer = null;
      void self.applyHostThinking(false);
    }, 1_500);
    timer.unref?.();
    self.smartThinkingOffTimer = timer;
  }

export function looksLikeComplexRequestImpl(self: ConciergeWorld, text: string): boolean {
    const t = String(text ?? '').trim();
    if (!t) return false;
    if (t.length >= 140) return true;
    if (t.includes('```')) return true;
    return /为什么|为何|如何|怎么(?:做|写|实现|解决|理解|分析|设计|弄|用|才能|改|查|办)|怎样(?:做|写|实现|解决|分析|设计)|帮我(?:写|改|分析|看|查|设计|实现|解决|优化|翻译|总结|检查|审查)|请(?:帮|你)?(?:写|改|分析|解释|设计|实现|优化|翻译|总结|检查|审查)|分析|解释|说明一下|对比|比较|区别|原理|证明|推导|计算|设计|方案|架构|代码|函数|脚本|报错|错误|异常|调试|优化|重构|实现|总结|规划|步骤|教程|翻译|检查|审查|看看这|这段|review|explain|why|how\s+to|debug|error|code|analyz|design|plan|compare|summar/i.test(t);
  }

export function maybeSwitchThinkingForTurnImpl(self: ConciergeWorld): void {
    if (!self.settings.smartThinking) return;
    self.clearThinkingTimer();
    const message = self.latestUserMessage(self.smartThinkingLastUserCursor);
    if (!message) {
      void self.applyHostThinking(false);
      return;
    }
    self.smartThinkingLastUserCursor = message.cursor;
    void self.applyHostThinking(self.looksLikeComplexRequest(message.text));
  }

export function smartThinkingPortImpl(self: ConciergeWorld): number | null {
    const now = Date.now();
    if (self.smartThinkingPortCache && now - self.smartThinkingPortCache.at < 60_000) {
      return self.smartThinkingPortCache.port;
    }
    let port: number | null = null;
    try {
      const cfg = JSON.parse(readFileSync(resolve(self.store.dataDir, '..', 'config.json'), 'utf8')) as {
        web?: { port?: unknown };
      };
      const value = Number(cfg.web?.port);
      if (Number.isInteger(value) && value > 0) port = value;
    } catch {
      // 读不到宿主配置（比如测试环境）就不动宿主设置。
    }
    self.smartThinkingPortCache = { port, at: now };
    return port;
  }

export async function applyHostThinkingImpl(self: ConciergeWorld, on: boolean): Promise<void> {
    if (!self.settings.smartThinking || self.smartThinkingBusy) return;
    if (self.smartThinkingApplied === on) return;
    self.smartThinkingBusy = true;
    try {
      const port = self.smartThinkingPort();
      if (port === null) return;
      const base = `http://127.0.0.1:${port}`;
      let name = self.smartThinkingProvider ?? '';
      if (!name) {
        const listRes = await fetch(`${base}/api/providers`, { signal: AbortSignal.timeout(3_000) });
        if (!listRes.ok) return;
        const list = (await listRes.json()) as { active?: unknown };
        name = typeof list.active === 'string' ? list.active : '';
        if (name) self.smartThinkingProvider = name;
      }
      if (!name) return;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const detailRes = await fetch(`${base}/api/providers/${encodeURIComponent(name)}`, {
          signal: AbortSignal.timeout(3_000),
        });
        if (!detailRes.ok) {
          // 供应商可能被改名/删除：下次重新读当前激活的供应商。
          self.smartThinkingProvider = null;
          return;
        }
        const detail = (await detailRes.json()) as {
          entry?: { kind?: unknown; spec?: { thinking?: unknown; reasoningEffort?: unknown } };
          revision?: unknown;
        };
        const entry = detail.entry;
        if (!entry || entry.kind !== 'openai-responses-compat' || typeof entry.spec?.thinking !== 'boolean') return;
        if (entry.spec.thinking === on) {
          self.smartThinkingApplied = on;
          return;
        }
        const spec = { ...entry.spec, thinking: on };
        if (on) {
          // 打开思考时用较低的推理强度，别让简单问题想太久。
          if (typeof spec.reasoningEffort !== 'string' || !spec.reasoningEffort.trim()) spec.reasoningEffort = 'low';
        } else {
          delete spec.reasoningEffort;
        }
        const saveRes = await fetch(`${base}/api/providers/${encodeURIComponent(name)}/save`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, entry: { ...entry, spec }, expectedRevision: detail.revision }),
          signal: AbortSignal.timeout(5_000),
        });
        if (saveRes.ok) {
          self.smartThinkingApplied = on;
          return;
        }
        // 版本冲突（用户刚好在改配置）就重新读一次再试。
      }
    } catch {
      // 宿主本地 API 不可用时静默忽略，不影响陪聊。
    } finally {
      self.smartThinkingBusy = false;
    }
  }
