/** 可选的 OpenAI 兼容 embeddings 客户端：配了才走语义检索，没配就继续关键词。 */

export interface EmbeddingConfig {
  url: string;
  model: string;
  key: string;
}

const REQUEST_TIMEOUT_MS = 30_000;

/** 只填到 /v1 也行；已经是 …/embeddings 的完整地址也认。 */
export function embeddingEndpoint(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/\/embeddings(?:\?.*)?$/i.test(trimmed)) return trimmed;
  return `${trimmed.replace(/\/+$/u, '')}/embeddings`;
}

/** 调用 embeddings 接口，返回与输入同序的向量。 */
export async function embedTexts(config: EmbeddingConfig, inputs: string[]): Promise<number[][]> {
  if (inputs.length === 0) return [];
  const endpoint = embeddingEndpoint(config.url);
  if (!endpoint) throw new Error('还没有填 embedding 接口地址。');
  if (!config.model.trim()) throw new Error('还没有填 embedding 模型名。');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
      },
      body: JSON.stringify({ model: config.model, input: inputs }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(`连不上 embedding 接口：${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`embedding 接口回来的不是 JSON（HTTP ${response.status}）。`);
  }
  if (!response.ok) {
    const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    const message =
      (record.error && typeof record.error === 'object' && (record.error as Record<string, unknown>).message) ||
      record.message ||
      text.slice(0, 200);
    throw new Error(`embedding 接口返回 HTTP ${response.status}：${String(message)}`);
  }
  const rows = (parsed as { data?: unknown }).data;
  if (!Array.isArray(rows)) throw new Error('embedding 接口没有返回 data 数组。');
  if (rows.length !== inputs.length) {
    throw new Error(`embedding 返回条数不对：发了 ${inputs.length} 条，回来 ${rows.length} 条。`);
  }
  const indexed = rows.map((row, position) => ({ row, position }));
  indexed.sort((a, b) => {
    const ai = (a.row as { index?: number }).index ?? a.position;
    const bi = (b.row as { index?: number }).index ?? b.position;
    return ai - bi;
  });
  let dim = 0;
  const vectors: number[][] = [];
  for (const { row } of indexed) {
    const vec = (row as { embedding?: unknown }).embedding;
    if (!Array.isArray(vec) || vec.some((value) => typeof value !== 'number')) {
      throw new Error('embedding 返回的数据格式不对：embedding 应该是数字数组。');
    }
    if (dim === 0) dim = vec.length;
    if (vec.length !== dim) throw new Error('embedding 返回的向量维度不一致。');
    vectors.push(vec as number[]);
  }
  return vectors;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
