import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import setup from './globalSetup'
import { tempDir } from './helpers'

const VITEST = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs')
const PROJECT = fileURLToPath(new URL('..', import.meta.url))
const HELPERS = fileURLToPath(new URL('./helpers.ts', import.meta.url))

/** Stands in for the temporary folder of the Mac. */
let shared: string
let started: ChildProcess[]
/** Without the folder of Vitest itself, which has a random name and stays when Vitest is interrupted. */
const left = async (): Promise<string[]> => (await readdir(shared)).filter((name) => name.startsWith('ai-pulse'))

beforeEach(async () => {
  shared = await tempDir()
  started = []
})
afterEach(() => {
  for (const child of started) child.kill('SIGKILL')
  vi.unstubAllEnvs()
})

function start(command: string, args: string[]): ChildProcess {
  const child = spawn(command, args, { cwd: PROJECT, env: { ...process.env, TMPDIR: shared }, stdio: 'ignore' })
  started.push(child)
  return child
}

/** Runs this project's Vitest configuration on one test, which asks for a folder and then does `rest`. */
async function runTest(rest: string): Promise<ChildProcess> {
  const folder = await tempDir()
  const test = `import { tempDir } from ${JSON.stringify(HELPERS)}
it('asks for a folder', async () => {
  await tempDir()
  ${rest}
}, 60_000)`
  await writeFile(path.join(folder, 'one.test.ts'), test)
  return start(process.execPath, [VITEST, 'run', '--globals', '--reporter', 'dot', '--dir', folder])
}

describe('the temporary folders of the tests', () => {
  it('are gone after a test that fails', async () => {
    const run = await runTest(`throw new Error('on purpose')`)
    expect(await once(run, 'close')).toEqual([1, null])
    expect(await left()).toEqual([])
  }, 60_000)

  it('are gone after the run is interrupted', async () => {
    const run = await runTest('await new Promise(() => undefined)')
    await vi.waitFor(async () => expect(await readdir(path.join(shared, (await left())[0]))).toHaveLength(1), 30_000)
    run.kill('SIGINT')
    await once(run, 'close')
    expect(await left()).toEqual([])
  }, 60_000)

  it('stay while another run uses them, and are deleted by the next one if that run was killed', async () => {
    const other = start('/bin/sleep', ['60'])
    const folder = `ai-pulse-test-${other.pid}-abc123`
    await mkdir(path.join(shared, folder, 'ai-pulse-test-x'), { recursive: true })
    await mkdir(path.join(shared, 'ai-pulse-demo'))
    vi.stubEnv('TMPDIR', shared)

    const finish = setup()
    expect(path.dirname(tmpdir())).toBe(shared)
    expect(await left()).toHaveLength(3)
    finish()
    expect(await left()).toEqual(['ai-pulse-demo', folder])

    other.kill('SIGKILL')
    await once(other, 'close')
    setup()()
    expect(await left()).toEqual(['ai-pulse-demo'])
  })
})
