/** 气泡朗读：把 Coo 的 pet_say 文本交给 Windows 本机中文语音读出来。 */
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const TTS_SCRIPT = fileURLToPath(new URL('./tts.ps1', import.meta.url));

/** 去掉舞台说明、动作标签和 Markdown 符号，只留下适合朗读的文字。 */
export function cleanSpeechText(raw: string): string {
  return String(raw ?? '')
    .replace(/【[^】]*】/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/[*_~#>|]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function speakText(raw: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const text = cleanSpeechText(raw);
  if (!text) return false;
  const base64 = Buffer.from(text, 'utf8').toString('base64');
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', TTS_SCRIPT, base64],
      { timeout: 120_000, windowsHide: true, maxBuffer: 256 * 1024, encoding: 'utf8' },
    );
    return true;
  } catch {
    return false;
  }
}
