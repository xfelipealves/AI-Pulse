import type { Account, ProviderId, Snapshot } from '../shared/types'
import { PROVIDERS, PROVIDER_NAMES, currentPercent, readTime } from '../shared/types'

export type Loader = { provider: ProviderId; load: () => Promise<Account[]> }

/**
 * Loads every provider. An account whose live request failed keeps the newest values known,
 * marked with their age, and so do the accounts of a provider that throws.
 */
export async function buildSnapshot(loaders: Loader[], previous: Snapshot | undefined, now: () => number = Date.now): Promise<Snapshot> {
  // Taken before asking, so a window that resets while a slow provider answers still counts as reset later.
  const generatedAt = new Date(now()).toISOString()
  const last = previous?.accounts.map((account) => ({ ...account, updatedAt: account.updatedAt ?? previous.generatedAt })) ?? []
  const results = await Promise.all(loaders.map(({ provider, load }) => load().catch(() => last.filter((account) => account.provider === provider))))
  const previousById = new Map(last.map((account) => [account.id, account]))
  const accounts = results.flat().map((account) => newestValues(account, previousById.get(account.id)))
  accounts.sort((left, right) => PROVIDERS.indexOf(left.provider) - PROVIDERS.indexOf(right.provider) || Number(right.active) - Number(left.active))
  return { generatedAt, accounts }
}

function newestValues(account: Account, last: (Account & { updatedAt: string }) | undefined): Account {
  if (!last || last.windows.length === 0 || !sameLogin(account, last)) return account
  const failed = account.error === 'Usage unavailable'
  const older = account.updatedAt !== undefined && Date.parse(account.updatedAt) < Date.parse(last.updatedAt)
  if (!failed && !older) return account
  return {
    ...account,
    email: account.email ?? last.email,
    login: account.login ?? last.login,
    plan: account.plan ?? last.plan,
    windows: last.windows,
    updatedAt: last.updatedAt,
    local: last.local,
    error: failed ? undefined : account.error
  }
}

/** Some IDs name a place (`claude:system`, `opencode`), so another person, team or API key may be there since. */
function sameLogin(left: Account, right: Account): boolean {
  const differ = (one: string | undefined, other: string | undefined): boolean => Boolean(one && other && one.toLowerCase() !== other.toLowerCase())
  return !differ(left.email, right.email) && !differ(left.login, right.login)
}

/**
 * The one number the menu bar has room for: the account's fullest limit, since that is the one that
 * stops the work. Some limits cover only a group of models, so others may still be free at 100%.
 */
function menuBarPercent(account: Account, now: number, readAt: number): number {
  return Math.max(...account.windows.map((window) => currentPercent(window, now, readAt)))
}

/** Twice the longest refresh interval, so only failed refreshes and a Mac that slept leave older values. */
const OLD_MS = 10 * 60_000

/** Menu bar text for the active account of each chosen provider, e.g. `Codex 80% · Claude 6%?`. The `?` marks old values. */
export function menuBarTitle(snapshot: Snapshot | undefined, providers: ProviderId[] = PROVIDERS, now: number = Date.now()): string {
  if (!snapshot) return ''
  return providers
    .flatMap((provider) => {
      const account = snapshot.accounts.find((candidate) => candidate.provider === provider && candidate.active && candidate.windows.length > 0)
      if (!account) return []
      const readAt = readTime(account, snapshot)
      // A time in the future means that the clock was set back since, so the age is unknown.
      const old = Math.abs(now - readAt) > OLD_MS
      return [`${PROVIDER_NAMES[provider]} ${menuBarPercent(account, now, readAt)}%${old ? '?' : ''}`]
    })
    .join(' · ')
}
