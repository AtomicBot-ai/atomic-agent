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
