/** 轻量联网搜索：抓百度搜索结果页的标题/摘要（只取给模型看的文本，不下载页面正文）。 */

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, code: string) => {
    const lower = code.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'nbsp') return ' ';
    const value = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : match;
  });
}

function stripHtml(value: string): string {
  return decodeEntities(
    value
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/?(?:p|div|li|br|h[1-6]|tr|td|section|article)[^>]*>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseBaiduResults(html: string, limit = 5): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const h3Re = /<h3[^>]*>([\s\S]*?)<\/h3>/gi;
  const matches = [...html.matchAll(h3Re)];
  for (let i = 0; i < matches.length && results.length < limit; i += 1) {
    const match = matches[i]!;
    const anchor = match[1]!.match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const title = stripHtml(anchor[2]!);
    if (!title) continue;
    const url = decodeEntities(anchor[1]!);
    const start = (match.index ?? 0) + (match[0]?.length ?? 0);
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? html.length) : Math.min(html.length, start + 12_000);
    const chunk = html.slice(start, end);
    let snippet = '';
    const paragraphRe = /<p[^>]*class="[^"]*(?:sc-paragraph|content-right|c-abstract|summary-text|abstract)[^"]*"[^>]*>([\s\S]*?)<\/p>/gi;
    let paragraph: RegExpExecArray | null;
    while ((paragraph = paragraphRe.exec(chunk))) {
      const text = stripHtml(paragraph[1]!);
      if (text.length >= 8) {
        snippet = text;
        break;
      }
    }
    if (!snippet) {
      const fallback = chunk.match(/<div[^>]*class="[^"]*(?:c-abstract|summary-text)[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      if (fallback) snippet = stripHtml(fallback[1]!);
    }
    results.push({ title, url, snippet: snippet.slice(0, 280) });
  }
  return results;
}

export async function webSearch(
  query: string,
  limit = 5,
  fetchImpl: typeof fetch = fetch,
): Promise<WebSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const count = Math.max(1, Math.min(10, Math.round(limit)));
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(trimmed)}&rn=${count}`;
  const response = await fetchImpl(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  return parseBaiduResults(await response.text(), count);
}
