import { createCipheriv, createDecipheriv, pbkdf2Sync } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { SafeStorage } from 'electron'
import { describe, expect, it } from 'vitest'
import { keychainCipher } from '../src/main/keychainCipher'
import { createSettingsStore } from '../src/main/settings'
import { tempDir } from './helpers'

/** `invented-key` as AI Pulse 0.3.0 saves it, with the fixed password of Chromium's mock Keychain. */
const SAVED_BY_0_3_0 = 'djEwHLldsH3Vh54cwy2YGiDu7w=='

/** Chromium's format on macOS: `v10`, then AES-128-CBC. Electron 46 offers only these two calls. */
const key = pbkdf2Sync('mock_password', 'saltysalt', 1003, 16, 'sha1')
const iv = Buffer.alloc(16, ' ')
const safeStorage = {
  encryptStringAsync: async (plain: string) => {
    const cipher = createCipheriv('aes-128-cbc', key, iv)
    return Buffer.concat([Buffer.from('v10'), cipher.update(plain), cipher.final()])
  },
  decryptStringAsync: async (encrypted: Buffer) => {
    const decipher = createDecipheriv('aes-128-cbc', key, iv)
    return { shouldReEncrypt: false, result: Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]).toString() }
  }
} as SafeStorage

async function storeWith(secrets: object) {
  const directory = await tempDir()
  const file = path.join(directory, 'secrets.json')
  await writeFile(file, JSON.stringify(secrets))
  return { store: createSettingsStore(directory, keychainCipher(safeStorage)), saved: async () => JSON.parse(await readFile(file, 'utf8')) }
}

describe('saved API keys', () => {
  it('reads a key saved by 0.3.0', async () => {
    const { store } = await storeWith({ minimaxApiKey: SAVED_BY_0_3_0 })
    expect(await store.secret('minimaxApiKey')).toEqual({ apiKey: 'invented-key' })
  })

  it('saves keys as 0.3.0 did, so going back to it keeps them', async () => {
    const { store, saved } = await storeWith({ minimaxApiKey: SAVED_BY_0_3_0 })
    await store.setSecret('opencodeApiKey', 'invented-key')
    expect(await saved()).toEqual({ minimaxApiKey: SAVED_BY_0_3_0, opencodeApiKey: SAVED_BY_0_3_0 })
  })

  it('says that a key cannot be decrypted, and leaves it saved', async () => {
    const { store, saved } = await storeWith({ minimaxApiKey: 'bm90IGEga2V5' })
    expect(await store.secret('minimaxApiKey')).toEqual({ keyProblem: 'unreadable' })
    expect(await store.secret('opencodeApiKey')).toEqual({})
    expect(await saved()).toEqual({ minimaxApiKey: 'bm90IGEga2V5' })
  })
})
