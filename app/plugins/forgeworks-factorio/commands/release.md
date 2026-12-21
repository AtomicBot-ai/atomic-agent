---
description: Prepare a STABLE release of the mod (strip dev payload, changelog, final ZIP)
argument-hint: "[version]"
---
Prepare the STABLE release (factorio-release skill). Version: $ARGUMENTS. Strip the dev and test payload, make sure no Lua requires a test module, write the changelog.txt block, run the mod check, build the release ZIP and report what was stripped and its SHA-256. Native acceptance stays as I reported it.
