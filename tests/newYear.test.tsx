import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadClaude } from '../src/main/providers/claude'
import { loadCodex } from '../src/main/providers/codex'
import { loadCursor } from '../src/main/providers/cursor'
import type { FetchJson } from '../src/main/providers/http'
import { loadOpenCode } from '../src/main/providers/opencode'
import { buildSnapshot, menuBarTitle, type Loader } from '../src/main/snapshot'
import { AccountCard } from '../src/renderer/components/AccountCard'
import { readTime, type Snapshot } from '../src/shared/types'
import { idToken, tempDir, writeAuth } from './helpers'

const HOUR = 60
const DAY = 24 * HOUR

/** What the cards say, by provider. */
function cards(snapshot: Snapshot): Record<string, string> {
  const text = (account: Snapshot['accounts'][number]): string =>
    renderToStaticMarkup(<AccountCard account={account} now={Date.now()} readAt={readTime(account, snapshot)} showActive={false} />)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
  return Object.fromEntries(snapshot.accounts.map((account) => [account.provider, text(account)]))
}

// The app has to follow the limits, which reset at the same moment everywhere, and not the date on this Mac.
describe.each([
  ['America/Sao_Paulo', '2027-01-01T03:00:00.000Z'],
  ['UTC', '2027-01-01T00:00:00.000Z'],
  ['Pacific/Auckland', '2026-12-31T11:00:00.000Z']
])('New Year in %s', (zone, midnight) => {
  const at = (minute: number): Date => new Date(Date.parse(midnight) + minute * 60_000)
  const secondsUntil = (minute: number): number => (at(minute).getTime() - Date.now()) / 1000

  beforeEach(() => void vi.stubEnv('TZ', zone))
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('empties the limits that end with the year, and only those', async () => {
    expect(new Date(2027, 0, 1).toISOString()).toBe(midnight)

    const home = await tempDir()
    await writeAuth(`${home}/auth.json`, 'acct-a')
    let online = true
    const fetch: FetchJson = async (url) => {
      if (!online) throw new TypeError('fetch failed')
      const month = Date.now() < at(0).getTime() ? { used: 97, end: 0 } : { used: 2, end: 31 * DAY }
      if (url.includes('chatgpt.com')) return { rate_limit: { secondary_window: { used_percent: 35, limit_window_seconds: 604_800, reset_at: at(6 * DAY).getTime() / 1000 } } }
      if (url.includes('anthropic.com')) return { five_hour: { utilization: 20, resets_at: at(2 * HOUR).toISOString() }, seven_day: { utilization: 88, resets_at: at(4 * DAY).toISOString() } }
      if (url.includes('cursor.com')) return { billingCycleEnd: at(month.end).toISOString(), individualUsage: { plan: { totalPercentUsed: month.used } } }
      return {
        usage: {
          rolling: { usagePercent: 40, resetInSec: secondsUntil(HOUR) },
          weekly: { usagePercent: 60, resetInSec: secondsUntil(3 * DAY) },
          monthly: { usagePercent: month.used, resetInSec: secondsUntil(month.end) }
        }
      }
    }
    const loaders: Loader[] = [
      { provider: 'codex', load: () => loadCodex({ codexHome: home, latestSamples: async () => new Map(), fetch }) },
      {
        provider: 'claude',
        load: () => loadClaude({ home, managedRoot: '/nowhere', readKeychain: async () => JSON.stringify({ claudeAiOauth: { accessToken: 'invented' } }), userAgent: async () => 'ua', fetch })
      },
      { provider: 'cursor', load: () => loadCursor({ home, readKeychain: async () => idToken({ sub: 'auth0|ada' }), readAppState: async () => undefined, fetch }) },
      { provider: 'opencode', load: () => loadOpenCode({ home, apiKey: 'invented', fetch }) }
    ]
    let snapshot: Snapshot | undefined
    const titleAt = async (minute: number): Promise<string> => {
      vi.setSystemTime(at(minute))
      snapshot = await buildSnapshot(loaders, snapshot)
      return menuBarTitle(snapshot)
    }

    expect(await titleAt(-5)).toBe('Codex 35% · Claude 88% · Cursor 97% · OpenCode Go 97%')
    expect(cards(snapshot!).cursor).toContain('Total 97% resets in 5m')
    expect(cards(snapshot!).claude).toContain('Weekly 88% resets in 4d 0h')

    // The last answer of the year has to do until the network is back.
    online = false
    expect(await titleAt(-1)).toBe('Codex 35% · Claude 88% · Cursor 97% · OpenCode Go 97%')
    expect(await titleAt(0)).toBe('Codex 35% · Claude 88% · Cursor 0% · OpenCode Go 60%')
    expect(cards(snapshot!).cursor).toContain('Total 0% reset ')
    expect(cards(snapshot!).opencode).toMatch(/5h 40% resets in 1h 0m Weekly 60% resets in 3d 0h Monthly 0% reset .*Last updated 5m ago/)
    expect(cards(snapshot!).codex).toContain('Weekly 35% resets in 6d 0h')
    expect(await titleAt(6)).toBe('Codex 35%? · Claude 88%? · Cursor 0%? · OpenCode Go 60%?')

    online = true
    expect(await titleAt(7)).toBe('Codex 35% · Claude 88% · Cursor 2% · OpenCode Go 60%')
    expect(cards(snapshot!).cursor).toContain('Total 2% resets in 30d 23h')
  })
})
