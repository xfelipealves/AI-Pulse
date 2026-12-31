import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Account, UsageWindow } from '../../shared/types'
import { KEY_PROBLEMS, keyDigest, type SavedKey } from '../settings'
import { failureMessage, fetchJson, record, text, percent, usageAnswer, type FetchJson } from './http'

const USAGE_URL = 'https://opencode.ai/zen/go/v1/usage'
const WINDOWS: Array<[key: string, label: string]> = [
  ['rolling', '5h'],
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly']
]

/** Uses the key saved in AI Pulse settings; otherwise `OPENCODE_API_KEY`, which only reaches apps started from a terminal, then the key saved by OpenCode's `/connect`. */
export type OpenCodeOptions = SavedKey & {
  home: string
  env?: NodeJS.ProcessEnv
  fetch?: FetchJson
  now?: () => number
}

/** OpenCode Go subscription meters (rolling 5h, weekly, monthly). */
export async function loadOpenCode(options: OpenCodeOptions): Promise<Account[]> {
  const account: Account = { id: 'opencode', provider: 'opencode', plan: 'OpenCode Go', active: true, windows: [] }
  if (options.keyProblem) return [{ ...account, error: KEY_PROBLEMS[options.keyProblem] }]
  const key = options.apiKey ?? (options.env ?? process.env).OPENCODE_API_KEY ?? (await savedKey(options.home))
  if (!key) return [{ ...account, error: 'Add your OpenCode Go API key in Settings.' }]
  account.login = keyDigest(key)
  try {
    return [{ ...account, windows: parseUsage(await (options.fetch ?? fetchJson)(USAGE_URL, { Authorization: `Bearer ${key}` }), (options.now ?? Date.now)()) }]
  } catch (error) {
    return [{ ...account, error: failureMessage(error, 'The OpenCode Go API key was rejected.') }]
  }
}

export function parseUsage(body: unknown, now: number): UsageWindow[] {
  const usage = record(usageAnswer(body, ['usage']).usage)
  return WINDOWS.flatMap(([key, label]) => {
    const window = record(usage?.[key])
    const usedPercent = percent(window?.usagePercent)
    if (usedPercent === undefined) return []
    const resetIn = window?.resetInSec
    return [{ label, usedPercent, resetsAt: typeof resetIn === 'number' ? new Date(now + resetIn * 1000).toISOString() : undefined }]
  })
}

async function savedKey(home: string): Promise<string | undefined> {
  try {
    const auth = record(JSON.parse(await readFile(path.join(home, '.local/share/opencode/auth.json'), 'utf8')))
    return text(record(auth?.['opencode-go'])?.key) ?? text(record(auth?.opencode)?.key)
  } catch {
    return undefined
  }
}
