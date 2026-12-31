import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AccountCard } from '../src/renderer/components/AccountCard'
import type { Account } from '../src/shared/types'

const NOW = Date.parse('2026-10-06T12:00:00.000Z')
const hoursAgo = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString()
const windows = [{ label: '5h', usedPercent: 42, resetsAt: hoursAgo(-1) }]

/** The visible text of a card. */
function card(account: Partial<Account>): string {
  const readAt = account.updatedAt ? Date.parse(account.updatedAt) : NOW
  const markup = renderToStaticMarkup(<AccountCard account={{ id: 'x', provider: 'codex', active: true, windows, ...account }} now={NOW} readAt={readAt} showActive={false} />)
  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
}

describe('AccountCard', () => {
  it('shows live values without a note', () => {
    expect(card({})).toContain('42% resets in 1h 0m')
    expect(card({})).not.toMatch(/Last updated|local|no usage limits/)
  })

  it('shows how old kept and local values are', () => {
    expect(card({ updatedAt: hoursAgo(3) })).toContain("Couldn't refresh. Last updated 3h 0m ago")
    expect(card({ updatedAt: hoursAgo(26), local: true })).toContain('From local Codex data, 1d 2h ago')
  })

  it('explains a card without values', () => {
    expect(card({ windows: [] })).toContain('Codex reported no usage limits for this account.')
    const failed = card({ windows: [], error: 'Usage unavailable' })
    expect(failed).toContain('Usage unavailable')
    expect(failed).not.toContain('no usage limits')
  })
})
