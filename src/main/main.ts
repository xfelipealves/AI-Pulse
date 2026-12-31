import { BrowserWindow, Menu, Tray, app, ipcMain, nativeImage, powerMonitor, safeStorage, screen, shell } from 'electron'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHANNELS } from '../shared/ipc'
import { PROVIDERS, type ProviderId, type SecretKey, type Settings, type SettingsState, type Snapshot } from '../shared/types'
import { augmentedPath } from './accounts/cli'
import { createAccountManager } from './accounts/manager'
import { createActivityWatcher } from './activity'
import { DEMO_MANAGED_ACCOUNTS, demoLoaders, foldersFor } from './demo'
import { keychainCipher } from './keychainCipher'
import { keepOnOwnPage } from './links'
import { createPoller } from './poller'
import { loadClaude } from './providers/claude'
import { loadCodex } from './providers/codex'
import { createSessionReader } from './providers/codexSessions'
import { loadCursor } from './providers/cursor'
import { loadGemini } from './providers/gemini'
import { forgetRefusedLogins } from './providers/http'
import { askKeychainAgain } from './providers/keychain'
import { loadMiniMax } from './providers/minimax'
import { loadOpenCode } from './providers/opencode'
import { createSettingsStore, DEFAULT_SETTINGS, wasOpenedBefore } from './settings'
import { buildSnapshot, menuBarTitle, type Loader } from './snapshot'
import { TRAY_ICON } from './trayIcon'
import { POPUP_SIZE, belowTray, centered } from './windowPosition'

app.setName('AI Pulse')
process.env.PATH = augmentedPath()

/** `AI_PULSE_DEMO=1` shows fictional accounts and never touches real settings or API keys; `AI_PULSE_CAPTURE=<dir>` also saves screenshots and quits. */
const DEMO = process.env.AI_PULSE_DEMO === '1'
const CAPTURE_DIR = process.env.AI_PULSE_CAPTURE

/** The page of the newest version. It opens in the browser, so the app itself never asks for updates. */
const RELEASES = 'https://github.com/xfelipealves/AI-Pulse/releases/latest'

/** The installed app, as opposed to a demo or a development run, which may be open next to it. */
const INSTALLED = app.isPackaged && !DEMO
// Two copies would share one data folder, undo each other's settings and break a sign-in in progress.
if (INSTALLED && !app.requestSingleInstanceLock()) app.exit()

const here = path.dirname(fileURLToPath(import.meta.url))
const { home, dataDir } = foldersFor(DEMO, { home: homedir(), dataDir: app.getPath('userData') }, tmpdir())
const codexHome = path.join(home, '.codex')
const sessions = createSessionReader()
const store = createSettingsStore(dataDir, keychainCipher(safeStorage), { onLateAnswer: () => void poller.refresh(), openedBefore: wasOpenedBefore(dataDir) })
const accounts = createAccountManager({
  home,
  codexHome,
  dataDir,
  onLoginState: (state) => window?.webContents.send(CHANNELS.loginStateUpdated, state),
  onAccountsChanged: () => {
    window?.webContents.send(CHANNELS.accountsChanged)
    void refreshOnRequest()
  }
})

let tray: Tray | undefined
let window: BrowserWindow | undefined
let snapshot: Snapshot | undefined
let settings: Settings = DEFAULT_SETTINGS
let isQuitting = false

const cursorEmails = new Map<string, string>()

const loaders: Record<ProviderId, Loader['load']> = {
  codex: () => loadCodex({ codexHome, latestSamples: sessions.latestSamples }),
  claude: () => loadClaude({ home, managedRoot: accounts.claudeRoot }),
  cursor: () => loadCursor({ home, emails: cursorEmails }),
  gemini: () => loadGemini({ home }),
  opencode: async () => loadOpenCode({ home, ...(await store.secret('opencodeApiKey')) }),
  minimax: async () => loadMiniMax({ ...(await store.secret('minimaxApiKey')), region: settings.minimaxRegion })
}

