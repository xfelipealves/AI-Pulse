import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, createSettingsStore, normalizeSettings, wasOpenedBefore } from '../src/main/settings'
import type { Settings } from '../src/shared/types'
import { tempDir } from './helpers'

const cipher = { encrypt: async (plain: string) => Buffer.from(`x${plain}`).toString('base64'), decrypt: async (encoded: string) => Buffer.from(encoded, 'base64').toString().slice(1) }

describe('settings', () => {
  it('fills defaults and ignores unexpected values', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    const settings = normalizeSettings({ refreshSeconds: 7, minimaxRegion: 'cn', providers: { gemini: { enabled: true }, nope: {} } })
    expect(settings.refreshSeconds).toBe(60)
    expect(settings.minimaxRegion).toBe('cn')
    expect(settings.providers.gemini).toEqual({ enabled: true, inMenuBar: false })
    expect(settings.providers.codex).toEqual({ enabled: true, inMenuBar: true })
  })

  it('saves settings and keeps secrets encrypted', async () => {
    const directory = await tempDir()
    const store = createSettingsStore(directory, cipher)

    await store.save({ ...DEFAULT_SETTINGS, refreshSeconds: 120 })
    await store.setSecret('minimaxApiKey', '  sk-123  ')

    expect((await store.load()).refreshSeconds).toBe(120)
    expect(await store.secret('minimaxApiKey')).toEqual({ apiKey: 'sk-123' })
    expect(await readFile(path.join(directory, 'secrets.json'), 'utf8')).not.toContain('sk-123')
    expect((await stat(path.join(directory, 'secrets.json'))).mode & 0o777).toBe(0o600)
    expect(await store.secretPresence()).toEqual({ opencodeApiKey: false, minimaxApiKey: true })

    await store.setSecret('minimaxApiKey', null)
    expect(await store.secret('minimaxApiKey')).toEqual({})
  })

  it('applies changes made at the same time in order, without losing any', async () => {
    const store = createSettingsStore(await tempDir(), cipher)

    await Promise.all([30, 300, 60, 120].map((refreshSeconds) => store.save({ ...DEFAULT_SETTINGS, refreshSeconds })))
    await Promise.all([store.setSecret('opencodeApiKey', 'one'), store.setSecret('minimaxApiKey', 'two')])

    expect((await store.load()).refreshSeconds).toBe(120)
    expect([await store.secret('opencodeApiKey'), await store.secret('minimaxApiKey')]).toEqual([{ apiKey: 'one' }, { apiKey: 'two' }])
  })

  it('keeps working after a change fails, and keeps the other keys', async () => {
    const store = createSettingsStore(await tempDir(), {
      ...cipher,
      encrypt: async (plain) => {
        if (plain === 'refused') throw new Error('Keychain denied')
        return cipher.encrypt(plain)
      }
    })
    await store.setSecret('opencodeApiKey', 'one')

    await expect(store.setSecret('minimaxApiKey', 'refused')).rejects.toThrow('Keychain denied')
    await store.setSecret('minimaxApiKey', 'two')

    expect([await store.secret('opencodeApiKey'), await store.secret('minimaxApiKey')]).toEqual([{ apiKey: 'one' }, { apiKey: 'two' }])
  })

  it('does not wait for an unanswered Keychain prompt, and asks only once', async () => {
    let answer: (plain: string) => void = () => undefined
    const prompt = new Promise<string>((resolve) => (answer = resolve))
    const decrypt = vi.fn(() => prompt)
    const onLateAnswer = vi.fn()
    const store = createSettingsStore(await tempDir(), { ...cipher, decrypt }, { patienceMs: 5, onLateAnswer })
    await store.setSecret('opencodeApiKey', 'one')

    expect(await store.secret('opencodeApiKey')).toEqual({ keyProblem: 'waiting' })
    expect(await store.secret('opencodeApiKey')).toEqual({ keyProblem: 'waiting' })
    expect(decrypt).toHaveBeenCalledTimes(1)
    expect(onLateAnswer).not.toHaveBeenCalled()

    answer('one')
    await vi.waitFor(() => expect(onLateAnswer).toHaveBeenCalledTimes(1))
    expect(await store.secret('opencodeApiKey')).toEqual({ apiKey: 'one' })
    expect(onLateAnswer).toHaveBeenCalledTimes(1)
  })

  it('saves settings while an API key waits for a Keychain prompt', async () => {
    const store = createSettingsStore(await tempDir(), { ...cipher, encrypt: () => new Promise(() => undefined) })
    void store.setSecret('opencodeApiKey', 'one')

    await store.save({ ...DEFAULT_SETTINGS, refreshSeconds: 300 })

    expect((await store.load()).refreshSeconds).toBe(300)
  })
})

