import { access, chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { ManagedAccount } from '../../shared/types'
import { groupLogins, readProfile, readProfiles, type CodexLogin, type Profile } from '../providers/codexProfiles'

/** Codex accounts: `auth.json` (the system login) plus saved profiles in `auth-profiles/`. */
export async function listCodexAccounts(codexHome: string): Promise<ManagedAccount[]> {
  return groupLogins(await readProfiles(codexHome)).map((login) => ({
    id: login.id,
    provider: 'codex',
    email: login.profiles.find((profile) => profile.email)?.email,
    system: login.system,
    active: login.system,
    canActivate: !login.system,
    canRemove: !login.system
  }))
}

/**
 * Makes a saved profile the system login by copying it to `auth.json`. The current login
 * is saved first, so switching never loses an account.
 */
export async function activateCodexAccount(codexHome: string, id: string): Promise<void> {
  const profiles = await readProfiles(codexHome)
  const logins = groupLogins(profiles)
  const target = findLogin(logins, id)
  if (target.system) return
  const current = logins.find((login) => login.system)
  if (current) await saveCurrentLogin(codexHome, current)
  else await saveOtherLogin(codexHome, profiles)
  await atomicCopy(target.profiles[0].filePath, path.join(codexHome, 'auth.json'))
}

/**
 * Codex renews tokens in `auth.json` only, and a renewal makes the older refresh token useless.
 * So the saved profiles of the current login are brought up to date, not just created once.
 */
async function saveCurrentLogin(codexHome: string, { profiles: [current, ...saved] }: CodexLogin): Promise<void> {
  if (saved.length === 0) return saveProfile(codexHome, current.filePath, current.email)
  const outdated = saved.filter((profile) => !(Date.parse(profile.lastRefresh ?? '') > Date.parse(current.lastRefresh ?? '')))
  await Promise.all(outdated.map((profile) => atomicCopy(current.filePath, profile.filePath)))
}

/** An API key login has no account to list or switch back to, but replacing `auth.json` would erase the key. */
async function saveOtherLogin(codexHome: string, profiles: Profile[]): Promise<void> {
  const [current, ...saved] = await Promise.all(profiles.filter((profile) => !profile.accountId).map((profile) => readFile(profile.filePath, 'utf8').then((content) => ({ ...profile, content }))))
  if (current?.key === 'default' && !saved.some((profile) => profile.content === current.content)) await saveProfile(codexHome, current.filePath, 'api-key')
}

/** Deletes the saved profiles of an account that is not the system login. */
export async function removeCodexAccount(codexHome: string, id: string): Promise<void> {
  const login = findLogin(groupLogins(await readProfiles(codexHome)), id)
  if (login.system) throw new Error('The active Codex login cannot be removed here')
  await Promise.all(login.profiles.map((profile) => unlink(profile.filePath)))
}

function findLogin(logins: CodexLogin[], id: string): CodexLogin {
  const login = logins.find((candidate) => candidate.id === id)
  if (!login) throw new Error('Account not found')
  return login
}

/** Temporary `CODEX_HOME` for `codex login`, so the system login is untouched until the result is stored. */
export async function codexLoginHome(scratchRoot: string): Promise<string> {
  await mkdir(scratchRoot, { recursive: true })
  return mkdtemp(path.join(scratchRoot, 'codex-login-'))
}

/**
 * Stores the login written to `loginHome`: it replaces the saved profiles of the same account
 * (and `auth.json` when that account is active), or becomes a new saved profile.
 */
export async function storeCodexLogin(codexHome: string, loginHome: string): Promise<string> {
  try {
    const fresh = await readProfile('login', path.join(loginHome, 'auth.json'))
    if (!fresh?.accountId) throw new Error('Codex did not save a login')
    const login = groupLogins([...(await readProfiles(codexHome)), fresh]).find((candidate) => candidate.profiles.includes(fresh))!
    const stored = login.profiles.filter((profile) => profile !== fresh)
    await Promise.all(stored.map((profile) => atomicCopy(fresh.filePath, profile.filePath)))
    if (!stored.some((profile) => profile.key !== 'default')) await saveProfile(codexHome, fresh.filePath, fresh.email)
    return login.id
  } finally {
    await rm(loginHome, { recursive: true, force: true })
  }
}

async function saveProfile(codexHome: string, source: string, email: string | undefined): Promise<void> {
  const directory = path.join(codexHome, 'auth-profiles')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const base = (email?.split('@')[0] ?? 'account').replace(/[^\w.-]+/g, '-').slice(0, 40) || 'account'
  let name = base
  for (let index = 2; await exists(path.join(directory, `${name}.json`)); index++) name = `${base}-${index}`
  await atomicCopy(source, path.join(directory, `${name}.json`))
}

async function atomicCopy(source: string, destination: string): Promise<void> {
  const temporary = `${destination}.ai-pulse-tmp`
  await copyFile(source, temporary)
  await chmod(temporary, 0o600)
  await rename(temporary, destination)
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false
  )
}
