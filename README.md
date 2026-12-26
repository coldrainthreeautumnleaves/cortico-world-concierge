# Concierge

A growing toolbox for the Coopanion desktop pet. The first module is a shared **Memory** for the whole of Coopanion, with no per-session copies.

- **Memories**: the only source of truth, kept one entry at a time.
- **Knowledge base**: a local `concierge-knowledge.md` derived automatically from all memories; it is never edited separately. Deleting a memory removes only its derived section.
- **Automatic memory**: with the switch on, completed conversation turns wait in a pending queue. After 30 minutes of quiet, the raw transcript is archived, the active Coopanion model decides whether it is worth keeping, and a useful summary is distilled into a memory and re-indexed. Small talk and failed attempts are archived only.
- **Shared and local**: stored in the Coopanion data directory. It never reads dsh-concierge data and never touches Coopanion's built-in profile or notes.
- Optional OpenAI-compatible embeddings enable semantic recall; keyword indexing works without them.

## Tools for Coo

| Tool | Purpose |
|---|---|
| `concierge_search` | Search memories by keyword / optional embeddings |
| `concierge_remember` | Save one fact or preference about the user |
| `concierge_add_knowledge` | Save a long document as one or more memories |

## Panel

World Extensions → "聚合管理" (Concierge) → Memory: one page to add, edit, delete and search memories. The toolbar shows the auto-memory queue, can file pending turns immediately, and the System tab holds companion/system switches. Clearing memories on the Data tab also removes their derived knowledge sections.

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
