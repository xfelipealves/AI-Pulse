import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PROVIDERS, type ProviderId, type SecretKey, type Settings } from '../shared/types'

/** Claude is not here: Anthropic does not permit other apps to use its login, so only the user can turn it on. */
const DEFAULT_ON: ProviderId[] = ['codex', 'cursor']
const MENU_BAR_DEFAULT: ProviderId[] = ['codex', 'claude']

export const DEFAULT_SETTINGS: Settings = {
  providers: Object.fromEntries(PROVIDERS.map((id) => [id, { enabled: DEFAULT_ON.includes(id), inMenuBar: MENU_BAR_DEFAULT.includes(id) }])) as Settings['providers'],
  showInMenuBar: true,
  refreshSeconds: 60,
  launchAtLogin: false,
  minimaxRegion: 'global'
}

/** The defaults up to 0.3.1, which saved `settings.json` only when the user changed something. */
const DEFAULTS_BEFORE_0_4: Settings = { ...DEFAULT_SETTINGS, providers: { ...DEFAULT_SETTINGS.providers, claude: { enabled: true, inMenuBar: true } } }

/** Written by Chromium, next to the settings, whenever any version of the app opens. */
const CHROMIUM_FILES = ['Preferences', 'Local State', 'Local Storage']

/**
 * Whether AI Pulse has been opened on this Mac before. Ask before the app is ready, since Chromium also writes
 * its files on a first launch. The folder alone proves nothing: Electron creates it when asked for its path.
 */
export function wasOpenedBefore(directory: string): boolean {
  return CHROMIUM_FILES.some((name) => existsSync(path.join(directory, name)))
}

export const REFRESH_CHOICES = [30, 60, 120, 300]

/** Fills gaps with defaults and drops anything unexpected. */
export function normalizeSettings(value: unknown): Settings {
  const raw = isRecord(value) ? value : {}
  const providers = isRecord(raw.providers) ? raw.providers : {}
  return {
    providers: Object.fromEntries(
      PROVIDERS.map((id) => {
        const entry = isRecord(providers[id]) ? providers[id] : {}
        const fallback = DEFAULT_SETTINGS.providers[id]
        return [id, { enabled: bool(entry.enabled, fallback.enabled), inMenuBar: bool(entry.inMenuBar, fallback.inMenuBar) }]
      })
    ) as Settings['providers'],
    showInMenuBar: bool(raw.showInMenuBar, DEFAULT_SETTINGS.showInMenuBar),
    refreshSeconds: REFRESH_CHOICES.includes(raw.refreshSeconds as number) ? (raw.refreshSeconds as number) : DEFAULT_SETTINGS.refreshSeconds,
    launchAtLogin: bool(raw.launchAtLogin, DEFAULT_SETTINGS.launchAtLogin),
    minimaxRegion: raw.minimaxRegion === 'cn' ? 'cn' : 'global'
  }
}

export type Cipher = { encrypt: (plain: string) => Promise<string>; decrypt: (encoded: string) => Promise<string> }

/** A saved API key, or why it cannot be used now. Empty when none is saved. */
export type SavedKey = { apiKey?: string; keyProblem?: keyof typeof KEY_PROBLEMS }

export const KEY_PROBLEMS = {
  waiting: 'macOS is asking for access to your saved API key. Enter your Mac password and choose Always Allow.',
  // After Deny, macOS asks again only when the app starts. A key restored from another Mac has to be saved again.
  unreadable: 'Your saved API key could not be read. Reopen AI Pulse and choose Always Allow, or save the key again in Settings.'
}

/** Tells two API keys apart without revealing either. */
export function keyDigest(apiKey: string): string {
  return createHash('sha256').update(apiKey).digest('hex').slice(0, 8)
}

type StoreOptions = {
  /** How long `secret()` waits for the user to answer a Keychain prompt. */
  patienceMs?: number
  /** Called when a key that `secret()` stopped waiting for has been read or refused. */
  onLateAnswer?: () => void
  /** From `wasOpenedBefore`. Without saved settings, it tells an update from a new installation. */
  openedBefore?: boolean
}

