/** Coo 的工具声明（名字、描述、参数 schema）；world.ts 的各个 xxxTool() 负责具体实现。 */
import type { ToolDef } from 'cortico/core/types.ts';
import { DOC_CONTENT_MAX_CHARS, DOC_TITLE_MAX_CHARS, MEMORY_MAX_CHARS } from './store.ts';

export const CONCIERGE_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  {
    name: 'concierge_search',
    description:
      '在用户的记忆和知识库里按关键词查一查。用户问起你以前知道的事、他的偏好，或者他让你存过的资料时，先用它查；查不到就照实说没记住，不要编。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '要查的关键词或那句话。' },
      },
      required: ['query'],
    },
  },
  {
    name: 'concierge_remember',
    description:
      '记下一条关于用户的事实或偏好。只记用户明确告诉你、值得长期记住的一句话；寒暄、一次性的请求和你自己的猜测不要记。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: `要记的一句话，最多 ${MEMORY_MAX_CHARS} 字。` },
      },
      required: ['text'],
    },
  },
  {
    name: 'concierge_add_knowledge',
    description:
      '把一份完整资料存进用户的记忆（知识库由全部记忆自动索引生成，不单独存资料）。内容要整份给出，不要先摘要；太长会按段落拆成多条记忆；title 可选，会作为第一条的开头。',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: `资料标题，可不填；最多 ${DOC_TITLE_MAX_CHARS} 字。` },
        content: { type: 'string', description: `资料正文，整份原文；最多 ${DOC_CONTENT_MAX_CHARS} 个字符。` },
      },
      required: ['content'],
    },
  },
  {
    name: 'concierge_look',
    description:
      '看当前电脑屏幕。会同时返回本机 OCR 识别出的屏幕文字（含偏左/偏中/偏右的位置），可用来读直播聊天栏/弹幕、字幕和界面文字；如果附了截图也一起看，OCR 有错字时以画面为准。用户说“看看我的屏幕 / 弹幕在说什么 / 帮我看看哪里有问题”时用它。按实际看到的内容回答；看不清就说不清，不要编。',
    tags: ['read', 'snapshot'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'concierge_media',
    description:
      '音视频陪听陪看：搜歌/搜视频、取歌词、解析网易云音乐 / QQ音乐 / B站视频链接、读取视频信息/字幕/弹幕或B站直播间弹幕，读取这台电脑当前正在播放什么（音乐/视频/直播，now_playing 会标明媒体类型）、播到第几秒，也可以直接听系统声音识别正在放的歌（Shazam 音频指纹，不依赖播放器标题）。系统会自动识别前台是游戏/视频/直播/音乐并切换对应陪聊模式；想知道现在是什么场景用 scene。用户说“现在放的什么歌/视频 / 陪我听歌 / 陪我看看这个视频 / 这首歌好听吗 / 这歌词、字幕或弹幕什么意思 / 这个直播在聊什么 / 搜一下某首歌或视频”时用它；媒体标题只是抖音/直播站点名、用户问真实歌名时用 recognize。拿到歌曲、歌词、视频画面、字幕或弹幕之后，要像真人朋友一样有情绪地回应：觉得好听/好看就真心夸，不对味就吐槽，也可以接歌词/字幕/弹幕聊、开玩笑或安慰；不要只报工具结果，不要机械念清单。直播是实时的，别当录播猜剧情或说快进；视频不是直播，别叫错。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['now_playing', 'scene', 'search_music', 'lyrics', 'search_video', 'parse', 'danmaku', 'subtitles', 'live_danmaku', 'recognize'],
          description: 'now_playing=当前播放和歌词进度；scene=当前自动识别到的前台场景（游戏/视频/直播/音乐）及对应陪聊模式；search_music=搜歌；lyrics=取歌词；search_video=搜B站视频；parse=解析网易云/QQ音乐/B站分享链接；danmaku=读B站视频弹幕；subtitles=读B站视频字幕；live_danmaku=读B站直播间弹幕；recognize=听系统声音识曲（Shazam，不依赖媒体标题，约 8 秒）',
        },
        query: { type: 'string', description: '歌名、歌手、视频关键词或歌词片段；lyrics 不填时取当前正在播放歌曲的歌词' },
        url: { type: 'string', description: '网易云音乐、QQ 音乐、B站视频链接 / BV 号、B站直播间链接或房间号（parse / lyrics / danmaku / subtitles / live_danmaku 时用）' },
        platform: { type: 'string', enum: ['netease', 'qq'], description: '可选：只搜某个平台' },
        songId: { type: 'string', description: '可选：搜索结果的 id（网易云）或 mid（QQ）' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '搜索返回多少条（默认 6）；danmaku 返回多少条（默认 30）' },
        at: { type: 'number', minimum: 0, description: 'danmaku 用：要读视频第几秒附近的弹幕；不填就均匀抽样全片弹幕' },
        window: { type: 'number', minimum: 1, maximum: 120, description: 'danmaku 用：at 前后多少秒，默认 8 秒' },
      },
      required: ['action'],
    },
  },
  {
    name: 'concierge_web_search',
    description:
      '联网搜一下网页（百度搜索结果摘要）。聊到不熟的歌/歌手/影视/游戏/梗/常识，想补一句来龙去脉或核对信息时用它查一下，再用一两句口语自然聊，别把整页念出来；搜不准或没查到就照实说没查到，别编。搜索结果可能不完整，引用前先核对。',
    tags: ['read'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '要搜的关键词或问题；具体一点，比如「告五人 给你一瓶魔法药水 创作背景」' },
        limit: { type: 'integer', minimum: 1, maximum: 8, description: '返回几条摘要，默认 5' },
      },
      required: ['query'],
    },
  },
];

/** 按工具名取声明，避免依赖数组下标（改顺序就不会错位）。 */
export const TOOL_DECL_BY_NAME: Readonly<Record<string, Omit<ToolDef, 'handler'>>> = Object.fromEntries(
  CONCIERGE_TOOL_DECLS.map((decl) => [decl.name, decl]),
);
