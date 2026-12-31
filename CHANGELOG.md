# Changelog

What changes for people who use AI Pulse. Versions up to 0.3.1 are described on the [releases page](https://github.com/xfelipealves/AI-Pulse/releases).

## Unreleased

### Changed

- **Claude is off in a new installation.** Anthropic does not permit other apps to use Claude Code logins on your behalf and may act on that without notice, so this could affect your Claude account. Settings now says so next to the switch. If you already use AI Pulse, an update leaves Claude as you had it.
- The menu bar shows the fullest limit of each provider instead of the first one, so your numbers may go up after this update.
- A `?` follows a number in the menu bar that is more than 10 minutes old.
- Work in Codex or Claude Code causes at most one refresh a minute, unless you chose 30 seconds.
- A refused login or Keychain prompt is tried again after 15 minutes, or when you click **Refresh**.

### Added

- Claude's separate weekly limits for Opus and Sonnet, if your plan has them.
- The version, and a link to the latest one, in the menu that opens when you right-click the icon.
- How to uninstall AI Pulse together with the logins it saved, in the README.

### Fixed

- After sleep, AI Pulse refreshes right away.
- A Mac clock that is ahead no longer turns a used-up limit into 0%.
- An answer from Codex, Claude, Cursor or OpenCode Go that is not about usage keeps the last values on the card.
- The card never shows the numbers of a previous API key or Claude organization.
- An expired Codex login says so, also when there are older limits from this Mac to show.

### Security

- The installed app can no longer be started as plain Node.js or with the Node.js debugger, and opens only its own page.
