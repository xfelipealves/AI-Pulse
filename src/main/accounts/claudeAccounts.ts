import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import type { ManagedAccount } from '../../shared/types'
import { deleteKeychain, readKeychain, type KeychainReader } from '../providers/keychain'
import { listClaudeLogins } from '../providers/claude'

/**
 * Claude Code accounts: the system login plus logins AI Pulse created, each in its own
 * `CLAUDE_CONFIG_DIR` under `managedRoot`. Switching the system login is not offered: Claude
 * rotates refresh tokens, so two copies of one login would sign each other out.
 */
export async function listClaudeAccounts(home: string, managedRoot: string, keychain: KeychainReader = readKeychain): Promise<ManagedAccount[]> {
  const logins = await listClaudeLogins(home, managedRoot)
  // An unreadable Keychain does not hide a login that may be there.
  const hasToken = (service: string): Promise<boolean> => keychain(service).then(Boolean, () => true)
  // A managed login with neither an email nor a token is still signing in, or never finished.
  const finished = await Promise.all(logins.map(async (login) => !login.configDir || Boolean(login.email) || (await hasToken(login.keychainService))))
  return logins
    .filter((_, index) => finished[index])
    .map((login) => ({
      id: login.id,
      provider: 'claude',
      email: login.email,
      system: !login.configDir,
      active: !login.configDir,
      canActivate: false,
      canRemove: Boolean(login.configDir),
      addedAt: login.addedAt
    }))
}

/** Config directory for a login: an existing managed one, a new one, or none for the system login. */
export async function claudeConfigDirFor(managedRoot: string, id: string | undefined, now = Date.now()): Promise<string | undefined> {
  if (id === 'claude:system') return undefined
  if (!id) {
    await mkdir(managedRoot, { recursive: true, mode: 0o700 })
    // The time keeps accounts in the order they were added. Alone, it would give two requests at once the same folder.
    return mkdtemp(path.join(managedRoot, `account-${now.toString(36)}-`))
  }
  const name = id.replace(/^claude:/, '')
  if (!/^[\w-]+$/.test(name)) throw new Error('Invalid account')
  const directory = path.join(managedRoot, name)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  return directory
}

export async function removeClaudeAccount(home: string, managedRoot: string, id: string, forget: (service: string) => Promise<void> = deleteKeychain): Promise<void> {
  const login = (await listClaudeLogins(home, managedRoot)).find((candidate) => candidate.id === id)
  if (!login?.configDir) throw new Error('The system Claude login cannot be removed here')
  await forget(login.keychainService)
  await rm(login.configDir, { recursive: true, force: true })
}
