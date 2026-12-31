<p align="center">
  <img src="docs/images/banner.png" alt="AI Pulse — your AI coding limits, live in the macOS menu bar" width="100%">
</p>

<p align="center">
  <a href="https://github.com/xfelipealves/AI-Pulse/actions/workflows/ci.yml"><img src="https://github.com/xfelipealves/AI-Pulse/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/xfelipealves/AI-Pulse/releases/latest"><img src="https://img.shields.io/github/v/release/xfelipealves/AI-Pulse?color=2ee6a6&label=release" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platform-macOS-111?logo=apple" alt="macOS">
  <img src="https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white" alt="Electron 45">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <b>AI Pulse</b> keeps an eye on your AI coding plans so you don't hit a limit mid-task.<br>
  Codex, Claude Code, Cursor, Gemini CLI, OpenCode Go and MiniMax — every account, live, one click away.
</p>

---

## Why

Coding agents have rolling limits: a 5-hour window, a weekly cap, a monthly plan. Each tool shows them somewhere different, if at all. AI Pulse puts all of them in one place — the macOS menu bar — and keeps them current while you work.

- **See it without looking** — the menu bar shows the fullest limit of the tools you pick, e.g. `Codex 63% · Claude 74%`.
- **Every account** — multiple Codex and Claude Code logins side by side, each with its email.
- **Real time** — refreshes every minute. If you choose a longer interval, it drops to one minute while Codex or Claude Code is working.
- **Account management** — add, re-authenticate, switch and remove logins without touching config files.
- **Local-first** — no server, no telemetry. Tokens go only to their own provider.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/images/usage.png" width="260" alt="Usage for every account"><br><sub>Usage for every account</sub></td>
    <td align="center"><img src="docs/images/settings.png" width="260" alt="Settings"><br><sub>Settings</sub></td>
    <td align="center"><img src="docs/images/accounts.png" width="260" alt="Account management"><br><sub>Account management</sub></td>
  </tr>
</table>

<sub>Screenshots use fictional demo accounts (<code>npm run screenshots</code>).</sub>

## Supported providers

| Provider        | What you see                                     | Where the login comes from                                           | Default |
| --------------- | ------------------------------------------------ | -------------------------------------------------------------------- | ------- |
| **Codex**       | 5h and weekly, per account                       | `~/.codex/auth.json` and saved profiles in `~/.codex/auth-profiles/` | On      |
| **Claude Code** | 5h, weekly and weekly per model, per account     | macOS Keychain (`Claude Code-credentials`)                           | Off     |
| **Cursor**      | Total, Cursor models and other models this cycle | Cursor CLI session in the Keychain, or the Cursor app (read-only)    | On      |
| **Gemini CLI**  | Quota per model family _(experimental)_          | `~/.gemini/oauth_creds.json`                                         | Off     |
| **OpenCode Go** | 5h, weekly and monthly                           | API key in Settings, or OpenCode's saved key                         | Off     |
| **MiniMax**     | Interval and weekly Coding Plan quota            | API key in Settings                                                  | Off     |

Providers that aren't signed in on your Mac simply don't appear. Turn providers on or off in **Settings**.

