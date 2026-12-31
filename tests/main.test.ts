import { afterEach, describe, expect, it, vi } from 'vitest'

/** What the app did with the fakes below. `work` reports that a CLI wrote a file. */
const shown = vi.hoisted(() => ({
  title: '',
  refreshes: 0,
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
    loadURL = async (): Promise<void> => undefined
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
async function start(): Promise<void> {
  vi.resetModules()
  vi.stubEnv('AI_PULSE_DEMO', '1')
  await import('../src/main/main')
  await vi.waitFor(() => expect(shown).toMatchObject({ title: 'Codex 63% · Claude 74%', refreshes: 1 }))
}

afterEach(async () => {
  const { app } = await import('electron')
  app.emit('before-quit')
  app.removeAllListeners()
  Object.assign(shown, { title: '', refreshes: 0 })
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
})
