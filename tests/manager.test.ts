import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runLogin } from '../src/main/accounts/cli'
import { createAccountManager } from '../src/main/accounts/manager'
import type { LoginState } from '../src/shared/types'
import { idToken, tempDir } from './helpers'

const originalPath = process.env.PATH
const uncaught = vi.fn()
/** Waits for a script that was just written. macOS checks each new one before its first run, which takes seconds on a busy Mac. */
const soon = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, 20_000)

beforeEach(() => {
  uncaught.mockClear()
  process.on('uncaughtException', uncaught)
})
afterEach(() => {
  process.env.PATH = originalPath
  process.off('uncaughtException', uncaught)
})

/** Puts a shell script first in PATH under the name of a CLI. */
async function fakeCli(name: string, script: string): Promise<string> {
  const directory = await tempDir()
  const file = path.join(directory, name)
  await writeFile(file, `#!/bin/sh\n${script}\n`)
  await chmod(file, 0o755)
  process.env.PATH = `${directory}:${originalPath}`
  return file
}

async function setup() {
  const dataDir = await tempDir()
  const codexHome = path.join(dataDir, 'codex-home')
  const states: Array<LoginState | null> = []
  const onAccountsChanged = vi.fn()
  const manager = createAccountManager({ home: dataDir, codexHome, dataDir, onLoginState: (state) => states.push(state), onAccountsChanged })
  const reaches = (status: string) => soon(() => expect(states.at(-1)?.status).toBe(status))
  const entries = (directory: string) => readdir(path.join(dataDir, directory)).catch(() => [])
  return { manager, states, onAccountsChanged, reaches, entries, codexHome, dataDir }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('signing in', () => {
  it('stores a finished Codex login and removes the temporary one', async () => {
    const auth = JSON.stringify({ tokens: { account_id: 'acct-n', access_token: 'invented', id_token: idToken({ email: 'new@example.com' }) } })
    await fakeCli('codex', `echo https://example.com/login\nprintf '%s' '${auth}' > "$CODEX_HOME/auth.json"`)
    const { manager, states, onAccountsChanged, reaches, entries, codexHome } = await setup()

    await manager.startLogin('codex')
    await reaches('done')

    expect(states[0]).toMatchObject({ provider: 'codex', status: 'running' })
    expect(await readFile(path.join(codexHome, 'auth-profiles/new.json'), 'utf8')).toBe(auth)
    expect(onAccountsChanged).toHaveBeenCalledTimes(1)
    expect(await entries('tmp')).toEqual([])
  })

  it('passes the pasted code to Claude Code, and forgets a login that failed', async () => {
    await fakeCli('claude', 'echo "Paste code here"; read code; [ "$code" = good ]')
    const { manager, reaches, entries } = await setup()

    await manager.startLogin('claude')
    await reaches('needs-code')
    manager.submitCode(' good ')
    await reaches('done')
    expect(await entries('claude-accounts')).toHaveLength(1)

    await manager.startLogin('claude')
    await reaches('needs-code')
    manager.submitCode('bad')
    await reaches('error')
    expect(await entries('claude-accounts')).toHaveLength(1)
  })

  it('asks again when Claude Code says the code is not complete', async () => {
    await fakeCli(
      'claude',
      'printf "Paste code here if prompted > "; while read code; do case "$code" in *"#"*) exit 0;; *) echo "That does not look like the full code. Copy all of it.";; esac; done'
    )
    const { manager, states, reaches } = await setup()

    await manager.startLogin('claude')
    await reaches('needs-code')
    manager.submitCode('half')
    expect(states.at(-1)?.status).toBe('running')
    await reaches('needs-code')
    expect(states.at(-1)?.message).toMatch(/not complete/)

    manager.submitCode('half#other-half')
    await reaches('done')
  })

  it('stays quiet after a cancelled login ends', async () => {
    await fakeCli('claude', 'echo https://example.com/login; exec sleep 30')
    const { manager, states, onAccountsChanged, entries } = await setup()
    await manager.startLogin('claude')
    await soon(() => expect(states.at(-1)?.url).toBe('https://example.com/login'))

    manager.cancelLogin()

    await soon(async () => expect(await entries('claude-accounts')).toEqual([]))
    expect(states.at(-1)).toBeNull()
    expect(onAccountsChanged).not.toHaveBeenCalled()
  })

  it('keeps the new login when an earlier one is replaced', async () => {
    await fakeCli('codex', 'sleep 0.3; echo https://example.com/login; exec sleep 30')
    const { manager, states, entries } = await setup()

    await manager.startLogin('codex')
    await manager.startLogin('codex', 'codex:acct-b')
    await soon(() => expect(states.at(-1)).toMatchObject({ accountId: 'codex:acct-b', status: 'running', url: 'https://example.com/login' }))

    expect(states.some((state) => state?.status === 'error')).toBe(false)
    await soon(async () => expect(await entries('tmp')).toHaveLength(1))
    manager.cancelLogin()
    await soon(async () => expect(await entries('tmp')).toEqual([]))
    expect(uncaught).not.toHaveBeenCalled()
  })

  it('starts only one process when two logins are requested at once', async () => {
    const log = path.join(await tempDir(), 'started')
    await fakeCli('codex', `echo started >> ${log}; exec sleep 30`)
    const { manager } = await setup()

    await Promise.all([manager.startLogin('codex'), manager.startLogin('codex')])
    await soon(() => readFile(log, 'utf8'))
    await pause(200)
    manager.cancelLogin()

    expect(await readFile(log, 'utf8')).toBe('started\n')
  })

  it('deletes temporary logins left by an earlier run', async () => {
    const { manager, entries, dataDir } = await setup()
    await mkdir(path.join(dataDir, 'tmp/codex-login-old'), { recursive: true })
    await writeFile(path.join(dataDir, 'tmp/codex-login-old/auth.json'), '{}')

    await manager.deleteLeftovers()

    expect(await entries('tmp')).toEqual([])
  })
})

describe('runLogin', () => {
  it('survives a code sent to a CLI that closed its input', async () => {
    const binary = await fakeCli('claude', 'exec 0<&-; echo "Paste code here"; sleep 0.3; exit 3')
    const onExit = vi.fn()
    const login = runLogin({ binary, args: [], env: process.env, codePrompt: /paste code/i, onUrl: () => undefined, onNeedsCode: () => login.submitCode('x'), onExit })

    await soon(() => expect(onExit).toHaveBeenCalledTimes(1))

    expect(onExit.mock.calls[0][0]).toBe(false)
    expect(uncaught).not.toHaveBeenCalled()
  })

  it('reports the whole URL when it arrives in pieces', async () => {
    const binary = await fakeCli('claude', 'printf "open https://example.com/oauth?client"; sleep 0.2; printf "=abc then https://example.com/help\\n"')
    const urls: string[] = []
    const onExit = vi.fn()
    runLogin({ binary, args: [], env: process.env, onUrl: (url) => urls.push(url), onNeedsCode: () => undefined, onExit })

    await soon(() => expect(onExit).toHaveBeenCalled())

    expect(urls.at(-1)).toBe('https://example.com/oauth?client=abc')
  })
})
