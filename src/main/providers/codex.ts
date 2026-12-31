import path from 'node:path'
import type { Account, UsageWindow } from '../../shared/types'
import { groupLogins, readProfiles } from './codexProfiles'
import type { SessionScanOptions, UsageSample } from './codexSessions'
import { HttpError, capitalize, failureMessage, fetchJson, percent, record, text, usageAnswer, windowLabel, type FetchJson } from './http'

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'

export type CodexOptions = {
  codexHome: string
  latestSamples: (options: SessionScanOptions) => Promise<Map<string, UsageSample>>
  fetch?: FetchJson
  now?: () => number
}

/**
 * One account per ChatGPT login found in `auth.json` and `auth-profiles/*.json`.
 * Usage comes from the live usage API; when a saved token no longer works, the latest
 * limits Codex wrote to local session files are used instead. Tokens are never refreshed.
 */
export async function loadCodex(options: CodexOptions): Promise<Account[]> {
  const logins = groupLogins(await readProfiles(options.codexHome))
  let localSamples: Promise<Map<string, UsageSample>> | undefined
  const samples = (): Promise<Map<string, UsageSample>> =>
    (localSamples ??= options.latestSamples({
      sessionsDir: path.join(options.codexHome, 'sessions'),
      wanted: logins.map((login) => login.id),
      // A session that could belong to more than one login is left out rather than guessed.
      loginOf: (creator) => {
        const owners = logins.filter((login) => login.accountId === creator.accountId && (!login.userId || !creator.userId || login.userId === creator.userId))
        return owners.length === 1 ? owners[0].id : undefined
      },
      now: options.now
    }))

  return Promise.all(
    logins.map(async (login): Promise<Account> => {
      const [profile] = login.profiles
      const planType = login.profiles.find((entry) => entry.planType)?.planType
      const base: Account = {
        id: login.id,
        provider: 'codex',
        email: login.profiles.find((entry) => entry.email)?.email,
        plan: planType ? `ChatGPT ${capitalize(planType)}` : undefined,
        active: login.system,
        windows: []
      }
      try {
        if (!profile.accessToken) throw new HttpError(401)
        return { ...base, ...parseUsage(await (options.fetch ?? fetchJson)(USAGE_URL, { Authorization: `Bearer ${profile.accessToken}`, 'ChatGPT-Account-Id': login.accountId })) }
      } catch (error) {
        const message = failureMessage(error, 'Login expired. Sign in to this account with Codex.')
        const sample = (await samples()).get(login.id)
        if (!sample) return { ...base, error: message }
        // Local limits fill in for an answer that did not come, but do not hide that the login needs attention.
        return { ...base, windows: sampleWindows(sample), updatedAt: sample.sampledAt, local: true, error: message === 'Usage unavailable' ? undefined : message }
      }
    })
  )
}

export function parseUsage(body: unknown): Pick<Account, 'windows'> & { email?: string; plan?: string } {
  const data = usageAnswer(body, ['rate_limit', 'plan_type'])
  const limits = record(data.rate_limit)
  const windows = [limits?.primary_window, limits?.secondary_window].map(toWindow).filter((window): window is UsageWindow => window !== undefined)
  const planType = text(data.plan_type)
  return {
    windows,
    ...(text(data.email) ? { email: text(data.email) } : {}),
    ...(planType ? { plan: `ChatGPT ${capitalize(planType)}` } : {})
  }
}

function toWindow(raw: unknown): UsageWindow | undefined {
  const window = record(raw)
  const usedPercent = percent(window?.used_percent)
  if (usedPercent === undefined) return undefined
  const resetAt = window?.reset_at
  return {
    label: windowLabel(typeof window?.limit_window_seconds === 'number' ? window.limit_window_seconds : undefined),
    usedPercent,
    resetsAt: typeof resetAt === 'number' ? new Date(resetAt * 1000).toISOString() : undefined
  }
}

function sampleWindows(sample: UsageSample): UsageWindow[] {
  return [sample.primary, sample.secondary]
    .filter((window) => window !== undefined)
    .map((window) => ({ label: windowLabel(window.windowMinutes ? window.windowMinutes * 60 : undefined), usedPercent: window.usedPercent, resetsAt: window.resetsAt }))
}
