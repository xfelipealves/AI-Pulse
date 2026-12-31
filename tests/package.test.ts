import { describe, expect, it } from 'vitest'
import { build } from '../package.json'

describe('the packaged app', () => {
  // macOS lets AI Pulse decrypt the saved API keys. These would let any other program run its own code as AI Pulse.
  it.each(['runAsNode', 'enableNodeOptionsEnvironmentVariable', 'enableNodeCliInspectArguments'] as const)('has the Electron fuse %s turned off', (fuse) => {
    expect(build.electronFuses[fuse]).toBe(false)
  })
})