const poller = createPoller({
  intervalMs: () => settings.refreshSeconds * 1000,
  // A CLI writes files all the time while it works, so this is how often every provider is asked then.
  minGapMs: 60_000,
  load: async () => {
    activity.attach()
    const enabled = PROVIDERS.filter((id) => settings.providers[id].enabled)
    snapshot = await buildSnapshot(DEMO ? demoLoaders : enabled.map((id) => ({ provider: id, load: loaders[id] })), snapshot)
    updateTrayTitle()
    window?.webContents.send(CHANNELS.snapshotUpdated, snapshot)
  }
})

/** The CLIs write to these folders while working; activity there triggers an early refresh. */
const activity = createActivityWatcher([path.join(codexHome, 'sessions'), path.join(home, '.claude/projects')], () => poller.nudge())

app.whenReady().then(async () => {
  settings = DEMO ? demoSettings() : await store.load()
  if (INSTALLED) void accounts.deleteLeftovers()
  applyLoginItem()
  registerIpc()
  window = createWindow()
  tray = createTray()
  window.once('ready-to-show', () => showWindow(false))
  if (CAPTURE_DIR) window.webContents.once('did-finish-load', () => void captureScreens(CAPTURE_DIR))
  poller.start()
  powerMonitor.on('resume', () => {
    // The numbers are from before the sleep; this marks them until new ones arrive.
    updateTrayTitle()
    void poller.wake()
  })
})

app.on('before-quit', () => {
  isQuitting = true
  poller.stop()
  accounts.cancelLogin()
  activity.close()
})

// Closing the window leaves the app running in the menu bar.
app.on('window-all-closed', () => {})
app.on('activate', () => showWindow(false))
app.on('second-instance', () => showWindow(false))

function createWindow(): BrowserWindow {
  const created = new BrowserWindow({
    ...POPUP_SIZE,
    show: false,
    resizable: false,
    title: 'AI Pulse',
    backgroundColor: '#141615',
    webPreferences: {
      preload: path.join(here, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  created.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    created.hide()
  })
  keepOnOwnPage(created.webContents, (url) => void shell.openExternal(url))
  // Set by `npm run dev`. The installed app ignores it, since the page loaded here can read and change the accounts.
  const devServer = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
  if (devServer) void created.loadURL(devServer)
  else void created.loadFile(path.join(here, '../renderer/index.html'))
  return created
}

function createTray(): Tray {
  const created = new Tray(trayIcon())
  created.setToolTip('AI Pulse')
  created.on('click', () => (window?.isVisible() ? window.hide() : showWindow(true)))
  created.on('right-click', () => {
    Menu.buildFromTemplate([
      { label: 'Refresh', click: () => void refreshOnRequest() },
      { type: 'separator' },
      { label: `AI Pulse ${app.getVersion()} · Check for Updates`, click: () => void shell.openExternal(RELEASES) },
      { label: 'Quit AI Pulse', click: () => app.quit() }
    ]).popup()
  })
  return created
}

/** Unlike the regular refreshes, this one tries refused logins again and may bring back a Keychain prompt that was refused. */
function refreshOnRequest(): Promise<void> {
  askKeychainAgain()
  forgetRefusedLogins()
  return poller.refresh()
}

function updateTrayTitle(): void {
  const providers = PROVIDERS.filter((id) => settings.providers[id].enabled && settings.providers[id].inMenuBar)
  tray?.setTitle(settings.showInMenuBar ? menuBarTitle(snapshot, providers) : '', { fontType: 'monospacedDigit' })
}

function showWindow(nearTray: boolean): void {
  if (!window) return
  // The page's process can end while the app runs for days, such as when memory runs out. The window would stay empty.
  if (window.webContents.isCrashed()) window.webContents.reload()
  const trayBounds = tray?.getBounds()
  if (nearTray && trayBounds && trayBounds.width > 0 && trayBounds.height > 0) {
    const center = { x: Math.round(trayBounds.x + trayBounds.width / 2), y: Math.round(trayBounds.y + trayBounds.height / 2) }
    window.setBounds(belowTray(trayBounds, screen.getDisplayNearestPoint(center).workArea))
  } else if (!window.isVisible()) {
    window.setBounds(centered(screen.getPrimaryDisplay().workArea))
  }
  window.show()
  window.focus()
  poller.nudge()
}

function applyLoginItem(): void {
  // Only a packaged app can register itself as a login item.
  if (INSTALLED) app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin })
}

