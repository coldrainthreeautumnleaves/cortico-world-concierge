# Concierge

A growing toolbox for the Coopanion desktop pet. The first module is a shared **Memory** for the whole of Coopanion, with no per-session copies.

- **Memories**: the only source of truth, kept one entry at a time.
- **Knowledge base**: a local `concierge-knowledge.md` derived automatically from all memories; it is never edited separately. Deleting a memory removes only its derived section.
- **Automatic memory**: with the switch on, completed conversation turns wait in a pending queue. After 30 minutes of quiet — or right after Coopanion hands off/compresses the context — the raw transcript is archived, the active Coopanion model decides whether it is worth keeping, and a useful summary is distilled into a memory and re-indexed. Small talk and failed attempts are archived only.
- **Audio & video companion**: the 「音视频」 tab switches allow song/video lookup and a "listen together" mode (off by default). Coo can search music (NetEase / QQ Music), parse links, fetch lyrics, search Bilibili videos, read Bilibili danmaku, and read the current Windows media session (title, artist, progress, current lyric line). Every media event and `now_playing` result is labelled **live stream / recorded video / music** (words like 直播/直播间 count as live, while 回放/录播/切片 do not; remaining non-song media is treated as video) so Coo never treats a live stream like a replayable video or calls a video "live". With listen-together on, a new song or video is handed to Coo with its current lyric; for videos/live it attaches a **screenshot of the current screen** — right away for new media, then at most about every 2 minutes for the same content, because companionship is sound-first (system-audio transcripts carry the in-between comments). While the same song or video keeps playing it checks in again only about every 30 seconds (praise, roast, explain, joke, chat, comfort); all automatic companion talk (watch/listen/game) shares a 20-second cooldown, so it never chatters nonstop. It pauses ambient polling while you are chatting so it does not steal the turn. It can also transcribe and understand the actual system audio when 「听声音（系统环回）」 is on. A switch detected while cooling down is remembered until the next turn, and system-audio events carry the most recently recognized media plus a "just switched" note, so Coo does not keep answering for the previous song/video when Douyin reports no title or a constant title. For fixed-title apps like Douyin, Shazam re-checks the song about every 25 seconds so a newly started song is identified quickly; if the last check is older than about 40 seconds the heard prompt stops trusting the old lyrics instead of applying them to a different song.
- **Live & subtitles**: `concierge_media` can read Bilibili video subtitles and Bilibili live-room recent danmaku (public room API). Other platforms can still be watched through screen look / screenshots. `concierge_look` on the screen also runs **local Windows OCR** (Chinese `zh-Hans-CN`, no extra install, image stays on this computer) and returns recognised text with coarse positions (left/centre/right, top/middle/bottom); video/live media screenshots attach the same OCR text. That lets Coo read visible Douyin live-room chat on the right and floating video danmaku in the upper/middle area, while the prompt tells it to ignore buttons, settings and subtitles. While Douyin (or a Douyin browser tab) is in the foreground and listen-together/screen viewing are on, a background watcher also captures and OCRs the screen about every 5 seconds, collects newly appeared lines (right-side live chat or upper/middle floating danmaku) only while they are still on screen or were seen within about 8 seconds (stale ones are dropped so Coo does not answer danmaku after they are gone), and hands Coo up to six fresh candidates so Coo picks one or two by itself — no need to ask; fresh danmaku can be answered about every 10 seconds, while other ambient chat keeps the 20-second cooldown. By default "Read live comments automatically (simple mode)" is on: Concierge picks the live window itself (Live Companion / Livehime first, then Douyin, Bilibili, then live browser tabs), binds the default right-side comment column, and rebinds automatically when the app restarts or the window is reopened; manual window picking and crop selection are only needed for unusual layouts (under More settings). Bilibili desktop is supported too: the app's 桌面端直播间 window is auto-bound with its own default comment column (0.70/0.19/0.30/0.72), the main 哔哩哔哩 window is not treated as a live room, and while you watch a video in the Bilibili desktop main window or on a Bilibili video page in the browser, floating video danmaku on the foreground screen are read instead (the bound live room pauses meanwhile). For live rooms, the media panel also lets you bind the live window itself (Douyin, Douyin Live Companion, Bilibili Livehime): `src/live-capture.ps1` captures just that window with Windows.Graphics.Capture (so it works while covered or on another desktop; minimized windows cannot be captured), crops the selected comment column (default right-side interaction bar), runs local OCR, and `src/live-comments.ts` parses/classifies comments, waits for two consecutive frames before confirming a new one, and dedupes — then Coo picks one or two to answer by itself, about every 1.5 s per capture. No private platform API and not a full real-time danmaku feed. It also keeps an editable local comment memory (up to 500 comments, same sender+text within 10 minutes deduped; the latest 10 lines are included in Coo's context), reply weights per kind (chat 1 / gift 3 / follow 1.5 / enter 0 by default; weight 0 only shows and is not fed), capture/reply switches, your own nicknames to ignore, a manual "hand to Coo" action on each recently recognised comment, and pauses with an "ended / recap page" status after the live has finished. Nothing is typed or sent into the live room. The window-capture approach follows the MIT-licensed marketplace extension `cortico-world-live-comments` by yangcy123456.
- **Song recognition (听歌识曲)**: when the media-session title is only a site or live-room name (e.g. 「抖音直播」) with no artist, the companion can sample ~5–8 seconds of system loopback audio (5 seconds for automatic companion checks, 8 seconds for on-demand recognize), generate an audio fingerprint locally with the MIT-licensed `shazamio-core` WASM (only the fingerprint is sent, never raw audio), identify the real track via Shazam, then fetch lyrics from NetEase / QQ Music. The same is available on demand as `concierge_media` action `recognize`. Recognition is best-effort: talk/noise may return nothing and it says so.
- **Hearing (system audio)**: an optional 「听声音（系统环回）」 switch (off by default) uses WASAPI loopback (`loopback-capture`) to hear what the computer is playing; a phrase is cut at a natural pause (at least ~1 second, at most ~4 seconds), with up to 2 seconds of continuous speech carried across a cooldown boundary, and transcribed with Qwen3-ASR-1.7B (auto language: full-English speech stays English, while tiny isolated English fragments are skipped) (falling back to the free SenseVoiceSmall on errors) and handed to Coo as a `concierge.heard` event. The 「音视频」 tab now has its own **hearing transcription settings**: endpoint, model and API key. Endpoint/model left blank use `https://api.siliconflow.cn/v1/audio/transcriptions` and `Qwen/Qwen3-ASR-1.7B` (you can enter `FunAudioLLM/SenseVoiceSmall` for the free model); the key stays on this computer and, when blank, reuses the key from Index settings. `CONCIERGE_ASR_MODEL` still overrides the model. When Shazam has identified the current song and lyrics were fetched, the heard event carries the verified song plus a lyric reference so Coo checks fragments against the lyrics instead of calling each fragment a "new song". Silence is skipped, audio is not written to disk, Coo's own TTS is excluded to avoid loops, and capture is dropped while you are chatting. Media-session companion detection uses a persistent watcher so reads are near-instant instead of spawning PowerShell on every poll.
- **Review**: `concierge_review` checks local documents (headings, TODOs, unclosed code fences) and media files (ffprobe: codecs, resolution, audio/subtitle streams). It is read-only; edits still go through `concierge_system` with the user's consent.
- **Web search**: `concierge_web_search` fetches a short list of Baidu web results (title, snippet, link) so Coo can verify a song/game/story reference or add a bit of context while chatting around watching/listening; when nothing useful comes back it says so instead of making things up.
- **Bubble voice**: the 「朗读」 tab offers Edge neural voices (Xiaoxiao, Xiaoyi, Yunxi, Yunjian, Yunyang, Xiaobei, Xiaoni) with a preview button, a 0–100 volume slider and a speed selector (default 1.5×, 1.0–2.0×). Edge speech is streamed into ffplay so playback starts in ~0.6–1 s instead of waiting for the whole mp3. Bubbles are queued in order (FIFO, at most 4 waiting); only if the backlog exceeds 4 does the oldest waiting line get skipped, so normal bubbles are no longer dropped. When Edge briefly returns 429/timeouts it retries several times (total wait capped around 12 s) before falling back to the local Windows Chinese SAPI voice (Microsoft Huihui, no key needed); a fallback is logged as a warning because the voice sounds different.
- **Game companion**: the 「游戏」 tab switch (off by default) watches for a fullscreen game in the foreground (D3D fullscreen state, or a fullscreen window from a non-document/non-browser process). While one is active it mixes screen screenshots and system-audio reactions roughly **50/50**: after an audio comment the screen watcher gets the next turn (when 「听声音（系统环回）」 is on), and after a game-screen comment audio gets about 2.5 s of grace to take the next turn; if only one source is available it keeps using that one. Screenshots may be taken about every 8 seconds; cooldown is shared with the other companion modes. Windowed games and browsers are not auto-detected.
- **Shared and local**: stored in the Coopanion data directory. It never reads dsh-concierge data and never touches Coopanion's built-in profile or notes.
- Optional OpenAI-compatible embeddings enable semantic recall; keyword indexing works without them.

