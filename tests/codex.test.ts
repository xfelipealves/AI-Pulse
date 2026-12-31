import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadCodex, parseUsage } from '../src/main/providers/codex'
import { createSessionReader, type UsageSample } from '../src/main/providers/codexSessions'
import { HttpError } from '../src/main/providers/http'
import type { Account } from '../src/shared/types'
import { limitsLine, member, metaLine, tempDir, writeAuth, writeSession } from './helpers'

const usageBody = (primary: number, secondary: number) => ({
  email: 'live@example.com',
  plan_type: 'plus',
  rate_limit: {
    primary_window: { used_percent: primary, limit_window_seconds: 18_000, reset_at: 1_900_000_000 },
    secondary_window: { used_percent: secondary, limit_window_seconds: 604_800, reset_at: 1_900_500_000 }
  }
})

async function codexHome(): Promise<string> {
  const home = await tempDir()
  await writeAuth(path.join(home, 'auth.json'), 'acct-a', { email: 'a@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } })
  await writeAuth(path.join(home, 'auth-profiles/loginA.json'), 'acct-a')
  await writeAuth(path.join(home, 'auth-profiles/loginB.json'), 'acct-b', { email: 'b@example.com' })
  await writeAuth(path.join(home, 'auth-profiles/empty.json'), undefined)
  return home
}

describe('loadCodex', () => {
  it('returns one account per account ID with live usage from the API', async () => {
    const fetch = vi.fn(async (_url: string, headers: Record<string, string>) => usageBody(headers['ChatGPT-Account-Id'] === 'acct-a' ? 80 : 10, 58))

    const accounts = await loadCodex({ codexHome: await codexHome(), latestSamples: async () => new Map(), fetch })

    expect(fetch).toHaveBeenCalledWith('https://chatgpt.com/backend-api/wham/usage', { Authorization: 'Bearer token-acct-a', 'ChatGPT-Account-Id': 'acct-a' })
    expect(accounts.map((account) => [account.id, account.active, account.windows[0].usedPercent])).toEqual([
      ['codex:acct-a', true, 80],
      ['codex:acct-b', false, 10]
    ])
    expect(accounts[0]).toMatchObject({ email: 'live@example.com', plan: 'ChatGPT Plus', provider: 'codex' })
    expect(accounts[0].windows.map((window) => window.label)).toEqual(['5h', 'Weekly'])
  })

  it('falls back to local session limits, and still says when a saved token was rejected', async () => {
    const sample: UsageSample = { sampledAt: '2026-10-06T10:00:00.000Z', primary: { usedPercent: 42, windowMinutes: 300 } }
    const latestSamples = vi.fn(async () => new Map([['codex:acct-b', sample]]))
    const load = async (status: number): Promise<Account> => {
      const fetch = async (_url: string, headers: Record<string, string>) => (headers['ChatGPT-Account-Id'] === 'acct-b' ? Promise.reject(new HttpError(status)) : usageBody(5, 5))
      return (await loadCodex({ codexHome: await codexHome(), latestSamples, fetch }))[1]
    }
    const local = { email: 'b@example.com', windows: [{ label: '5h', usedPercent: 42 }], updatedAt: sample.sampledAt, local: true }

    expect(await load(401)).toMatchObject({ ...local, error: 'Login expired. Sign in to this account with Codex.' })
    expect(await load(503)).toMatchObject({ ...local, error: undefined })
  })

  it('uses the most recently renewed profile of a login that is not active', async () => {
    const home = await codexHome()
    await writeAuth(path.join(home, 'auth-profiles/zz-renewed.json'), 'acct-b', { email: 'b@example.com' }, { accessToken: 'renewed', lastRefresh: '2026-10-05T00:00:00.000Z' })
    const fetch = vi.fn(async () => usageBody(1, 1))

    await loadCodex({ codexHome: home, latestSamples: async () => new Map(), fetch })

    expect(fetch).toHaveBeenCalledWith(expect.any(String), { Authorization: 'Bearer renewed', 'ChatGPT-Account-Id': 'acct-b' })
  })

  it('shows every person in a shared workspace, each with their own local limits', async () => {
    const home = await tempDir()
    const now = Date.parse('2026-10-06T12:00:00.000Z')
    await writeAuth(path.join(home, 'auth.json'), 'team', member('user-1', 'ada@example.com'))
    await writeAuth(path.join(home, 'auth-profiles/bo.json'), 'team', member('user-2', 'bo@example.com'))
    const session = (name: string, userId: string | undefined, used: number, minute: string) =>
      writeSession(path.join(home, 'sessions'), '2026-10-06', name, [metaLine('team', userId), limitsLine(`2026-10-06T11:${minute}:00.000Z`, used)], new Date(`2026-10-06T11:${minute}:00.000Z`))
    await session('ada', 'user-1', 71, '10')
    await session('bo', 'user-2', 22, '20')
    await session('unknown', undefined, 99, '50')

    const accounts = await loadCodex({ codexHome: home, latestSamples: createSessionReader().latestSamples, fetch: async () => Promise.reject(new HttpError(401)), now: () => now })

    expect(accounts.map((account) => [account.id, account.email, account.active, account.windows[0].usedPercent])).toEqual([
      ['codex:team:user-1', 'ada@example.com', true, 71],
      ['codex:team:user-2', 'bo@example.com', false, 22]
    ])
  })

  it('reports an expired login when there is neither live nor local data', async () => {
    const accounts = await loadCodex({
      codexHome: await codexHome(),
      latestSamples: async () => new Map(),
      fetch: async () => Promise.reject(new HttpError(401))
    })

    expect(accounts[1]).toMatchObject({ windows: [], error: 'Login expired. Sign in to this account with Codex.' })
  })
})

describe('parseUsage', () => {
  it('ignores malformed windows', () => {
    expect(parseUsage({ rate_limit: { primary_window: { used_percent: 'x' } } })).toEqual({ windows: [] })
    expect(parseUsage({ plan_type: 'business', rate_limit: null })).toEqual({ windows: [], plan: 'ChatGPT Business' })
  })
})
