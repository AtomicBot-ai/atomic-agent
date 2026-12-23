---
description: Prepare a STABLE release of the mod (strip dev payload, changelog, final ZIP)
argument-hint: "[version]"
---
Prepare the STABLE release (factorio-release skill). Version: $ARGUMENTS. Strip the dev and test payload, make sure no Lua requires a test module, write the changelog.txt block, run the mod check, build the release ZIP, run `factorio_mod_check` action `stable_audit` on it and then `factorio_aio` action `smoke` on the same ZIP, and report what was stripped, the audit result (blockers and commands for me to classify) and its SHA-256. A FAIL audit is a release blocker. Native acceptance stays as I reported it.