/**
 * Settings live in `settings.json`; API keys are encrypted with `cipher`
 * (Electron safeStorage, backed by the macOS Keychain) in `secrets.json`.
 */
export function createSettingsStore(directory: string, cipher: Cipher, { patienceMs = 3_000, onLateAnswer, openedBefore = false }: StoreOptions = {}) {
  const settingsPath = path.join(directory, 'settings.json')
  const secretsPath = path.join(directory, 'secrets.json')

  /** Changes to one file run one at a time: they share a temporary file, and secrets are read, changed and written back. */
  function queue(): <T>(change: () => Promise<T>) => Promise<T> {
    let lastChange: Promise<unknown> = Promise.resolve()
    return (change) => {
      const result = lastChange.then(change)
      lastChange = result.catch(() => undefined)
      return result
    }
  }
  // Apart, because saving a key may wait for the user to answer a Keychain prompt.
  const inSettingsOrder = queue()
  const inSecretsOrder = queue()

  /** Keys being decrypted, so later calls join an open Keychain prompt instead of asking again. */
  const decrypting = new Map<string, { result: Promise<string>; late: boolean }>()
  function decrypt(encoded: string): { result: Promise<string>; late: boolean } {
    const running = decrypting.get(encoded)
    if (running) return running
    const started = {
      late: false,
      result: cipher.decrypt(encoded).finally(() => {
        decrypting.delete(encoded)
        if (started.late) onLateAnswer?.()
      })
    }
    decrypting.set(encoded, started)
    return started
  }

  async function readJson(filePath: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(filePath, 'utf8'))
    } catch {
      return undefined
    }
  }

  async function writeJson(filePath: string, value: unknown): Promise<void> {
    await mkdir(directory, { recursive: true })
    const temporary = `${filePath}.tmp`
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, filePath)
  }

  async function readSecrets(): Promise<Partial<Record<SecretKey, string>>> {
    const stored = await readJson(secretsPath)
    return isRecord(stored) ? (stored as Partial<Record<SecretKey, string>>) : {}
  }

  return {
    async load(): Promise<Settings> {
      const saved = await access(settingsPath).then(
        () => true,
        () => false
      )
      if (saved) return normalizeSettings(await readJson(settingsPath))
      const first = openedBefore ? DEFAULTS_BEFORE_0_4 : DEFAULT_SETTINGS
      // Saved at once: from the next launch on, a new installation has Chromium's files too.
      await inSettingsOrder(() => writeJson(settingsPath, first)).catch(() => undefined)
      return first
    },
    async save(settings: Settings): Promise<Settings> {
      const normalized = normalizeSettings(settings)
      await inSettingsOrder(() => writeJson(settingsPath, normalized))
      return normalized
    },
    async secret(key: SecretKey): Promise<SavedKey> {
      const encoded = (await readSecrets())[key]
      if (!encoded) return {}
      const reading = decrypt(encoded)
      let timer: NodeJS.Timeout | undefined
      const patience = new Promise<SavedKey>((resolve) => {
        timer = setTimeout(() => {
          reading.late = true
          resolve({ keyProblem: 'waiting' })
        }, patienceMs)
      })
      const answer = reading.result.then(
        (apiKey): SavedKey => ({ apiKey }),
        (): SavedKey => ({ keyProblem: 'unreadable' })
      )
      return Promise.race([answer, patience]).finally(() => clearTimeout(timer))
    },
    async setSecret(key: SecretKey, value: string | null): Promise<void> {
      await inSecretsOrder(async () => {
        const secrets = await readSecrets()
        const trimmed = value?.trim()
        if (trimmed) secrets[key] = await cipher.encrypt(trimmed)
        else delete secrets[key]
        await writeJson(secretsPath, secrets)
      })
    },
    async secretPresence(): Promise<Record<SecretKey, boolean>> {
      const secrets = await readSecrets()
      return { opencodeApiKey: Boolean(secrets.opencodeApiKey), minimaxApiKey: Boolean(secrets.minimaxApiKey) }
    }
  }
}

export type SettingsStore = ReturnType<typeof createSettingsStore>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}
