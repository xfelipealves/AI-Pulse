import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/**
 * Apps opened from Finder get a minimal PATH, so add the places CLIs are usually installed,
 * including Node version managers. Spawned CLIs also need it, since some are Node scripts.
 */
export function augmentedPath(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const inHome = ['.local/bin', '.npm-global/bin', '.bun/bin', '.volta/bin', 'Library/pnpm', '.local/share/mise/shims', '.asdf/shims'].map((directory) => path.join(home, directory))
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', ...inHome, ...nvmDirectories(home), '/usr/bin', '/bin']
  return [...new Set([...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...extra])].join(path.delimiter)
}

/** nvm keeps global packages per Node version; the newest comes first. */
function nvmDirectories(home: string): string[] {
  const versions = path.join(home, '.nvm/versions/node')
  try {
    return readdirSync(versions)
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
      .map((version) => path.join(versions, version, 'bin'))
  } catch {
    return []
  }
}

export function findBinary(name: string, searchPath = augmentedPath(), exists: (file: string) => boolean = existsSync): string | undefined {
  return searchPath
    .split(path.delimiter)
    .map((directory) => path.join(directory, name))
    .find(exists)
}

/** First https URL in CLI output, ignoring terminal escape sequences around it. */
export function firstUrl(output: string): string | undefined {
  // eslint-disable-next-line no-control-regex -- BEL and ESC end the OSC 8 hyperlinks Claude Code prints.
  return /https:\/\/[^\s\x07\x1b]+/.exec(output)?.[0]
}

export type LoginProcess = {
  /** Sends a code the CLI asked to paste after signing in in the browser. */
  submitCode: (code: string) => void
  cancel: () => void
}

type RunLoginOptions = {
  binary: string
  args: string[]
  env: NodeJS.ProcessEnv
  /** Output that means the CLI now waits for a pasted code, or for another one. */
  codePrompt?: RegExp
  onUrl: (url: string) => void
  onNeedsCode: () => void
  onExit: (ok: boolean, output: string) => void
  timeoutMs?: number
}

/** Runs a CLI login command, reporting the sign-in URL and whether it needs a pasted code. */
export function runLogin(options: RunLoginOptions): LoginProcess {
  const child = spawn(options.binary, options.args, { env: { ...options.env, PATH: augmentedPath(options.env) }, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  let sentUrl: string | undefined
  let sincePrompt = ''
  let finished = false
  const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 10 * 60_000)

  const onData = (chunk: Buffer): void => {
    output = `${output}${chunk.toString('utf8')}`.slice(-20_000)
    // The URL may arrive in pieces, so a longer version of it replaces the first one.
    const url = firstUrl(output)
    if (url && url !== sentUrl && (!sentUrl || url.startsWith(sentUrl))) {
      sentUrl = url
      options.onUrl(url)
    }
    sincePrompt = `${sincePrompt}${chunk.toString('utf8')}`.slice(-20_000)
    if (options.codePrompt?.test(sincePrompt)) {
      sincePrompt = ''
      options.onNeedsCode()
    }
  }
  child.stdout.on('data', onData)
  child.stderr.on('data', onData)
  const finish = (ok: boolean): void => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    options.onExit(ok, output)
  }
  child.on('error', () => finish(false))
  // Writing a code to a CLI that already closed its input fails here; its exit reports the result.
  child.stdin.on('error', () => undefined)
  child.on('close', (code) => finish(code === 0))

  return {
    submitCode: (code) => {
      child.stdin.write(`${code.trim()}\n`)
    },
    cancel: () => {
      child.kill()
    }
  }
}
