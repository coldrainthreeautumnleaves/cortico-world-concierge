import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolCallContext } from 'cortico/core/types.ts';
import { fakeWorldContext } from 'cortico/extensions/dry-mount.ts';
import { CONCIERGE } from '../src/definition.ts';
import type { ConciergeWorld } from '../src/world.ts';
import { FakeHost } from './helpers/fake-host.ts';

let scratchDir: string;

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), 'concierge-world-'));
});

afterEach(() => {
  rmSync(scratchDir, { recursive: true, force: true });
});

const call = {} as ToolCallContext;

function makeWorld(): ConciergeWorld {
  const world = CONCIERGE.create(fakeWorldContext(CONCIERGE, { scratchDir })) as ConciergeWorld;
  // 场景自动识别默认开启；单测里默认关掉，免得每个用例都去读真实前台窗口（场景用例自己打开并模拟桌面）。
  world.settings = world.store.writeSettings({ sceneAuto: false });
  return world;
}

function tool(world: ConciergeWorld, name: string) {
  const found = world.tools().find((entry) => entry.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

async function invoke(world: ConciergeWorld, method: string, arg?: unknown): Promise<any> {
  const ui = world.webUi('zh');
  if (!ui.invoke) throw new Error('missing invoke');
  return ui.invoke('notebook', method, arg === undefined ? [] : [arg]);
}

describe('Concierge World', () => {
  it('不再提供键鼠控制、系统级文件操作、本地文件/复核工具（键鼠交给官方 CUA）', () => {
    const world = makeWorld();
    const names = world.tools().map((entry) => entry.name);
    for (const removed of ['concierge_control', 'concierge_system', 'concierge_files', 'concierge_review']) {
      expect(names).not.toContain(removed);
    }
    expect(names).toContain('concierge_look');
    expect(names).toContain('concierge_media');
  });

  it('陪看工具：看屏返回图片与 OCR，默认未允许看屏幕时拒绝', async () => {
    const world = makeWorld();
    const host = new FakeHost();
    (host.modelFacts as unknown as { accepts: (mime: string) => boolean }).accepts = () => true;
    await world.start(host);
    const fakeDesktop = {
      captureScreen: async () => ({
        bytes: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        width: 1600,
        height: 1000,
        screenWidth: 2560,
        screenHeight: 1600,
        originX: 0,
        originY: 0,
      }),
      close: () => {},
    };
    (world as unknown as { desktop: unknown }).desktop = fakeDesktop;
    (world as unknown as { ocrScreenFrame: () => Promise<string> }).ocrScreenFrame = async () =>
      '屏幕 OCR 文字（测试）';
    await invoke(world, 'saveSettings', { companionScreen: false });
    await expect(tool(world, 'concierge_look').handler({}, call)).rejects.toThrow(/开关还没打开/);
    await invoke(world, 'saveSettings', { companionScreen: true });
    const look = (await tool(world, 'concierge_look').handler({}, call)) as {
      text: string;
      blobs?: Array<{ mime: string }>;
    };
    expect(look.text).toContain('1600×1000');
    expect(look.text).toContain('屏幕 OCR 文字（测试）');
    expect(look.blobs?.[0]?.mime).toBe('image/jpeg');
    await world.stop();
  });
});
