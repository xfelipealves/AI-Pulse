import { watch, type FSWatcher } from 'node:fs'

/**
 * Calls `onActivity` when anything under `directories` changes. A directory that does not exist
 * yet, because its tool has never run, is picked up by a later `attach()`.
 */
export function createActivityWatcher(directories: string[], onActivity: () => void): { attach: () => void; close: () => void } {
  const watchers = new Map<string, FSWatcher>()

  const detach = (directory: string): void => {
    watchers.get(directory)?.close()
    watchers.delete(directory)
  }

  return {
    attach: () => {
      for (const directory of directories) {
        if (watchers.has(directory)) continue
        try {
          watchers.set(
            directory,
            watch(directory, { recursive: true }, onActivity).on('error', () => detach(directory))
          )
        } catch {
          // Not there yet; the regular interval still applies.
        }
      }
    },
    close: () => directories.forEach(detach)
  }
}
