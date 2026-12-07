# Starter suggestions

Status: current
Owner: src/starter-suggestions/

Three first tasks for the empty chat, built from the working folder (ATO-4566): "Sort the 214 files in Downloads", "Explain this project", "Summarise the 12 PDFs here". Shown by the TUI splash ([splash-banner.tsx](../tui/chat/splash-banner.tsx)) and, through `GET /api/starter-suggestions?dir=` ([route-starter-suggestions.ts](../http/route-starter-suggestions.ts)), by the desktop's starter cards.

Privacy contract, pinned by the tests:

- Only the names at the top of the folder are read ([list-folder-names.ts](list-folder-names.ts)): no file is opened, no subfolder entered, no symlink followed, and reading stops at `FOLDER_LISTING_CAP` entries.
- The home folder, any folder above it and a filesystem root are never listed: they get the generic suggestions ([suggest-starters-for-folder.ts](suggest-starters-for-folder.ts) `isBroadFolder`).
- No model call. Nothing here leaves the machine; analytics counts only that suggestions were shown (`starter_suggestion_shown`, no properties, see [analytics README](../analytics/README.md)).
- Names that reach a title pass through [display-name.ts](display-name.ts): control characters stripped, length capped.

The builder ([build-starter-suggestions.ts](build-starter-suggestions.ts)) is pure: rules in a fixed order, each at most once, padded from the generic list to exactly three. Picking a suggestion fills the composer; it never sends.
