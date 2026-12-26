# Concierge

A growing toolbox for the Coopanion desktop pet. The first module is **Memory & Knowledge**: one shared memory and one knowledge base for the whole of Coopanion, with no per-session copies.

- **Memories**: one line each, for facts and preferences about you.
- **Knowledge base**: whole documents, searched by keyword.
- **Local only**: stored in the Coopanion data directory. It never reads dsh-concierge data and never touches Coopanion's built-in profile or notes.
- No embeddings, no auto-memory, no multiple libraries.

## Tools for Coo

| Tool | Purpose |
|---|---|
| `concierge_search` | Search the memories and knowledge base by keyword |
| `concierge_remember` | Save one fact or preference about the user |
| `concierge_add_knowledge` | Add a complete document to the knowledge base |

## Panel

World Extensions → Concierge → "Memory & Knowledge": one page to add, edit, delete and search memories and documents. Each store can also be cleared on the Data tab.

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

Plain JSON files in the Coopanion data directory:

- `concierge-memory.json`
- `concierge-knowledge.json`

## License

MIT