**Before you turn on Claude:** Anthropic says that [Claude Code logins](https://code.claude.com/docs/en/legal-and-compliance) are for Claude Code and Anthropic's own apps, does not permit other apps to use them on your behalf, and may act on that without notice. AI Pulse asks for your usage with that login, so this could affect your Claude account. That is why Claude is off until you turn it on in **Settings**. If you used AI Pulse before 0.4.0, an update leaves Claude as you had it.

OpenCode Go also accepts `OPENCODE_API_KEY`, but only when AI Pulse is started from a terminal: macOS does not pass the variables of your shell to apps opened from Finder.

## Install

### Download

1. Download the latest `.dmg` from **[Releases](https://github.com/xfelipealves/AI-Pulse/releases/latest)** (Apple silicon, macOS 13 or later).
2. Drag **AI Pulse** to Applications.
3. The app is not notarized yet, so macOS blocks the first launch. Open it once and click **Done**. Then, within an hour, go to **System Settings → Privacy & Security** and click **Open Anyway**. On macOS 13 and 14, right-click the app → **Open** instead.

   To skip this, run:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/AI Pulse.app"
   ```

### Build from source

Requires macOS 13 or later, Node.js 22.12+ and npm 10+.

```bash
git clone https://github.com/xfelipealves/AI-Pulse.git
cd AI-Pulse
npm ci
npm run dev            # run in development
npm run package:mac    # build dist/mac-arm64/AI Pulse.app, a .dmg and a .zip
```

## Using AI Pulse

- **Click** the pulse icon in the menu bar to open the window; **right-click** for Refresh, Quit and the version you have, which links to the latest release.
- The menu bar shows the fullest limit of the account you are signed in with. In Cursor, Gemini and Claude Code, 100% can mean that only one group of models is used up; open the window to see which. A `?` after a number means that it is more than 10 minutes old.
- Bars fill as you use a plan and turn yellow at 70% and red at 90%. Each shows when it resets.
- The gear opens **Settings**:
  - **General** — usage in the menu bar, refresh interval (30 s – 5 min), open at login.
  - **Providers** — on/off and menu-bar visibility per provider, API keys (stored encrypted with the macOS Keychain).
  - **Accounts** — for Codex and Claude Code.

### Accounts

| Action              | Codex                                                                                                                            | Claude Code                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Add account**     | Runs `codex login`; the login is saved to `~/.codex/auth-profiles/`                                                              | Runs `claude auth login` in its own `CLAUDE_CONFIG_DIR`; paste the browser code  |
| **Re-authenticate** | Signs in again and updates the saved profile                                                                                     | Signs in again in the same config directory                                      |
| **Use**             | Makes a saved profile the active login. The current one is saved first; an API key login is kept as `auth-profiles/api-key.json` | Not offered — Claude rotates refresh tokens, so copies would sign each other out |
| **Remove**          | Deletes the saved profile (never the active login)                                                                               | Deletes the added login and its Keychain item                                    |

## How it works

```
src/
├── main/                 Electron main process
│   ├── providers/        one module per provider → accounts with usage windows
│   ├── accounts/         sign-in flows, switching and removal
│   ├── poller.ts         refresh schedule (interval + file activity, never overlapping)
│   ├── activity.ts       watches the folders Codex and Claude Code write to
│   ├── snapshot.ts       merges providers, builds the menu bar text
│   └── settings.ts       settings + encrypted API keys
├── preload/              sandboxed, typed IPC bridge
├── renderer/             React UI (usage, settings)
└── shared/               types and IPC contract
```

The main process owns all credentials and network calls; the renderer only receives finished snapshots. Usage comes from the same endpoints each provider's own app uses:

- **Codex** → `chatgpt.com/backend-api/wham/usage`, falling back to limits Codex writes to `~/.codex/sessions` when a saved token has expired.
- **Claude Code** → `api.anthropic.com/api/oauth/usage` (the data behind `/usage`).
- **Cursor** → `cursor.com/api/usage-summary`, and `cursor.com/api/auth/me` for the email.
- **Gemini** → `loadCodeAssist` (plan) and `retrieveUserQuota` (usage) at `cloudcode-pa.googleapis.com/v1internal`. An expired access token is renewed at `oauth2.googleapis.com/token` and kept in memory only.
- **OpenCode Go** → `opencode.ai/zen/go/v1/usage`.
- **MiniMax** → `/v1/api/openplatform/coding_plan/remains` at `api.minimax.io` or `api.minimaxi.com`, depending on the region in Settings.

## Privacy & security

- No backend, telemetry or analytics. Nothing leaves your Mac except each provider's token, sent only to that provider to read usage.
- Tokens are kept in memory and never logged. API keys you enter are encrypted with Electron `safeStorage` (macOS Keychain).
- AI Pulse never rewrites a provider's credential files, except the Codex profile files changed by the account actions you trigger.
- Please never paste tokens, `~/.codex/auth.json`, Keychain contents or account details into issues.
- To report a vulnerability, use [private vulnerability reporting](https://github.com/xfelipealves/AI-Pulse/security/advisories/new).

## Troubleshooting

| Symptom                              | Fix                                                                                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A provider is missing                | Turn it on in Settings and sign in to it on this Mac. Claude is off until you do.                                                                                                      |
| `Login expired` on a Codex account   | Settings → Accounts → **Re-authenticate**. A refused login is tried again every 15 minutes or when you click **Refresh**, a new one right away.                                        |
| `Session expired` on Claude Code     | Open Claude Code (system login; until then, the menu bar leaves Claude out) or **Re-authenticate** (added logins).                                                                     |
| Gemini says there is no quota        | That Google account has no Gemini Code Assist license.                                                                                                                                 |
| `Usage unavailable`                  | The provider didn't answer, or AI Pulse didn't understand the answer. It tries again on the next refresh.                                                                              |
| `Couldn't refresh`                   | The provider didn't answer; the card keeps the last values and their age. After 10 minutes the menu bar adds a `?`. After a rate limit, AI Pulse waits longer before asking again.     |
| `This account has no access…`        | The provider accepts the login but refuses to show its usage, for example after the account left a team. Signing in again does not help.                                               |
| macOS asks for a Keychain password   | It protects the API keys you saved, and macOS asks again after an update. Enter your Mac login password and click **Always Allow**. After **Deny**, reopen AI Pulse to be asked again. |
| Keychain access denied by mistake    | Claude Code and Cursor keep their logins there. Click **Refresh** to be asked again; otherwise AI Pulse waits 15 minutes.                                                              |
| Menu bar says "Electron" in dev mode | Expected with `npm run dev`; the packaged app is named AI Pulse.                                                                                                                       |

## Uninstall

Moving the app to the Trash leaves its data on your Mac, including the accounts you added. To delete that too, start in **Settings**:

1. Turn off **Open at login**.
2. **Remove** the Claude Code accounts you added, which also deletes their Keychain items, and the saved Codex profiles you no longer need.
3. **Forget** the API keys you saved.

Then quit AI Pulse, move it to the Trash and delete the `AI Pulse` folder in `~/Library/Application Support`. You stay signed in to Codex, Claude Code and your other tools.

## Limitations

- macOS only; release builds are Apple silicon and not yet notarized.
- Usage endpoints are internal to each provider and may change without notice. The Claude endpoint only serves Claude Code, so AI Pulse identifies as the installed Claude Code version.
- Anthropic does not permit other apps to use Claude Code logins and may act on it; see the note under [Supported providers](#supported-providers).
- Gemini support is experimental and requires the Gemini CLI.
- No history or alerts (yet).

## Development

```bash
npm run dev          # Electron + Vite with hot reload
npm test             # Vitest
npm run lint         # ESLint
npm run typecheck    # TypeScript
npm run screenshots  # regenerate docs/images with demo data
npm run package:mac  # .app, .dmg and .zip in dist/
```

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

- Provider icons from [@lobehub/icons](https://github.com/lobehub/lobe-icons) (MIT).
- Provider endpoints cross-checked against [CodexBar](https://github.com/steipete/CodexBar) (MIT).
- Product names and logos belong to their owners. AI Pulse is not affiliated with OpenAI, Anthropic, Anysphere, Google, OpenCode or MiniMax.

## License

[MIT](LICENSE) © Felipe Alves
