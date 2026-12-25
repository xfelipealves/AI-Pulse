import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { LoginState, ManagedAccount } from '../../shared/types'
import { claudeConfigDirFor, listClaudeAccounts, removeClaudeAccount } from './claudeAccounts'
import { findBinary, runLogin, type LoginProcess } from './cli'
import { activateCodexAccount, codexLoginHome, listCodexAccounts, removeCodexAccount, storeCodexLogin } from './codexAccounts'

const FAILED = 'Sign-in was cancelled or failed.'

export type AccountManagerOptions = {
  home: string
  codexHome: string
  /** AI Pulse's own data directory, for managed Claude logins and temporary Codex logins. */
  dataDir: string
  onLoginState: (state: LoginState | null) => void
  /** Called after any change to the set of accounts. */
  onAccountsChanged: () => void
}

/** One sign-in attempt. Only the current one may publish; a replaced or cancelled one ends silently. */
type SignIn = { state: LoginState; process?: LoginProcess }

export function createAccountManager(options: AccountManagerOptions) {
  const claudeRoot = path.join(options.dataDir, 'claude-accounts')
  const scratchRoot = path.join(options.dataDir, 'tmp')
  let current: SignIn | undefined

  function begin(provider: LoginState['provider'], accountId: string | undefined): SignIn {
    current?.process?.cancel()
    const signIn: SignIn = { state: { provider, accountId, status: 'running', message: 'Finish signing in in your browser.' } }
    current = signIn
    options.onLoginState(signIn.state)
    return signIn
  }

  function update(signIn: SignIn, change: Partial<LoginState>): void {
    if (signIn !== current) return
    signIn.state = { ...signIn.state, ...change }
    options.onLoginState(signIn.state)
  }

  function finish(signIn: SignIn, status: 'done' | 'error', message: string): void {
    if (signIn === current) {
      current = undefined
      options.onLoginState({ provider: signIn.state.provider, accountId: signIn.state.accountId, status, message })
    }
    if (status === 'done') options.onAccountsChanged()
  }

  async function startCodexLogin(signIn: SignIn): Promise<void> {
    const binary = findBinary('codex')
    if (!binary) return finish(signIn, 'error', 'Codex CLI not found. Install it first.')
    const loginHome = await codexLoginHome(scratchRoot)
    const discard = (): Promise<void> => deleteDirectory(loginHome)
    if (signIn !== current) return discard()
    signIn.process = runLogin({
      binary,
      args: ['-c', 'cli_auth_credentials_store="file"', 'login'],
      env: { ...process.env, CODEX_HOME: loginHome },
      onUrl: (url) => update(signIn, { url }),
      onNeedsCode: () => undefined,
      onExit: (ok) => {
        void (async () => {
          if (!ok || signIn !== current) {
            await discard()
            return finish(signIn, 'error', FAILED)
          }
          try {
            await storeCodexLogin(options.codexHome, loginHome)
            finish(signIn, 'done', 'Account saved.')
          } catch (error) {
            finish(signIn, 'error', error instanceof Error ? error.message : 'Could not save the login.')
          }
        })()
      }
    })
  }

  async function startClaudeLogin(signIn: SignIn): Promise<void> {
    const binary = findBinary('claude')
    if (!binary) return finish(signIn, 'error', 'Claude Code not found. Install it first.')
    const { accountId } = signIn.state
    const configDir = await claudeConfigDirFor(claudeRoot, accountId)
    const discard = async (): Promise<void> => {
      if (!accountId && configDir) await deleteDirectory(configDir)
    }
    if (signIn !== current) return discard()
    let asked = false
    signIn.process = runLogin({
      binary,
      args: ['auth', 'login'],
      env: configDir ? { ...process.env, CLAUDE_CONFIG_DIR: configDir } : { ...process.env },
      // Claude Code keeps waiting after "That doesn't look like the full code."
      codePrompt: /paste code|full code/i,
      onUrl: (url) => update(signIn, { url }),
      onNeedsCode: () => {
        update(signIn, {
          status: 'needs-code',
          message: asked ? 'That code is not complete. Copy all of it, including the # in the middle.' : 'After signing in, paste the code shown in the browser.'
        })
        asked = true
      },
      onExit: (ok) => {
        if (ok) return finish(signIn, 'done', 'Account saved.')
        void discard().then(() => finish(signIn, 'error', FAILED))
      }
    })
  }

  return {
    async list(): Promise<ManagedAccount[]> {
      const [codex, claude] = await Promise.all([listCodexAccounts(options.codexHome), listClaudeAccounts(options.home, claudeRoot)])
      return [...codex, ...claude]
    },
    async startLogin(provider: 'codex' | 'claude', accountId?: string): Promise<void> {
      const signIn = begin(provider, accountId)
      try {
        await (provider === 'codex' ? startCodexLogin(signIn) : startClaudeLogin(signIn))
      } catch (error) {
        finish(signIn, 'error', error instanceof Error ? error.message : FAILED)
      }
    },
    submitCode(code: string): void {
      if (current?.state.status !== 'needs-code') return
      current.process?.submitCode(code)
      update(current, { status: 'running', message: 'Checking the code…' })
    },
    cancelLogin(): void {
      current?.process?.cancel()
      current = undefined
      options.onLoginState(null)
    },
    async activate(id: string): Promise<void> {
      if (!id.startsWith('codex:')) throw new Error('Only Codex accounts can be switched')
      await activateCodexAccount(options.codexHome, id)
      options.onAccountsChanged()
    },
    async remove(id: string): Promise<void> {
      if (id.startsWith('codex:')) await removeCodexAccount(options.codexHome, id)
      else await removeClaudeAccount(options.home, claudeRoot, id)
      options.onAccountsChanged()
    },
    /** Deletes temporary Codex logins left behind when the app quit during a sign-in. */
    deleteLeftovers: () => deleteDirectory(scratchRoot),
    claudeRoot
  }
}

async function deleteDirectory(directory: string): Promise<void> {
  await rm(directory, { recursive: true, force: true }).catch(() => undefined)
}

export type AccountManager = ReturnType<typeof createAccountManager>
