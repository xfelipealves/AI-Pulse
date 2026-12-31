import { afterEach, describe, expect, it, vi } from 'vitest'

/** What the app did with the fakes below. `work` reports that a CLI wrote a file. */
const shown = vi.hoisted(() => ({
  title: '',
  refreshes: 0,
  page: '',
  work: (): void => undefined
}))

vi.mock('../src/main/activity', () => ({
  createActivityWatcher: (_folders: string[], onActivity: () => void) => {
    shown.work = onActivity
    return { attach: () => undefined, close: () => undefined }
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
  }
  return {
    BrowserWindow,
    Tray,
    app: Object.assign(new EventEmitter(), { setName: nothing, getPath: () => '/nowhere', whenReady: async () => undefined }),
    ipcMain: { handle: nothing },
    nativeImage: { createEmpty: () => ({ addRepresentation: nothing, setTemplateImage: nothing }) },
    Menu: {},
    safeStorage: {},
    screen: {},
    shell: {}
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
  const { app } = await import('electron')
  app.emit('before-quit')
  app.removeAllListeners()
  Object.assign(shown, { title: '', refreshes: 0, page: '' })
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
})
