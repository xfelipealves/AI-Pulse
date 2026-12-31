import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FetchJson } from '../src/main/providers/http'
import { loadClaude } from '../src/main/providers/claude'
import { loadCodex } from '../src/main/providers/codex'
import { loadCursor } from '../src/main/providers/cursor'
import { loadMiniMax } from '../src/main/providers/minimax'
import { loadOpenCode } from '../src/main/providers/opencode'
import type { Account, Snapshot } from '../src/shared/types'
import { buildSnapshot, menuBarTitle, type Loader } from '../src/main/snapshot'
import { idToken, tempDir, writeAuth } from './helpers'

const account = (overrides: Partial<Account>): Account => ({ id: 'x', provider: 'codex', active: true, windows: [], ...overrides })
const window = (usedPercent: number) => ({ label: '5h', usedPercent })
const loader = (load: Loader['load'], provider: Loader['provider'] = 'codex'): Loader => ({ provider, load })
const minutes = (count: number): number => count * 60_000
const at = (minute: number): string => new Date(minutes(minute)).toISOString()

describe('buildSnapshot', () => {
  it('orders accounts by provider, active first, and survives a failing provider', async () => {
    const snapshot = await buildSnapshot(
      [
        loader(async () => [account({ id: 'claude', provider: 'claude' })], 'claude'),
        loader(async () => Promise.reject(new Error('boom')), 'cursor'),
        loader(async () => [account({ id: 'codex:b', active: false }), account({ id: 'codex:a' })])
      ],
      undefined,
      () => 0
    )

    expect(snapshot.generatedAt).toBe('1970-01-01T00:00:00.000Z')
    expect(snapshot.accounts.map((entry) => entry.id)).toEqual(['codex:a', 'codex:b', 'claude'])
  })

  it('keeps the previous values, with their age, when a live request fails transiently, but not after a login error', async () => {
    const previous: Snapshot = {
      generatedAt: at(0),
      accounts: [account({ id: 'claude', provider: 'claude', email: 'ada@example.com', plan: 'Claude Max', windows: [window(30)] }), account({ id: 'codex:a', windows: [window(50)] })]
    }
    const load = async (): Promise<Account[]> => [
      account({ id: 'claude', provider: 'claude', error: 'Usage unavailable' }),
      account({ id: 'codex:a', error: 'Login expired. Sign in to this account with Codex.' })
    ]

    const next = await buildSnapshot([loader(load)], previous, () => minutes(1))
    const later = await buildSnapshot([loader(load)], next, () => minutes(180))

    for (const snapshot of [next, later]) {
      expect(snapshot.accounts.find((entry) => entry.id === 'claude')).toEqual(
        account({ id: 'claude', provider: 'claude', email: 'ada@example.com', plan: 'Claude Max', windows: [window(30)], updatedAt: at(0) })
      )
      expect(snapshot.accounts.find((entry) => entry.id === 'codex:a')).toMatchObject({ windows: [] })
    }
  })

  it('keeps the accounts of a provider that throws, and only those', async () => {
    const claude = account({ id: 'claude:system', provider: 'claude', windows: [window(30)] })
    const previous: Snapshot = { generatedAt: at(0), accounts: [claude, account({ windows: [window(50)] })] }

    const next = await buildSnapshot([loader(async () => Promise.reject(new Error('keychain')), 'claude'), loader(async () => [])], previous)

    expect(next.accounts).toEqual([{ ...claude, updatedAt: at(0) }])
  })

  it.each<[Loader['provider'], usage: unknown, none: unknown]>([
    ['claude', { five_hour: { utilization: 96 } }, { five_hour: null, seven_day: null }],
    ['codex', { rate_limit: { primary_window: { used_percent: 96 } } }, { plan_type: 'business', rate_limit: null }],
    ['cursor', { individualUsage: { plan: { totalPercentUsed: 96 } } }, { membershipType: 'free' }],
    ['opencode', { usage: { rolling: { usagePercent: 96 } } }, { usage: null }]
  ])('keeps the %s values when the answer is not about usage, but not when there are no limits', async (provider, usage, none) => {
    const home = await tempDir()
    await writeAuth(path.join(home, 'auth.json'), 'acct-a')
    let answer = usage
    const fetch: FetchJson = async () => answer
    const token = JSON.stringify({ claudeAiOauth: { accessToken: 'invented' } })
    const loaders: Partial<Record<Loader['provider'], Loader['load']>> = {
      claude: () => loadClaude({ home, managedRoot: '/nowhere', readKeychain: async () => token, userAgent: async () => 'ua', fetch }),
      codex: () => loadCodex({ codexHome: home, latestSamples: async () => new Map(), fetch }),
      cursor: () => loadCursor({ home, readKeychain: async () => idToken({ sub: 'auth0|ada' }), readAppState: async () => undefined, fetch }),
      opencode: () => loadOpenCode({ home, apiKey: 'invented', fetch })
    }
    const refresh = (previous?: Snapshot): Promise<Snapshot> => buildSnapshot([loader(loaders[provider]!, provider)], previous)

    const before = await refresh()
    for (const body of [{}, null, [], { error: { type: 'overloaded' } }]) {
      answer = body
      expect((await refresh(before)).accounts).toMatchObject([{ windows: [{ usedPercent: 96 }], updatedAt: before.generatedAt }])
    }
    answer = none
    const [account] = (await refresh(before)).accounts
    expect(account).toMatchObject({ windows: [] })
    expect(account.error).toBeUndefined()
  })

  it('clears the age once live values are back', async () => {
    const previous: Snapshot = { generatedAt: at(9), accounts: [account({ windows: [window(30)], updatedAt: at(0) })] }
    const next = await buildSnapshot([loader(async () => [account({ windows: [window(31)] })])], previous, () => minutes(10))
    expect(next.accounts[0]).toEqual(account({ windows: [window(31)] }))
  })

  it('never shows the values of whoever was signed in before', async () => {
    const previous: Snapshot = { generatedAt: at(0), accounts: [account({ id: 'claude:system', provider: 'claude', email: 'ada@example.com', windows: [window(91)] })] }
    const next = await buildSnapshot([loader(async () => [account({ id: 'claude:system', provider: 'claude', email: 'bo@example.com', error: 'Usage unavailable' })])], previous)
    expect(next.accounts[0]).toMatchObject({ windows: [], error: 'Usage unavailable' })
  })

  it('never shows the values of the API key or the organization used before', async () => {
    const home = await tempDir()
    let online = true
    const fetch: FetchJson = async (url) => {
      if (!online) throw new TypeError('fetch failed')
      if (url.includes('opencode')) return { usage: { rolling: { usagePercent: 91 } } }
      return url.includes('minimax') ? { model_remains: [{ current_interval_remaining_percent: 9 }] } : { five_hour: { utilization: 91 } }
    }
    const token = JSON.stringify({ claudeAiOauth: { accessToken: 'invented' } })
    const refresh = async (login: string | undefined, previous?: Snapshot): Promise<Snapshot> => {
      // Claude Code rewrites this file while it works, so for a moment it may not say who is signed in.
      await writeFile(path.join(home, '.claude.json'), login ? JSON.stringify({ oauthAccount: { emailAddress: 'ada@example.com', organizationUuid: login } }) : '')
      return buildSnapshot(
        [
          loader(() => loadClaude({ home, managedRoot: '/nowhere', readKeychain: async () => token, userAgent: async () => 'ua', fetch }), 'claude'),
          loader(() => loadOpenCode({ home, apiKey: login ?? 'one', fetch }), 'opencode'),
          loader(() => loadMiniMax({ apiKey: login ?? 'one', region: 'global', fetch }), 'minimax')
        ],
        previous
      )
    }
    const kept = { windows: [{ usedPercent: 91 }], error: undefined }

    const before = await refresh('one')
    online = false
    expect((await refresh('one', before)).accounts).toMatchObject([kept, kept, kept])
    expect((await refresh('two', before)).accounts).toMatchObject(Array(3).fill({ windows: [], error: 'Usage unavailable' }))
    const unknown = await refresh(undefined, before)
    expect(unknown.accounts).toMatchObject([kept, kept, kept])
    expect((await refresh('two', unknown)).accounts[0]).toMatchObject({ windows: [] })
  })

  it('never shows the values of whoever used the Cursor CLI before, whose email is not known yet', async () => {
    const cursor = (user: string, fetch: FetchJson) =>
      loader(() => loadCursor({ home: '/nowhere', readKeychain: async () => idToken({ sub: `auth0|${user}` }), readAppState: async () => undefined, fetch }), 'cursor')
    const online: FetchJson = async (url) => (url.endsWith('/auth/me') ? { email: 'ada@example.com' } : { individualUsage: { plan: { totalPercentUsed: 91 } } })
    const offline: FetchJson = async () => Promise.reject(new TypeError('fetch failed'))
    const previous = await buildSnapshot([cursor('ada', online)], undefined)

    expect((await buildSnapshot([cursor('ada', offline)], previous)).accounts).toMatchObject([{ email: 'ada@example.com', windows: [{ usedPercent: 91 }] }])
    expect((await buildSnapshot([cursor('bo', offline)], previous)).accounts).toMatchObject([{ email: undefined, windows: [], error: 'Usage unavailable' }])
  })

  it('prefers recent live values over older local ones, and newer local ones over old live values', async () => {
    const live: Snapshot = { generatedAt: at(60), accounts: [account({ windows: [window(88)] })] }
    const local = (minute: number) => loader(async () => [account({ windows: [window(12)], updatedAt: at(minute), local: true })])

    expect((await buildSnapshot([local(5)], live)).accounts[0]).toMatchObject({ windows: [window(88)], updatedAt: at(60), local: undefined })
    expect((await buildSnapshot([local(61)], live)).accounts[0]).toMatchObject({ windows: [window(12)], updatedAt: at(61), local: true })
  })

  it('keeps saying that a login expired next to values from before that', async () => {
    const live: Snapshot = { generatedAt: at(60), accounts: [account({ windows: [window(88)] })] }
    const expired = loader(async () => [account({ windows: [window(12)], updatedAt: at(5), local: true, error: 'Login expired.' })])

    const next = await buildSnapshot([expired], live)
    const later = await buildSnapshot([expired], next)
    for (const snapshot of [next, later]) expect(snapshot.accounts[0]).toMatchObject({ windows: [window(88)], updatedAt: at(60), error: 'Login expired.' })

    const renewed = await buildSnapshot([loader(async () => [account({ windows: [window(3)] })])], later)
    expect(renewed.accounts[0]).toEqual(account({ windows: [window(3)] }))
  })
})

