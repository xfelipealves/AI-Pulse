import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createActivityWatcher } from '../src/main/activity'
import { tempDir } from './helpers'

let watcher: ReturnType<typeof createActivityWatcher> | undefined
afterEach(() => watcher?.close())

describe('createActivityWatcher', () => {
  it('reports changes in folders that appear after the first attach', async () => {
    const root = await tempDir()
    const sessions = path.join(root, 'sessions')
    const onActivity = vi.fn()
    watcher = createActivityWatcher([sessions], onActivity)
    watcher.attach()

    await mkdir(path.join(sessions, '2026/10'), { recursive: true })
    watcher.attach()
    watcher.attach()

    await vi.waitFor(async () => {
      await writeFile(path.join(sessions, '2026/10/rollout.jsonl'), `${Math.random()}`)
      expect(onActivity).toHaveBeenCalled()
    }, 5000)
  })

  it('stays quiet once closed', async () => {
    const root = await tempDir()
    const onActivity = vi.fn()
    watcher = createActivityWatcher([root], onActivity)
    watcher.attach()
    watcher.close()

    await writeFile(path.join(root, 'file'), '')
    await new Promise((resolve) => setTimeout(resolve, 200))

    expect(onActivity).not.toHaveBeenCalled()
  })
})
