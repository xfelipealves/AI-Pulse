import type { SafeStorage } from 'electron'
import type { Cipher } from './settings'

/**
 * Encrypts with a key that Electron keeps in the macOS Keychain. The first use may wait for the
 * user to answer a Keychain prompt.
 */
export function keychainCipher(safeStorage: SafeStorage): Cipher {
  return {
    encrypt: async (plain) => (await safeStorage.encryptStringAsync(plain)).toString('base64'),
    decrypt: async (encoded) => (await safeStorage.decryptStringAsync(Buffer.from(encoded, 'base64'))).result
  }
}