function demoSettings(): Settings {
  return { ...DEFAULT_SETTINGS, providers: { ...DEFAULT_SETTINGS.providers, claude: { enabled: true, inMenuBar: true }, gemini: { enabled: true, inMenuBar: false } } }
}

/** Saves the usage view and two settings views as PNGs, then quits. */
async function captureScreens(directory: string): Promise<void> {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
  const capture = async (name: string): Promise<void> => {
    await wait(900)
    await writeFile(path.join(directory, `${name}.png`), (await window!.webContents.capturePage()).toPNG())
  }
  await mkdir(directory, { recursive: true })
  await wait(1500)
  await capture('usage')
  await window!.webContents.executeJavaScript(`document.querySelector('[aria-label="Settings"]').click()`)
  await capture('settings')
  await window!.webContents.executeJavaScript(`document.querySelectorAll('.providerBlock')[1].scrollIntoView({ block: 'start' })`)
  await capture('accounts')
  app.quit()
}

async function settingsState(): Promise<SettingsState> {
  return { settings, secrets: await store.secretPresence() }
}

function registerIpc(): void {
  ipcMain.handle(CHANNELS.snapshot, () => snapshot ?? null)
  ipcMain.handle(CHANNELS.refresh, () => refreshOnRequest())
  ipcMain.handle(CHANNELS.quit, () => app.quit())

  ipcMain.handle(CHANNELS.getSettings, () => settingsState())
  ipcMain.handle(CHANNELS.saveSettings, async (_event, next: Settings) => {
    settings = DEMO ? next : await store.save(next)
    applyLoginItem()
    updateTrayTitle()
    void poller.refresh()
    return settingsState()
  })
  ipcMain.handle(CHANNELS.setSecret, async (_event, key: SecretKey, value: string | null) => {
    if (key !== 'opencodeApiKey' && key !== 'minimaxApiKey') throw new Error('Unknown secret')
    await store.setSecret(key, typeof value === 'string' ? value : null)
    // The same key may work now, such as after the user renewed the plan.
    forgetRefusedLogins()
    void poller.refresh()
    return settingsState()
  })

  ipcMain.handle(CHANNELS.listAccounts, () => (DEMO ? DEMO_MANAGED_ACCOUNTS : accounts.list()))
  ipcMain.handle(CHANNELS.startLogin, (_event, provider: unknown, accountId: unknown) => {
    if (provider !== 'codex' && provider !== 'claude') throw new Error('Unknown provider')
    return accounts.startLogin(provider, typeof accountId === 'string' ? accountId : undefined)
  })
  ipcMain.handle(CHANNELS.submitLoginCode, (_event, code: unknown) => accounts.submitCode(String(code)))
  ipcMain.handle(CHANNELS.cancelLogin, () => accounts.cancelLogin())
  ipcMain.handle(CHANNELS.activateAccount, (_event, id: unknown) => accounts.activate(String(id)))
  ipcMain.handle(CHANNELS.removeAccount, (_event, id: unknown) => accounts.remove(String(id)))
  ipcMain.handle(CHANNELS.openExternal, (_event, url: unknown) => {
    if (typeof url === 'string' && url.startsWith('https://')) return shell.openExternal(url)
  })
}

/** Monochrome template image, so macOS tints it for light and dark menu bars. */
function trayIcon(): Electron.NativeImage {
  const image = nativeImage.createEmpty()
  for (const representation of TRAY_ICON) image.addRepresentation(representation)
  image.setTemplateImage(true)
  return image
}
