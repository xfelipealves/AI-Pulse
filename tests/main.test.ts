import type { MenuItemConstructorOptions } from 'electron'
import type { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHANNELS } from '../src/shared/ipc'
import type { SettingsState } from '../src/shared/types'

/** What the app did with the fakes below. `work` reports that a CLI wrote a file. */
const shown = vi.hoisted(() => ({
  title: '',
  refreshes: 0,
  page: '',
  browser: '',
  menu: [] as MenuItemConstructorOptions[],
  tray: undefined as EventEmitter | undefined,
  /** What may be asked for again, although it was refused. */
  askedAgain: [] as string[],
  /** The start of the app, in order. */
  steps: [] as string[],
  /** What the page may ask of the app. */
  handlers: {} as Record<string, (event: unknown, ...values: unknown[]) => unknown>,
  work: (): void => undefined
}))

vi.mock('../src/main/activity', () => ({
  createActivityWatcher: (_folders: string[], onActivity: () => void) => {
    shown.work = onActivity
    return { attach: () => undefined, close: () => undefined }
  }
}))

vi.mock('../src/main/providers/keychain', async (original) => ({ ...(await original<object>()), askKeychainAgain: () => shown.askedAgain.push('Keychain') }))
vi.mock('../src/main/providers/http', async (original) => ({ ...(await original<object>()), forgetRefusedLogins: () => shown.askedAgain.push('logins') }))

vi.mock('../src/main/settings', async (original) => ({
  ...(await original<object>()),
  wasOpenedBefore: () => {
    shown.steps.push('look for an older version')
    return false
  }
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const nothing = (): void => undefined
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { send: () => shown.refreshes++, setWindowOpenHandler: nothing })
    loadURL = async (url: string): Promise<void> => void (shown.page = url)
    loadFile = this.loadURL
  }
  class Tray extends EventEmitter {
    setToolTip = nothing
    setTitle = (title: string): void => void (shown.title = title)
    constructor() {
      super()
      shown.tray = this
    }
  }
  return {
    BrowserWindow,
    Tray,
    app: Object.assign(new EventEmitter(), { setName: nothing, getPath: () => '/nowhere', getVersion: () => '9.8.7', whenReady: async () => void shown.steps.push('ready') }),
    ipcMain: { handle: (channel: string, handler: (typeof shown.handlers)[string]) => void (shown.handlers[channel] = handler) },
    nativeImage: { createEmpty: () => ({ addRepresentation: nothing, setTemplateImage: nothing }) },
    Menu: {
      buildFromTemplate: (template: MenuItemConstructorOptions[]) => {
        shown.menu = template
        return { popup: nothing }
      }
    },
    powerMonitor: new EventEmitter(),
    safeStorage: {},
    screen: {},
    shell: { openExternal: async (url: string) => void (shown.browser = url) }
  }
})

/** Starts the app in demo mode, which never reads real logins, settings or API keys. */
async function start(isPackaged = true): Promise<void> {
  vi.resetModules()
  vi.stubEnv('AI_PULSE_DEMO', '1')
  const { app } = await import('electron')
  Object.assign(app, { isPackaged })
  await import('../src/main/main')
  await vi.waitFor(() => expect(shown).toMatchObject({ title: 'Codex 63% · Claude 74%', refreshes: 1 }))
}

afterEach(async () => {
  const { app, powerMonitor } = await import('electron')
  app.emit('before-quit')
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  Object.assign(shown, { title: '', refreshes: 0, page: '', browser: '', askedAgain: [], steps: [] })
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('the app', () => {
  it('refreshes once a minute while a CLI keeps writing files', async () => {
    vi.useFakeTimers()
    await start()
    for (let second = 0; second < 10 * 60; second++) {
      shown.work()
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(shown.refreshes).toBe(1 + 10)
  })

  it('looks for an older version before Chromium writes the same files', async () => {
    await start()
    expect(shown.steps).toEqual(['look for an older version', 'ready'])
  })

  it('asks again for what was refused when the user clicks Refresh', async () => {
    await start()
    expect(shown.askedAgain).toEqual([])

    shown.tray!.emit('right-click')
    const refresh = shown.menu.find((item) => item.label === 'Refresh')
    ;(refresh?.click as () => void)()
    expect(shown.askedAgain).toEqual(['Keychain', 'logins'])
    await vi.waitFor(() => expect(shown.refreshes).toBe(2))
  })

  it('marks the old numbers as soon as the Mac wakes, and refreshes them', async () => {
    await start()
    vi.setSystemTime(Date.now() + 60 * 60_000)

    const { powerMonitor } = await import('electron')
    powerMonitor.emit('resume')
    expect(shown.title).toBe('Codex 63%? · Claude 74%?')
    await vi.waitFor(() => expect(shown).toMatchObject({ title: 'Codex 63% · Claude 74%', refreshes: 2 }))
  })

  it('opens its own page once installed, whatever the environment says', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173')
    await start()
    expect(shown.page).toMatch(/\/renderer\/index\.html$/)
  })

  it('opens the page of the development server in a development run', async () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://127.0.0.1:5173')
    await start(false)
    expect(shown.page).toBe('http://127.0.0.1:5173')
  })

  it('opens only https links that its page asks for', async () => {
    await start()
    const open = shown.handlers[CHANNELS.openExternal]
    for (const url of ['file:///etc/hosts', 'http://example.com/', 'javascript:alert(1)', undefined]) await open({}, url)
    expect(shown.browser).toBe('')
    await open({}, 'https://example.com/')
    expect(shown.browser).toBe('https://example.com/')
  })

  it('saves nothing under a name that is not one of its API keys', async () => {
    await start()
    await expect(shown.handlers[CHANNELS.setSecret]({}, '__proto__', 'invented')).rejects.toThrow('Unknown secret')
  })

  it('empties the menu bar as soon as the user turns the numbers off', async () => {
    await start()
    const { settings } = (await shown.handlers[CHANNELS.getSettings]({})) as SettingsState
    const saved = shown.handlers[CHANNELS.saveSettings]({}, { ...settings, showInMenuBar: false })
    // Not only after the refresh that follows.
    expect(shown.title).toBe('')
    await saved
  })

  it('shows its version in the right-click menu, with the way to a newer one', async () => {
    await start()
    shown.tray!.emit('right-click')
    const version = shown.menu.find((item) => item.label?.includes('9.8.7'))
    expect(version?.label).toBe('AI Pulse 9.8.7 · Check for Updates')
    ;(version?.click as () => void)()
    expect(shown.browser).toBe('https://github.com/xfelipealves/AI-Pulse/releases/latest')
  })
})
