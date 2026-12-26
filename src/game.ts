/** 游戏陪伴：看前台是不是全屏游戏（Windows）。 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GAME_STATE_SCRIPT = fileURLToPath(new URL('./game-state.ps1', import.meta.url));

export interface ForegroundState {
  active: boolean;
  process: string;
  title: string;
  fullscreen: boolean;
  state: number;
  width: number;
  height: number;
}

const NOT_GAMES = new Set([
  'explorer',
  'code',
  'coopanion',
  'powershell',
  'pwsh',
  'cmd',
  'windowsterminal',
  'notepad',
  'chrome',
  'msedge',
  'firefox',
  'opera',
  'brave',
  'muyu',
  'douyin',
  'electron.app.douyin',
  'vlc',
  'mpv',
  'wechat',
  'qq',
  'devenv',
  'word',
  'excel',
  'powerpnt',
]);

export async function readForegroundState(): Promise<ForegroundState | null> {
  if (process.platform !== 'win32') return null;
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', GAME_STATE_SCRIPT],
    { timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024, encoding: 'utf8' },
  );
  const raw = String(stdout ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  const line = raw.split(/\r?\n/).filter(Boolean).pop() ?? '';
  try {
    const parsed = JSON.parse(line) as Partial<ForegroundState>;
    if (!parsed.active) return null;
    return {
      active: true,
      process: typeof parsed.process === 'string' ? parsed.process : '',
      title: typeof parsed.title === 'string' ? parsed.title : '',
      fullscreen: parsed.fullscreen === true,
      state: typeof parsed.state === 'number' ? parsed.state : 0,
      width: typeof parsed.width === 'number' ? parsed.width : 0,
      height: typeof parsed.height === 'number' ? parsed.height : 0,
    };
  } catch {
    return null;
  }
}

/** 全屏 D3D（状态 3）或全屏且不是已知非游戏应用时，认为是游戏。 */
export function isGameForeground(state: ForegroundState): boolean {
  if (!state.active) return false;
  const process = state.process.trim().toLowerCase();
  if (process && NOT_GAMES.has(process)) return false;
  if (state.state === 3) return true;
  return state.fullscreen && Boolean(process || state.title);
}