describe('Claude, which only the user turns on', () => {
  /** What the first windows of any version leave in the folder. */
  async function runChromium(folder: string): Promise<void> {
    await mkdir(path.join(folder, 'Local Storage'), { recursive: true })
    await writeFile(path.join(folder, 'Preferences'), '{}')
  }

  /** Opens this version in the order that Electron does, up to the first window. */
  async function open(folder: string): Promise<Settings> {
    // Electron creates the folder when asked for its path, and the lock when asked for a single copy of the app.
    await mkdir(folder, { recursive: true })
    await symlink('this-mac-1234', path.join(folder, 'SingletonLock')).catch(() => undefined)
    const settings = await createSettingsStore(folder, cipher, { openedBefore: wasOpenedBefore(folder) }).load()
    await runChromium(folder)
    return settings
  }

  /** Changes one setting as the Settings screen does: it saves all of them. */
  const change = (folder: string, settings: Settings, claude: boolean): Promise<Settings> =>
    createSettingsStore(folder, cipher).save({ ...settings, providers: { ...settings.providers, claude: { enabled: claude, inMenuBar: true } } })

  const newFolder = async (): Promise<string> => path.join(await tempDir(), 'AI Pulse')
  /** 0.3.1 with its own defaults. It saved `settings.json` only after a change. */
  const settingsOf031: Settings = { ...DEFAULT_SETTINGS, refreshSeconds: 300, providers: { ...DEFAULT_SETTINGS.providers, claude: { enabled: true, inMenuBar: true } } }

  it('is off in a new installation, and still off the next time', async () => {
    const folder = await newFolder()
    expect(await open(folder)).toEqual(DEFAULT_SETTINGS)
    expect(DEFAULT_SETTINGS.providers.claude).toEqual({ enabled: false, inMenuBar: true })
    expect((await open(folder)).providers.claude.enabled).toBe(false)
    expect((await open(folder)).providers.claude.enabled).toBe(false)
  })

  it('stays on once the user turned it on', async () => {
    const folder = await newFolder()
    await change(folder, await open(folder), true)
    expect((await open(folder)).providers.claude).toEqual({ enabled: true, inMenuBar: true })
  })

  it('stays on after an update from a version whose settings were never changed', async () => {
    const folder = await newFolder()
    await runChromium(folder)
    const updated = await open(folder)
    expect(updated).toEqual({ ...settingsOf031, refreshSeconds: 60 })
    expect(await open(folder)).toEqual(updated)
    expect(JSON.parse(await readFile(path.join(folder, 'settings.json'), 'utf8'))).toEqual(updated)
  })

  it.each([true, false])('stays as it was after an update from a version with saved settings (%s)', async (claude) => {
    const folder = await newFolder()
    await runChromium(folder)
    await change(folder, settingsOf031, claude)
    for (const settings of [await open(folder), await open(folder)]) {
      expect(settings.providers.claude.enabled).toBe(claude)
      expect(settings.refreshSeconds).toBe(300)
    }
  })

  it('is off again after the user deleted the folder', async () => {
    const folder = await newFolder()
    await runChromium(folder)
    expect((await open(folder)).providers.claude.enabled).toBe(true)
    await rm(folder, { recursive: true })
    expect((await open(folder)).providers.claude.enabled).toBe(false)
  })

  it('is off when the saved settings cannot be understood', async () => {
    const folder = await newFolder()
    await runChromium(folder)
    await writeFile(path.join(folder, 'settings.json'), '{')
    expect((await open(folder)).providers.claude.enabled).toBe(false)
  })

  it('does not keep the app from starting when the settings cannot be saved', async () => {
    const folder = await newFolder()
    await mkdir(folder)
    await chmod(folder, 0o500)
    expect(await createSettingsStore(folder, cipher, { openedBefore: wasOpenedBefore(folder) }).load()).toEqual(DEFAULT_SETTINGS)
  })
})
