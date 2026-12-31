import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: './tests/globalSetup.ts',
    // Some tests write a script and run it. macOS checks each new one first, which takes seconds on a busy Mac.
    testTimeout: 30_000
  }
})
