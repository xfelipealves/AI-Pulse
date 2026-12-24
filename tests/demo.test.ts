import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { foldersFor, type Folders } from '../src/main/demo'
import { createSettingsStore } from '../src/main/settings'

const plain = { encrypt: async (value: string) => value, decrypt: async (value: string) => value }
let root: string
let real: Folders

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ai-pulse-test-'))
  real = { home: path.join(root, 'home'), dataDir: path.join(root, 'data') }
  await mkdir(real.dataDir)
  await writeFile(path.join(real.dataDir, 'secrets.json'), JSON.stringify({ opencodeApiKey: 'invented' }))
})
afterEach(() => rm(root, { recursive: true, force: true }))

const savedKeys = async (): Promise<unknown> => JSON.parse(await readFile(path.join(real.dataDir, 'secrets.json'), 'utf8'))

describe('demo mode', () => {
  it('neither shows nor changes the saved API keys', async () => {
    const store = createSettingsStore(foldersFor(true, real, path.join(root, 'tmp')).dataDir, plain)
    expect(await store.secretPresence()).toEqual({ opencodeApiKey: false, minimaxApiKey: false })
    await store.setSecret('opencodeApiKey', null)
    await store.setSecret('minimaxApiKey', 'typed in the demo')
    expect(await savedKeys()).toEqual({ opencodeApiKey: 'invented' })
  })

  it('stores sign-ins outside the real home folder', () => {
    expect(foldersFor(true, real, path.join(root, 'tmp')).home.startsWith(real.home)).toBe(false)
  })

  it('leaves the real folders in place otherwise', () => {
    expect(foldersFor(false, real, path.join(root, 'tmp'))).toEqual(real)
  })
})
