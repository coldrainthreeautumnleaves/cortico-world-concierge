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

/** 低分辨率灰度画面采样：用来快速判断游戏画面有没有明显变化。 */
export interface ScreenSample {
  width: number;
  height: number;
  /** 按行排列的灰度值（0–255），长度 = width * height。 */
  gray: number[];
}

export interface SceneChangeResult {
  changed: boolean;
  /** 全部采样格的平均绝对灰度差（0–255）。 */
  score: number;
  /** 灰度差达到 24 的采样格占比。 */
  changedRatio: number;
}

/** 画面明显变化的判定：平均差达到 5，或至少 8% 的采样格发生了明显变化。 */
export const SCENE_CHANGE_MEAN = 5;
export const SCENE_CHANGE_RATIO = 0.08;

/**
 * 比较前后两帧低分辨率灰度采样。首次没有基准、尺寸变了、或画面变化达到阈值时算“变了”。
 * 空采样（截图失败）不算变化，避免把没画面当成新画面。
 */
export function compareScreenSamples(previous: ScreenSample | null, next: ScreenSample): SceneChangeResult {
  const total = next.gray.length;
  if (total === 0) return { changed: false, score: 0, changedRatio: 0 };
  if (
    !previous ||
    previous.width !== next.width ||
    previous.height !== next.height ||
    previous.gray.length !== total
  ) {
    return { changed: true, score: 255, changedRatio: 1 };
  }
  let sum = 0;
  let changedCells = 0;
  for (let i = 0; i < total; i += 1) {
    const diff = Math.abs((previous.gray[i] ?? 0) - (next.gray[i] ?? 0));
    sum += diff;
    if (diff >= 24) changedCells += 1;
  }
  const score = sum / total;
  const changedRatio = changedCells / total;
  return { changed: score >= SCENE_CHANGE_MEAN || changedRatio >= SCENE_CHANGE_RATIO, score, changedRatio };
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
  'deepseek harness',
  'douyin_widget',
  // 系统截图 / 覆盖层 / 启动器不是游戏：它们也可能占满全屏并让 SHQueryUserNotificationState 报 D3D 全屏。
  'snippingtool',
  'screenclippinghost',
  'screensketch',
  'snipsketch',
  'platformprocess',
  'uiplatform',
  'msedgewebview2',
  'applicationframehost',
  'shellexperiencehost',
  'searchhost',
  'startmenuexperiencehost',
  'lockapp',
  'systemsettings',
  'taskmgr',
  'pickerhost',
  'gamebar',
  'xboxgamebar',
]);

/** 已知不是游戏的应用进程前缀（主进程/子进程名称可能带后缀，如 douyin_widget）。 */
const NOT_GAME_PREFIXES = [
  'douyin',
  'bytedance',
  'electron.app.douyin',
  'bilibili',
  '哔哩哔哩',
  'kuaishou',
  'qqmusic',
  'cloudmusic',
  'weixin',
  'wechat',
  'coopanion',
  'deepseek harness',
  'cortico',
  'snippingtool',
  'screenclipping',
  'screensketch',
  'snipsketch',
  'platformprocess',
  'uiplatform',
  'gamebar',
  'xboxgamebar',
  'launcher',
  'installer',
  'updater',
];

/** 截图工具 / 覆盖层 / 启动器的窗口标题：即使进程名认不出也不算游戏。 */
const NOT_GAME_TITLE = /截图工具|截图覆盖|Snipping Tool|Screen Clipping|屏幕截图|截图与草图|Snip\s*&\s*Sketch|Snip and Sketch/i;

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
  if (
    process &&
    (NOT_GAMES.has(process) || NOT_GAME_PREFIXES.some((name) => process === name || process.startsWith(name)))
  ) {
    return false;
  }
  if (NOT_GAME_TITLE.test(state.title || '')) return false;
  if (state.state === 3) return true;
  return state.fullscreen && Boolean(process || state.title);
}

/**
 * 画面是不是几乎纯色（白屏 / 黑屏 / 加载占位 / 淡入淡出）：
 * 灰度方差太小就认为没有可看的画面，别拿它当"当前画面"递给 Coo。
 */
export function isBlankScreenSample(sample: ScreenSample | null | undefined): boolean {
  const gray = sample?.gray;
  if (!gray || gray.length === 0) return false;
  let sum = 0;
  let sumSq = 0;
  for (const value of gray) {
    sum += value;
    sumSq += value * value;
  }
  const mean = sum / gray.length;
  const variance = sumSq / gray.length - mean * mean;
  const std = Math.sqrt(Math.max(0, variance));
  // 几乎纯色，而且是很亮（白屏/加载占位）或很暗（黑屏/转场）：才算空白画面。
  return std < 6 && (mean > 225 || mean < 20);
}