## Tools for Coo

| Tool | Purpose |
|---|---|
| `concierge_search` | Search memories by keyword / optional embeddings |
| `concierge_remember` | Save one fact or preference about the user |
| `concierge_add_knowledge` | Save a long document as one or more memories |
| `concierge_media` | Search music/Videos, parse links, lyrics, Bilibili video info/danmaku, Windows now-playing |
| `concierge_review` | Read-only document or media (ffprobe) review |
| `concierge_web_search` | Baidu web-search snippets for casual fact-checking/knowledge |

## Panel

World Extensions → "聚合管理" (Concierge): Memory adds, edits, deletes and searches memories; System holds companion/system switches; 音视频 holds music/video/live/subtitle, listen-together, and system-audio switches; 朗读 holds bubble TTS; 游戏 holds game companionship. Clearing memories on the Data tab also removes their derived knowledge sections.

## Install

In Coopanion: World Extensions → Extension Market → Manual install → enter the package name `cortico-world-concierge`, or search for Concierge once the market index catches up.

For local development, use Manual install → Install from local directory and restart the process after making changes.

## Development

```bash
npm install
npm test
npm run typecheck
npm run describe
```

Contract version: `cortico.api` 6. Entry point: `src/definition.ts`. Panel: `web/client.js`.

## Data

Files in the Coopanion data directory:

- `concierge-memory.json`
- `concierge-knowledge.md` (derived from memories)
- `concierge-auto-memory.json` (pending turns and last run status)
- `concierge-archive/YYYY-MM-DD.jsonl` (raw transcripts)

## License

MIT