describe('menuBarTitle', () => {
  it('shows each active account', () => {
    const snapshot: Snapshot = {
      generatedAt: '',
      accounts: [
        account({ id: 'codex:b', active: false, windows: [window(99)] }),
        account({ id: 'codex:a', windows: [window(79.6)] }),
        account({ id: 'claude', provider: 'claude', windows: [window(6)] }),
        account({ id: 'cursor', provider: 'cursor', error: 'Usage unavailable' })
      ]
    }
    expect(menuBarTitle(snapshot)).toBe('Codex 80% · Claude 6%')
    expect(menuBarTitle(undefined)).toBe('')
  })

  it('shows the fullest limit, since any of them can stop the work', () => {
    const limits = (...windows: Array<[label: string, usedPercent: number, resetsAt?: string]>) => windows.map(([label, usedPercent, resetsAt]) => ({ label, usedPercent, resetsAt }))
    const title = (provider: Account['provider'], windows: Account['windows'], minute = 0): string =>
      menuBarTitle({ generatedAt: at(0), accounts: [account({ provider, windows })] }, [provider], minutes(minute))

    expect(title('claude', limits(['5h', 0], ['Weekly', 100]))).toBe('Claude 100%')
    expect(title('opencode', limits(['5h', 3], ['Weekly', 60], ['Monthly', 100]))).toBe('OpenCode Go 100%')
    expect(title('gemini', limits(['Flash', 0], ['Pro', 100]))).toBe('Gemini 100%')
    expect(title('cursor', limits(['Total', 51], ['Cursor', 46], ['Other', 100]))).toBe('Cursor 100%')
    // Once the fullest one resets, the next one counts.
    expect(title('codex', limits(['5h', 95, at(5)], ['Weekly', 40, at(900)]), 4)).toBe('Codex 95%')
    expect(title('codex', limits(['5h', 95, at(5)], ['Weekly', 40, at(900)]), 5)).toBe('Codex 40%')
  })

  it('shows a window whose reset has passed as unused, like the cards do', () => {
    const snapshot: Snapshot = { generatedAt: at(0), accounts: [account({ windows: [{ ...window(90), resetsAt: at(30) }] })] }
    expect(menuBarTitle(snapshot, ['codex'], minutes(29))).toBe('Codex 90%?')
    expect(menuBarTitle(snapshot, ['codex'], minutes(30))).toBe('Codex 0%?')
  })

  it('does not take a used-up window for a reset one when the clock is ahead', () => {
    // The clock is three hours ahead, and the window resets in two.
    const snapshot: Snapshot = { generatedAt: at(180), accounts: [account({ windows: [{ ...window(100), resetsAt: at(120) }] })] }
    expect(menuBarTitle(snapshot, ['codex'], minutes(180))).toBe('Codex 100%')
  })

  it('still counts a reset that happened while a slow provider was answering', async () => {
    let time = minutes(30) - 5_000
    const now = (): number => time
    const answer = { windows: [{ ...window(100), resetsAt: at(30) }] }
    const slow = async (): Promise<Account[]> => {
      time += 10_000
      return [account(answer)]
    }
    const read = await buildSnapshot([loader(slow)], undefined, now)
    const kept = await buildSnapshot([loader(async () => [account({ error: 'Usage unavailable' })])], read, now)

    expect(menuBarTitle(kept, ['codex'], now())).toBe('Codex 0%')
  })

  it('marks values that could not be refreshed for ten minutes, until live ones are back', async () => {
    let time = 0
    const now = (): number => time
    let answer: Partial<Account> = { windows: [{ ...window(40), resetsAt: at(90) }] }
    const claude = loader(async () => [account({ id: 'claude:system', provider: 'claude', ...answer })], 'claude')
    let snapshot: Snapshot | undefined
    const titleAt = async (minute: number): Promise<string> => {
      time = minutes(minute)
      snapshot = await buildSnapshot([claude], snapshot, now)
      return menuBarTitle(snapshot, ['claude'], now())
    }

    expect(await titleAt(0)).toBe('Claude 40%')
    answer = { error: 'Usage unavailable' }
    expect(await titleAt(10)).toBe('Claude 40%')
    expect(await titleAt(11)).toBe('Claude 40%?')
    expect(await titleAt(91)).toBe('Claude 0%?')
    answer = { windows: [window(7)] }
    expect(await titleAt(92)).toBe('Claude 7%')
  })

  it('marks values from before the clock was set back, whose age is unknown', () => {
    const snapshot: Snapshot = { generatedAt: at(180), accounts: [account({ windows: [window(40)] })] }
    expect(menuBarTitle(snapshot, ['codex'], minutes(180))).toBe('Codex 40%')
    expect(menuBarTitle(snapshot, ['codex'], minutes(0))).toBe('Codex 40%?')
  })
})
