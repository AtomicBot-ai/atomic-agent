# Forgeworks AI Linux release candidate

This x86_64 build retains the upstream 0.0.14 version. Close Forgeworks AI completely, including its tray icon. Run these commands in Bash from the extracted folder. Keep the folder for rollback.

1. Run `sha256sum -c SHA256SUMS` to verify the AppImage.
2. Run `bash trial.sh` to launch with a temporary home and preferences. This leaves your installed executable in place. The trial profile is deleted on exit. It is not a sandbox. Avoid editing real projects, downloading models or saving important data in this trial.
3. After a successful launch, quit the trial. Run `bash update.sh` for an existing install or `bash install.sh` for a new one. Start with `~/.local/bin/forgeworks-ai`. Your normal profile and model settings are used again.
4. Check a local chat, a disposable project and a linked file before switching daily work. Confirm the intended GPU is in use. This build has not been qualified on a Radeon RX 9070 XT.

If the update fails, quit the app and run `bash rollback.sh` to restore the last different executable saved by the installer. The rollback leaves models, chats and project data unchanged. Back up important project files and profile data separately before updating. A first installation has no previous executable. Run `bash uninstall.sh` to remove the installation and keep the profile.

## Interrupted work

From the original project chat menu, open **Split into worker chats**. Choose **Resume in existing copy** for a stopped or failed worker. This starts another model turn in the worker chat with its retained files. Inspect partial results first. External actions may already have happened. Completed jobs are excluded.

## Learning and privacy

Chatting does not retrain the model. Saved project sources provide additional context when enabled. Linked files refresh on retrieval. ZIP imports are snapshots. Excerpts can be sent to the selected cloud provider if you choose one. Use a local model for local inference.

## Project lessons

In Edit project → Project Sources → Project lessons, add a lesson or select a recent worker result. A worker report is a suggestion and can contain mistakes or private details. Review its text and category, check Use in project chats, enable automatic project sources, then save. Matching uses shared words. Conventions are eligible even without a match. Up to three entries fit in a turn. Disable or remove entries here to stop future retrieval. Previously sent messages may still contain them.

The previous release does not understand lessons. If you roll back, avoid editing project sources with the older version because saving there can discard the new fields.

## Local FLUX and ZIP development

Open Edit project → Project Sources. Choose a ZIP for a text snapshot, or use Extract ZIP for development to create a fresh Imported-* folder immediately. Cancelling the editor leaves extracted files in place. Development extraction accepts up to 500 MiB compressed, 1 GiB expanded and 10,000 entries. It skips hidden and certain generated or sensitive paths, encrypted files and symlinks. Check the extracted tree for omissions and sensitive data before running code or sharing context. Binary assets stay on disk. Save the links to refresh eligible text in project sources (up to 256 files within the 16 MiB source limit).

In a local project chat, choose FLUX for the prompt, seed, dimensions and history, or type “Generate a Factorio ore crusher icon.” Previews are private and retained under private-previews in the desktop profile, grouped by project ID and folder. The bridge retains its own job output. A fresh chat without a session ID keeps its cards in that draft and the project history. There is no reference-image or editing permission in this build.

Keep the installed bridge on 127.0.0.1:8001/mcp and the temporary ComfyUI port 8188 available. The desktop checks qualification, drains managed chat turns, checks Radiance 2.9.0 fleet activity, requests unload, verifies cold state and requires at least 11 GiB free on one 16 GiB AMD card before generation. It requests model load afterwards. It uses Docker exec with curl inside radiance, or existing non-interactive sudo authorization for Docker inspect and nsenter. If permissions are refused, quit the desktop fully, run sudo -v in Bash and launch ~/.local/bin/forgeworks-ai from that terminal. Never run the app as root. No public administrative endpoint is needed.

The model actions follow Radiance core/fleet/fleet.cpp at acd90986892f8c6da16342989a24fc4850191d2a. The desktop lock covers chat and worker starts through startTurn and Studio diffusion starts in this app instance. External API users, direct MCP calls, background agent clients and other profiles can bypass it. Keep them idle. A running tool must finish before cancellation can release the GPU. A process still listening on 8188 can hold recovery until it exits. After a crash the next chat can cold-start Qwen. Verify the full handoff on your machine before relying on it.

Filter Project Sources by path and use Select matches or Clear matches to change only the filtered set. Selections outside the filter are retained. Checking files controls manual draft insertion. Automatic retrieval is governed separately by the project setting.

Click a preview to enlarge it. Save PNG opens a native picker in the project folder or Downloads. Choose a new filename. Export verifies the stored bytes and keeps the original background. A restoration confirmation appears only after the desktop observes Qwen resident again. It records the completed handoff, not current residency after idle unloading.

## Development ZIP attachments

Attach a ZIP up to 500 MiB directly to a chat using the picker or a desktop file drop. Clipboard data without a disk path is limited to 64 MiB. Text-only ZIP snapshots retain a separate 64 MiB compressed limit. Large ZIPs are saved one at a time. The agent receives the local inbox path and can inspect the archive using its file tools. Attaching a ZIP does not automatically extract or run its contents. For a working copy use Edit project → Project Sources → Extract ZIP for development. A failed ZIP blocks ordinary submission until removed or successfully reattached. Regular document and image limits are unchanged.

## Project development

Open Edit project → Project Sources in a saved folder project. Save the options you want, then use the plus beside the project to start a chat. Existing chats keep their own mode.

