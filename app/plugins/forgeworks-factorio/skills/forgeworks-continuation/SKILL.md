---
name: forgeworks-continuation
description: Use when the user sends "cont", "continue", "resume", "go" or "max batch" in a Factorio project, or asks for a development report — continue from the last checkpoint and answer in the Forgeworks report layout.
---

# Development continuation and the report layout

## Continuing

1. Read the last checkpoint (`factorio_checkpoint`) and the objectives; pick the next permitted change.
2. Make it, test it, check it and build it (see factorio-2-1-modding for the order).
3. If the user's message carries a "[Forgeworks native acceptance]" list, report those checks exactly as listed.

## Report layout (answer with exactly these sections)

```
**<Mod short name> <version> DEV: <one-line result>**

### Summary
One or two sentences: what changed and whether a new DEV ZIP was built.

### Changes
- `path/file.lua`: what changed, in player-visible terms where possible.

### Tests
| Check | Result |
|---|---|
| Focused Lua tests | Pass n/n |
| Full host suite | Pass n/n |
| Mod check (target 2.1) | Pass / Fail — reason |
| Native gameplay | Not run |

### Still open
- Native acceptance still PENDING: <checks, comma-separated>.
- Next objective: <one line>.
```

Attach the built ZIP. Keep it short: no tool-by-tool narration, no repeated tables. Test-only edits go under Changes but never into the changelog.
