import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

export type Profile = {
  key: string
  filePath: string
  /** The ChatGPT workspace; colleagues in one workspace share it. */
  accountId?: string
  /** The person, when the login records it. */
  userId?: string
  /** Kept in memory only, to query the usage API. */
  accessToken?: string
  email?: string
  planType?: string
  lastRefresh?: string
  authenticated: boolean
}

type AuthFile = {
  last_refresh?: string
  tokens?: { account_id?: string; id_token?: string; access_token?: string }
}

type IdTokenClaims = {
  email?: string
  'https://api.openai.com/auth'?: { chatgpt_plan_type?: string; chatgpt_user_id?: string; user_id?: string }
}

/** Reads `auth.json` (key `default`) and `auth-profiles/*.json`. Unreadable files are skipped. */
export async function readProfiles(codexHome: string): Promise<Profile[]> {
  const profilesDir = path.join(codexHome, 'auth-profiles')
  const named = (await listJsonFiles(profilesDir)).map((file) => ({ key: path.basename(file, '.json'), filePath: path.join(profilesDir, file) }))
  const candidates = [{ key: 'default', filePath: path.join(codexHome, 'auth.json') }, ...named]
  const profiles = await Promise.all(candidates.map(({ key, filePath }) => readProfile(key, filePath)))
  return profiles.filter((profile): profile is Profile => profile !== undefined)
}

export async function readProfile(key: string, filePath: string): Promise<Profile | undefined> {
  let auth: AuthFile
  try {
    auth = JSON.parse(await readFile(filePath, 'utf8')) as AuthFile
  } catch {
    return undefined
  }
  if (!auth || typeof auth !== 'object') return undefined

  const accountId = stringOrUndefined(auth.tokens?.account_id)
  const idToken = stringOrUndefined(auth.tokens?.id_token)
  const claims = decodeJwtClaims(idToken)
  const chatgpt = claims?.['https://api.openai.com/auth']
  return {
    key,
    filePath,
    accountId,
    userId: stringOrUndefined(chatgpt?.chatgpt_user_id) ?? stringOrUndefined(chatgpt?.user_id),
    accessToken: stringOrUndefined(auth.tokens?.access_token),
    email: stringOrUndefined(claims?.email),
    planType: stringOrUndefined(chatgpt?.chatgpt_plan_type),
    lastRefresh: stringOrUndefined(auth.last_refresh),
    authenticated: Boolean(accountId && idToken)
  }
}

/** One person in one ChatGPT workspace, with every file that holds that login. */
export type CodexLogin = {
  id: string
  accountId: string
  userId?: string
  /** The login in `auth.json`, which Codex uses. */
  system: boolean
  /** `auth.json` first when it holds this login, then the most recently renewed profile. */
  profiles: Profile[]
}

/**
 * Groups profiles by workspace and person, as Codex tells logins apart. A profile that does not
 * record the person joins the workspace's login when there is only one; profiles without an
 * account are left out.
 */
export function groupLogins(profiles: Profile[]): CodexLogin[] {
  const logins: CodexLogin[] = []
  const withAccount = profiles.filter((profile) => profile.accountId)
  for (const profile of [...withAccount.filter((entry) => entry.userId), ...withAccount.filter((entry) => !entry.userId)]) {
    const { userId } = profile
    const accountId = profile.accountId!
    const workspace = logins.filter((login) => login.accountId === accountId)
    const login = workspace.find((candidate) => candidate.userId === userId) ?? (!userId && workspace.length === 1 ? workspace[0] : undefined)
    if (login) login.profiles.push(profile)
    else logins.push({ id: `codex:${accountId}${userId ? `:${userId}` : ''}`, accountId, userId, system: false, profiles: [profile] })
  }
  for (const login of logins) {
    login.system = login.profiles.some((profile) => profile.key === 'default')
    login.profiles.sort((left, right) => Number(right.key === 'default') - Number(left.key === 'default') || renewedAt(right) - renewedAt(left))
  }
  return logins
}

function renewedAt(profile: Profile): number {
  return Date.parse(profile.lastRefresh ?? '') || 0
}

export function decodeJwtClaims(token: string | undefined): IdTokenClaims | undefined {
  const payload = token?.split('.')[1]
  if (!payload) return undefined
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return claims && typeof claims === 'object' ? (claims as IdTokenClaims) : undefined
  } catch {
    return undefined
  }
}

async function listJsonFiles(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).filter((file) => file.endsWith('.json')).sort()
  } catch {
    return []
  }
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