- Command approvals → Start new project chats in Auto mode lets the agent edit the workspace using its native Auto policy. Remember inspection commands adds folder-specific rules for git status, git ls-files and pwd with arguments. The agent checks each rule. Remove rules under Settings → Privacy. Other command families still follow the existing policy. Use Allow in this chat for a repeated command shape when the approval card offers it.
- Extract ZIPs attached in project chats creates a separate Imported-* folder on attachment, even before sending. Removing the chip leaves that folder in place. This is off by default. Use only trusted archives. It never starts scripts. Eligible text is linked up to the remaining source budget. Other extracted files remain on disk. Manual extraction also works without the automatic setting.
- Enable automatic sources and checkpointing together to retain prior versions of changed linked UTF-8 files up to 1 MiB after ordinary local project turns. This excludes worker copies, remote agents and incognito. Concurrent changes from outside the app may also be captured. Checkpoints are local to the desktop profile. Deleting the project clears its checkpoint directory. They are not a full project backup.
- For a saved link choose Edit, review changes, then Save and checkpoint. The editor writes directly to disk. To roll back, select a previous version from the recent checkpoint list and review and save again. The list covers the latest 40 project changes. With automatic sources enabled, cont or resume prioritizes recent linked files and continuation notes. Review cloud sharing settings before enabling retrieval.
- FLUX shows desktop workload, queue and free VRAM. Remove magenta saves a separate private preview with edge-connected magenta pixels made transparent. Check the result for lost details. Enlarge allows local side-by-side reference comparison. Reference files stay in the viewer. The bridge has no qualified reference-conditioned generation or generative editing route in this build.

### Development in chat

In a saved local project chat, attach the working ZIP and handoff and put
`cont` or `cont Project name` on the last line. Continue in that chat with
`cont`. Keep the original attachments in the desktop inbox. A continuation
can reuse the latest ZIP bundle from the same session. Plan mode and existing
permission settings still apply.

The assistant is asked for a short report: a bold title line, then Summary,
Changes, Tests (a Check and Result table) and Still open. Paths and hashes
stay on the ZIP card. Older chats with Package, Changes, Fresh tests and
Blockers still fold as before.
Use Save ZIP to choose a new filename. The desktop checks the archive and
compares the saved copy's SHA-256. These checks cannot establish whether
the model ran the reported tests or whether the contents work in game.
If no verified archive arrives, Implement and package prepares a follow-up
for you to review and send. Reopened attachments depend on the original
files remaining in the workspace.

## Batch development on Linux

Close the desktop and finish bridge jobs. On a machine already using the local bridge 0.10.0 service, run `bash update-local.sh` from the combined package. This checks both manifests, updates the existing user service overlay and installs the desktop. It does not change the tunnel. For the desktop alone use `bash update.sh`. Desktop rollback uses `bash rollback.sh`. Running `bash factorio/enable.sh rollback` removes the managed overlay and restores the base service, not an older overlay.

In automatic Factorio mode the agent gets one review reminder per edited source on a single build request. Successful repeated test requests no longer trigger packaging. Correct a failed check in source before rebuilding or use manual mode to investigate. After edits, prior managed ZIPs are excluded from automatic delivery for that source. These safeguards apply within the current turn. They cannot detect changes made externally or establish native gameplay behaviour.

## Native mod testing

For isolated map creation after development builds, put one line in Edit project → Instructions for every chat. Use `Forgeworks bridge: smoke-space-age` for Space Age or `Forgeworks bridge: smoke-base` for base. Replace an existing preference instead of adding another. Restart the desktop after installing. Use `Forgeworks bridge: auto` for development without automatic smoke. Permissions still apply.

When native preparation is available, the agent queues staging on a proposed final reply, then sends candidate and dependency hashes to the existing smoke tool. A failed check excludes the affected candidate from automatic delivery. Correct the source before retrying. After an observed Lua failure, automatic mode queues the saved selection on the next build or reply after an edit. A new candidate must be built for native testing. Passing map creation cannot qualify gameplay.

The agent can use factorio_campaign and factorio_checkpoint to read and save outstanding objectives keyed by the same relative project folder. Use the same kit folder across chats. Saving objectives and choosing assertions depend on model tool use. Review AIO requests separately. This release never converts map results to gameplay acceptance.

### Project context

In Edit project, use Pin to prioritise a source during automatic retrieval. Selection for manual insertion stays separate. Each eligible turn sends at most eight distinct excerpts within the existing 7,800 character budget. A continuation can prioritise section 16 of the workflow rules, project state and saved pins. The chat lists excerpt filenames sent to the model. This does not prove the model followed them. Where an imported working link matches a snapshot's relative path, retrieval skips the snapshot even when the link is unavailable. Review competing imports manually. The local instruction section now allows up to 4,096 tokens.

### Local delivery recovery

Close the desktop and finish bridge jobs. Run bash recover-local.sh from the verified Linux kit to compare the installed AppImage and check the existing local service catalog. A mismatch runs the bundled local updater. Supply one workspace-relative editable Factorio mod folder as an argument to request a DEV build through the bridge. The helper requires the standard workspace location, checks ZIP identity and integrity, and verifies any candidate host results. It writes a JSON receipt in Downloads. It cannot confer native acceptance or resolve a failed game test. If transport fails during a build, inspect Factorio-Mods/Builds before retrying.

## Repetition guard

The desktop's repetition guard lives in `desktop/main/guard.cjs` (types in
`guard.d.cts`) and is wired into `desktop/main/main.ts`. The build copies it
beside `out/main/main.js`. A local, non-plan, non-incognito turn that repeats
the same tool outcomes gets one steering message, then a warning, then a stop.
Release packages ship the same `guard.cjs` and `test.cjs` at their root;
`desktop/test/forgeworks-guard.test.mjs` runs those fixtures against the source.
`check-bridge.sh` verifies the running bridge catalog after `update-local.sh`.
