/**
 * 会话结束后的自动记忆蒸馏。
 *
 * Coopanion 的 World 宿主没有直接暴露「调当前模型」的接口（cognition 目前也未实现），
 * 但扩展和 Coopanion 跑在同一台电脑上：直接读当前 activeProvider 的端点与模型配置，
 * 发一个独立的 Responses 请求。这样用的就是用户在 Coopanion 里已经配好的模型和密钥，
 * 不需要在 Concierge 里再填一遍。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface AutoMemoryModel {
  name: string;
  model: string;
  kind: string;
  baseUrl: string;
  secret: string;
  endpointPath: string;
  extraHeaders: Record<string, string>;
  extraBody: Record<string, unknown>;
}

export type AutoMemoryModelLookup =
  | { ok: true; config: AutoMemoryModel }
  | { ok: false; error: string };

export type DistillResult =
  | { ok: true; worth: boolean; title: string; summary: string; keywords: string[] }
  | { ok: false; error: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readJsonFile(file: string): Record<string, unknown> | null {
  try {
    if (!existsSync(file)) return null;
    return asRecord(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

/** 读 .env 里的 KEY=VALUE（支持引号和注释），只用于解析 provider 的 secret 引用。 */
function readDotEnvFile(file: string): Record<string, string> {
  const result: Record<string, string> = {};
  try {
    if (!existsSync(file)) return result;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }
      if (key) result[key] = value;
    }
  } catch {
    // Missing or unreadable .env is fine when the secret is a plain key.
  }
  return result;
}

/**
 * Coopanion 的 provider config 里 secret 可能是真实密钥，也可能是环境变量名
 * （例如 CORTICO_KEY_CODEFLOW，真实值在同目录 .env 里）。聊天时宿主会自己解析；
 * 扩展直连模型时必须先做同样的事，否则会把变量名当 Bearer token 发出去（401）。
 */
