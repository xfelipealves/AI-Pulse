import { chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { augmentedPath, findBinary, firstUrl } from '../src/main/accounts/cli'
import { activateCodexAccount, listCodexAccounts, removeCodexAccount, storeCodexLogin } from '../src/main/accounts/codexAccounts'
import { claudeConfigDirFor, listClaudeAccounts, removeClaudeAccount } from '../src/main/accounts/claudeAccounts'
import { keychainServiceFor } from '../src/main/providers/claude'
import { askKeychainAgain, readKeychain } from '../src/main/providers/keychain'
import { member, tempDir, writeAuth } from './helpers'

async function codexHome(): Promise<string> {
  const home = await tempDir()
  await writeAuth(path.join(home, 'auth.json'), 'acct-a', { email: 'a@example.com' })
  await writeAuth(path.join(home, 'auth-profiles/loginB.json'), 'acct-b', { email: 'b@example.com' })
  return home
}

const accountOf = async (file: string): Promise<string> => JSON.parse(await readFile(file, 'utf8')).tokens.account_id
const tokenOf = async (file: string): Promise<string> => JSON.parse(await readFile(file, 'utf8')).tokens.access_token

describe('Codex accounts', () => {
  it('lists the system login and saved profiles', async () => {
    expect(await listCodexAccounts(await codexHome())).toEqual([
      { id: 'codex:acct-a', provider: 'codex', email: 'a@example.com', system: true, active: true, canActivate: false, canRemove: false },
      { id: 'codex:acct-b', provider: 'codex', email: 'b@example.com', system: false, active: false, canActivate: true, canRemove: true }
    ])
  })

  it('switches accounts without losing the previous login', async () => {
    const home = await codexHome()

    await activateCodexAccount(home, 'codex:acct-b')

    expect(await accountOf(path.join(home, 'auth.json'))).toBe('acct-b')
    expect((await readdir(path.join(home, 'auth-profiles'))).sort()).toEqual(['a.json', 'loginB.json'])
    expect(await accountOf(path.join(home, 'auth-profiles/a.json'))).toBe('acct-a')
  })

  it('updates the saved profile of the current login, because Codex renews tokens in auth.json only', async () => {
    const home = await codexHome()
    const saved = path.join(home, 'auth-profiles/a.json')
    await writeAuth(saved, 'acct-a', { email: 'a@example.com' }, { accessToken: 'before-renewal', lastRefresh: '2026-10-01T00:00:00.000Z' })
    await writeAuth(path.join(home, 'auth.json'), 'acct-a', { email: 'a@example.com' }, { accessToken: 'renewed', lastRefresh: '2026-10-05T00:00:00.000Z' })

    await activateCodexAccount(home, 'codex:acct-b')
    expect(await tokenOf(saved)).toBe('renewed')

    await activateCodexAccount(home, 'codex:acct-a')
    expect(await tokenOf(path.join(home, 'auth.json'))).toBe('renewed')
    expect((await readdir(path.join(home, 'auth-profiles'))).sort()).toEqual(['a.json', 'loginB.json'])
  })

  it('does not replace a saved profile that is newer than the current login', async () => {
    const home = await codexHome()
    const saved = path.join(home, 'auth-profiles/a.json')
    await writeAuth(saved, 'acct-a', {}, { accessToken: 'signed-in-again', lastRefresh: '2026-10-09T00:00:00.000Z' })

    await activateCodexAccount(home, 'codex:acct-b')

    expect(await tokenOf(saved)).toBe('signed-in-again')
  })

  it('keeps an API key login once when switching away from it', async () => {
    const home = await codexHome()
    const apiKeyLogin = JSON.stringify({ OPENAI_API_KEY: 'invented-key', tokens: null })
    for (let round = 0; round < 2; round++) {
      await writeFile(path.join(home, 'auth.json'), apiKeyLogin)
      await activateCodexAccount(home, 'codex:acct-b')
    }

    expect(await readFile(path.join(home, 'auth-profiles/api-key.json'), 'utf8')).toBe(apiKeyLogin)
    expect((await readdir(path.join(home, 'auth-profiles'))).sort()).toEqual(['api-key.json', 'loginB.json'])
    expect((await listCodexAccounts(home)).map((account) => account.id)).toEqual(['codex:acct-b'])
  })

  it('removes saved profiles but never the active login', async () => {
    const home = await codexHome()
    await expect(removeCodexAccount(home, 'codex:acct-a')).rejects.toThrow(/cannot be removed/)
    await removeCodexAccount(home, 'codex:acct-b')
    expect(await readdir(path.join(home, 'auth-profiles'))).toEqual([])
  })

  it('stores a fresh login as a new profile, or over the profiles of the same account', async () => {
    const home = await codexHome()
    const login = await tempDir()
    await writeAuth(path.join(login, 'auth.json'), 'acct-c', { email: 'new.person@example.com' })
    expect(await storeCodexLogin(home, login)).toBe('codex:acct-c')
    expect(await accountOf(path.join(home, 'auth-profiles/new.person.json'))).toBe('acct-c')

    const again = await tempDir()
    await writeAuth(path.join(again, 'auth.json'), 'acct-a', { email: 'a@example.com' })
    await writeFile(path.join(again, 'marker'), '')
    await storeCodexLogin(home, again)
    expect((await readdir(path.join(home, 'auth-profiles'))).sort()).toEqual(['a.json', 'loginB.json', 'new.person.json'])
    await expect(readdir(again)).rejects.toThrow()
  })

  it('keeps the logins that it copies readable only by the user', async () => {
    const home = await tempDir()
    await writeAuth(path.join(home, 'auth.json'), 'acct-a', { email: 'a@example.com' })
    const login = await tempDir()
    await writeAuth(path.join(login, 'auth.json'), 'acct-b', { email: 'b@example.com' })

    await storeCodexLogin(home, login)
    await activateCodexAccount(home, 'codex:acct-b')

    const permissions = async (file: string): Promise<string> => ((await stat(path.join(home, file))).mode & 0o777).toString(8)
    for (const file of ['auth.json', 'auth-profiles/a.json', 'auth-profiles/b.json']) expect(await permissions(file)).toBe('600')
    expect(await permissions('auth-profiles')).toBe('700')
  })
})

describe('Codex logins that share a ChatGPT workspace', () => {
  async function workspaceHome(): Promise<string> {
    const home = await tempDir()
    await writeAuth(path.join(home, 'auth.json'), 'team', member('user-1', 'ada@example.com'), { accessToken: 'ada' })
    await writeAuth(path.join(home, 'auth-profiles/bo.json'), 'team', member('user-2', 'bo@example.com'), { accessToken: 'bo' })
    return home
  }

  it('lists each person', async () => {
    expect((await listCodexAccounts(await workspaceHome())).map((account) => [account.id, account.email, account.active, account.canRemove])).toEqual([
      ['codex:team:user-1', 'ada@example.com', true, false],
      ['codex:team:user-2', 'bo@example.com', false, true]
    ])
  })

  it('stores a new person without replacing the others', async () => {
    const home = await workspaceHome()
    const login = await tempDir()
    await writeAuth(path.join(login, 'auth.json'), 'team', member('user-3', 'cy@example.com'), { accessToken: 'cy' })

    expect(await storeCodexLogin(home, login)).toBe('codex:team:user-3')

    expect(await tokenOf(path.join(home, 'auth.json'))).toBe('ada')
    expect(await tokenOf(path.join(home, 'auth-profiles/bo.json'))).toBe('bo')
    expect(await tokenOf(path.join(home, 'auth-profiles/cy.json'))).toBe('cy')
  })

  it('switches and removes only the chosen person', async () => {
    const home = await workspaceHome()

    await activateCodexAccount(home, 'codex:team:user-2')
    expect(await tokenOf(path.join(home, 'auth.json'))).toBe('bo')
    expect(await tokenOf(path.join(home, 'auth-profiles/ada.json'))).toBe('ada')

    await removeCodexAccount(home, 'codex:team:user-1')
    expect(await readdir(path.join(home, 'auth-profiles'))).toEqual(['bo.json'])
    await expect(removeCodexAccount(home, 'codex:team:user-1')).rejects.toThrow('Account not found')
  })
})

describe('Claude config directories', () => {
  it('creates a directory for new logins and rejects path tricks', async () => {
    const root = await tempDir()
    expect(await claudeConfigDirFor(root, 'claude:system')).toBeUndefined()
    const directory = await claudeConfigDirFor(root, undefined, 36)
    expect(directory?.startsWith(path.join(root, 'account-10-'))).toBe(true)
    expect(await claudeConfigDirFor(root, `claude:${path.basename(directory!)}`)).toBe(directory)
    await expect(claudeConfigDirFor(root, 'claude:../../etc')).rejects.toThrow('Invalid account')
  })

  it('gives two sign-ins at the same moment a folder each, since one that fails deletes its own', async () => {
    const root = path.join(await tempDir(), 'claude-accounts')
    const folders = await Promise.all([1, 2].map(() => claudeConfigDirFor(root, undefined, 36)))
    expect(new Set(folders).size).toBe(2)
    expect((await stat(folders[0]!)).mode & 0o777).toBe(0o700)
  })
})

describe('Claude accounts', () => {
  it('leaves out a login that has not finished signing in', async () => {
    const root = await tempDir()
    for (const name of ['signing-in', 'with-token', 'with-email']) await mkdir(path.join(root, name))
    await writeFile(path.join(root, 'with-email/.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'work@example.com' } }))

    const accounts = await listClaudeAccounts('/nowhere', root, async (service) => (service === keychainServiceFor(path.join(root, 'with-token')) ? 'invented' : undefined))

    expect(accounts.map((account) => [account.id, account.email])).toEqual([
      ['claude:system', undefined],
      ['claude:with-email', 'work@example.com'],
      ['claude:with-token', undefined]
    ])
  })
})

describe('removeClaudeAccount', () => {
  it('deletes the folder and the Keychain item of that login only', async () => {
    const root = await tempDir()
    for (const name of ['account-a', 'account-b']) await mkdir(path.join(root, name))
    const forget = vi.fn(async () => undefined)

    await removeClaudeAccount('/nowhere', root, 'claude:account-a', forget)

    expect(forget.mock.calls).toEqual([[keychainServiceFor(path.join(root, 'account-a'))]])
    expect(await readdir(root)).toEqual(['account-b'])
  })

  it('never touches the system login, or anything that is not a listed login', async () => {
    const root = path.join(await tempDir(), 'claude-accounts')
    await mkdir(path.join(root, 'account-a'), { recursive: true })
    const forget = vi.fn(async () => undefined)

    for (const id of ['claude:system', 'claude:..', 'claude:', 'claude:account-a/..', 'claude:account-x']) await expect(removeClaudeAccount('/nowhere', root, id, forget)).rejects.toThrow()

    expect(forget).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual(['account-a'])
  })
})

describe('readKeychain', () => {
  async function fakeSecurity(script: string): Promise<string> {
    const file = path.join(await tempDir(), 'security')
    await writeFile(file, `#!/bin/sh\n${script}\n`)
    await chmod(file, 0o755)
    return file
  }

  it('tells a missing item from a Keychain that could not be read', async () => {
    expect(await readKeychain('service', await fakeSecurity('echo "$3"'))).toBe('service')
    expect(await readKeychain('service', await fakeSecurity('exit 44'))).toBeUndefined()
    await expect(readKeychain('service', await fakeSecurity('echo invented-secret; exit 36'))).rejects.toThrow(/^The Keychain could not be read$/)
  })

  it('does not ask again on every refresh after a refusal, only later or on request', async () => {
    const log = path.join(await tempDir(), 'calls')
    const refuse = await fakeSecurity(`echo "$3" >> "${log}"; exit 128`)
    let time = 0
    const callsAfter = async (service: string, minute: number, security = refuse): Promise<number> => {
      time = minute * 60_000
      await expect(readKeychain(service, security, () => time)).rejects.toThrow('The Keychain could not be read')
      return (await readFile(log, 'utf8')).trim().split('\n').length
    }

    expect([await callsAfter('claude', 0), await callsAfter('claude', 1), await callsAfter('claude', 14)]).toEqual([1, 1, 1])
    expect(await callsAfter('cursor', 14)).toBe(2)
    expect(await callsAfter('claude', 15)).toBe(3)
    askKeychainAgain()
    expect(await callsAfter('claude', 16)).toBe(4)
    // The clock is set back.
    expect(await callsAfter('claude', -600)).toBe(5)

    const notShown = await fakeSecurity(`echo "$3" >> "${log}"; exit 36`)
    expect([await callsAfter('locked', 0, notShown), await callsAfter('locked', 1, notShown)]).toEqual([6, 7])
  })
})

describe('CLI helpers', () => {
  it('finds the sign-in URL inside terminal escape sequences', () => {
    expect(firstUrl('visit: \x1b]8;;https://claude.com/oauth?a=1&b=2\x1b\\https://claude.com/oauth')).toBe('https://claude.com/oauth?a=1&b=2')
    expect(firstUrl('nothing here')).toBeUndefined()
  })

  it('finds CLIs installed with nvm when opened from Finder, newest Node first', async () => {
    const home = await tempDir()
    for (const version of ['v9.1.0', 'v22.3.0', 'v22.11.0']) await mkdir(path.join(home, '.nvm/versions/node', version, 'bin'), { recursive: true })
    const installed = ['v9.1.0', 'v22.11.0'].map((version) => path.join(home, '.nvm/versions/node', version, 'bin/codex'))

    const searchPath = augmentedPath({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }, home)

    expect(findBinary('codex', searchPath, (file) => installed.includes(file))).toBe(installed[1])
    expect(augmentedPath({ PATH: '/custom/bin' }, '/nowhere').split(path.delimiter)[0]).toBe('/custom/bin')
  })

  it('searches the augmented PATH', async () => {
    const directory = await tempDir()
    await mkdir(path.join(directory, 'bin'))
    expect(findBinary('codex', ['/missing', path.join(directory, 'bin')].join(path.delimiter), (file) => file === path.join(directory, 'bin/codex'))).toBe(path.join(directory, 'bin/codex'))
  })
})