function resolveProviderSecret(
  rawSecret: string,
  env: Record<string, string | undefined>,
): { ok: true; secret: string } | { ok: false; error: string } {
  const value = rawSecret.trim();
  if (!value) return { ok: true, secret: '' };
  const explicit = /^(?:env:|\$\{)([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(value);
  if (explicit) {
    const name = explicit[1];
    const resolved = env[name];
    if (!resolved) return { ok: false, error: `provider 密钥引用的环境变量 ${name} 没有值。` };
    return { ok: true, secret: resolved };
  }
  if (/^[A-Z][A-Z0-9_]*$/.test(value) && env[value]) {
    return { ok: true, secret: env[value] };
  }
  return { ok: true, secret: value };
}

/** 从 Coopanion 的配置目录找到当前正在用的模型端点。 */
export function resolveAutoMemoryModel(dataDir: string): AutoMemoryModelLookup {
  // dataDir 一般是 <appData>/home/companion/data。
  const companionConfig = readJsonFile(resolve(dataDir, '..', 'config.json'));
  if (!companionConfig) {
    return { ok: false, error: '找不到 Coopanion 的 companion 配置，读不到当前模型。' };
  }
  const name = typeof companionConfig.activeProvider === 'string' ? companionConfig.activeProvider : '';
  if (!name) return { ok: false, error: 'Coopanion 还没有选择当前模型端点。' };

  const inlineProviders = asRecord(companionConfig.providers);
  const inline = inlineProviders ? asRecord(inlineProviders[name]) : null;
  const homeDir = resolve(dataDir, '..', '..');
  const providerDir = join(homeDir, 'providers', name);
  const providerConfig = inline ?? readJsonFile(join(providerDir, 'config.json'));
  if (!providerConfig) {
    return { ok: false, error: `找不到模型端点「${name}」的配置。` };
  }
  const kind = typeof providerConfig.kind === 'string' ? providerConfig.kind : '';
  const baseUrl = typeof providerConfig.baseUrl === 'string' ? providerConfig.baseUrl.trim() : '';
  const spec = asRecord(providerConfig.spec);
  const model = spec && typeof spec.model === 'string' ? spec.model.trim() : '';
  if (!baseUrl || !model) {
    return { ok: false, error: `模型端点「${name}」还没有配好地址或模型。` };
  }
  if (kind !== 'openai-responses-compat') {
    return { ok: false, error: `模型端点「${name}」的类型是 ${kind || '未知'}，暂不支持自动整理。` };
  }
  const options = asRecord(providerConfig.options) ?? {};
  const endpointPath =
    typeof options.endpointPath === 'string' && options.endpointPath.startsWith('/')
      ? options.endpointPath
      : '/responses';
  const extraHeaders: Record<string, string> = {};
  const headerRecord = asRecord(options.extraHeaders);
  if (headerRecord) {
    for (const [key, value] of Object.entries(headerRecord)) {
      if (typeof value === 'string') extraHeaders[key] = value;
    }
  }
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...readDotEnvFile(join(homeDir, 'companion', '.env')),
    ...readDotEnvFile(join(providerDir, '.env')),
  };
  const resolvedSecret = resolveProviderSecret(
    typeof providerConfig.secret === 'string' ? providerConfig.secret : '',
    env,
  );
  if (!resolvedSecret.ok) return { ok: false, error: resolvedSecret.error };
  return {
    ok: true,
    config: {
      name,
      model,
      kind,
      baseUrl,
      secret: resolvedSecret.secret,
      endpointPath,
      extraHeaders,
      extraBody: asRecord(options.extraBody) ?? {},
    },
  };
}

/* 蒸馏提示词：先判断值不值得记，值得才给标题和摘要。 */
export function buildDistillPrompt(transcript: string, userName = '用户'): string {
  const who = userName && userName !== '用户' ? `用户（${userName}）` : '用户';
  return `下面是一段${who}和桌面伙伴 Coo 的对话。判断其中有没有值得长期保留的内容。

**值得保留**：
- 用户明确表达的偏好、习惯、约定（「以后都用 pnpm」「不要动 X」）
- 做出的决定和原因
- 配置值、路径、命令、API 名称这类具体事实
- 踩过的坑和它的根因
- 用户纠正过的错误认知

**不值得保留**：
- 寒暄、确认、闲聊
- 一次性的任务细节（「帮我看看这个文件」）
- 失败的尝试和报错堆栈本身
- Coo 自己的推理过程
- 已经在别处（比如项目文档）记录过的内容

如果有值得保留的，输出 JSON：
{"worth": true, "title": "20 字内的标题", "summary": "200 字内的摘要，只写事实；称呼双方用「${userName}」和「Coo」，不要叫「助手」，不写「用户希望」这类套话", "keywords": ["3-5 个关键词"]}

如果没有，输出：
{"worth": false}

只输出 JSON，不要别的。

对话：
${transcript}`;
}

function extractJsonObject(text: string): Record<string, unknown> | null {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            return asRecord(JSON.parse(text.slice(start, i + 1)));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

export function parseDistillOutput(content: string): DistillResult {
  const text = String(content ?? '').trim();
  if (!text) return { ok: false, error: '蒸馏返回空内容' };
  const parsed = extractJsonObject(text);
  if (!parsed) return { ok: false, error: '蒸馏返回里没有可解析的 JSON' };
  if (parsed.worth !== true) return { ok: true, worth: false, title: '', summary: '', keywords: [] };
  const title = String(parsed.title ?? '').trim();
  const summary = String(parsed.summary ?? '').trim();
  if (!title || !summary) return { ok: true, worth: false, title: '', summary: '', keywords: [] };
  return {
    ok: true,
    worth: true,
    title: title.slice(0, 120),
    summary: summary.slice(0, 2000),
    keywords: Array.isArray(parsed.keywords)
      ? parsed.keywords.map(String).filter(Boolean).slice(0, 8)
      : [],
  };
}

function responseText(data: unknown): string {
  const record = asRecord(data);
  if (!record) return '';
  if (typeof record.output_text === 'string' && record.output_text.trim()) return record.output_text;
  const parts: string[] = [];
  if (Array.isArray(record.output)) {
    for (const item of record.output) {
      const row = asRecord(item);
      if (!row) continue;
      if (row.type === 'output_text' && typeof row.text === 'string') {
        parts.push(row.text);
        continue;
      }
      if (row.type !== 'message' || !Array.isArray(row.content)) continue;
      for (const content of row.content) {
        const block = asRecord(content);
        if (!block) continue;
        if ((block.type === 'output_text' || block.type === 'text') && typeof block.text === 'string') {
          parts.push(block.text);
        }
      }
    }
  }
  return parts.join('\n');
}

export async function distillTranscriptWithCoopanion(
  dataDir: string,
  transcript: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DistillResult> {
  const lookup = resolveAutoMemoryModel(dataDir);
  if (!lookup.ok) return { ok: false, error: lookup.error };
  const config = lookup.config;
  const url = `${config.baseUrl.replace(/\/+$/, '')}${config.endpointPath}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...config.extraHeaders,
  };
  if (config.secret) headers.Authorization = `Bearer ${config.secret}`;
  const body: Record<string, unknown> = {
    ...config.extraBody,
    model: config.model,
    input: buildDistillPrompt(transcript),
    store: false,
    stream: false,
    max_output_tokens: 2000,
  };
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    const raw = await response.text();
    if (!response.ok) {
      return { ok: false, error: `模型接口返回 HTTP ${response.status}：${raw.slice(0, 300) || '空响应'}` };
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, error: '模型接口返回的不是 JSON。' };
    }
    return parseDistillOutput(responseText(data));
  } catch (error) {
    return { ok: false, error: `模型调用失败：${error instanceof Error ? error.message : String(error)}` };
  }
}
