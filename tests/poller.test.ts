import { describe, expect, it, vi } from 'vitest'
import { createPoller } from '../src/main/poller'

function fakeTimers() {
  let time = 0
  const timers: Array<{ at: number; callback: () => void; cancelled: boolean }> = []
  return {
    now: () => time,
    setTimer: (callback: () => void, ms: number) => {
      const timer = { at: time + ms, callback, cancelled: false }
      timers.push(timer)
      return () => (timer.cancelled = true)
    },
    async advance(ms: number) {
      time += ms
      for (const timer of timers.filter((entry) => !entry.cancelled && entry.at <= time)) {
        timer.cancelled = true
        timer.callback()
      }
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }
}

describe('createPoller', () => {
  it('loads on start and then on every interval', async () => {
    const clock = fakeTimers()
    const load = vi.fn(async () => undefined)
    const poller = createPoller({ load, intervalMs: 60_000, minGapMs: 20_000, ...clock })

    poller.start()
    await clock.advance(0)
    await clock.advance(60_000)

    expect(load).toHaveBeenCalledTimes(2)
  })

  it('collapses a burst of nudges into one load, spaced by the minimum gap', async () => {
    const clock = fakeTimers()
    const load = vi.fn(async () => undefined)
    const poller = createPoller({ load, intervalMs: 60_000, minGapMs: 20_000, ...clock })
    poller.start()
    await clock.advance(0)

    poller.nudge()
    poller.nudge()
    poller.nudge()
    await clock.advance(19_000)
    expect(load).toHaveBeenCalledTimes(1)

    await clock.advance(1_000)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('loads once, not twice, when the interval and the gap after activity end together', async () => {
    const clock = fakeTimers()
    const load = vi.fn(() => new Promise<void>((resolve) => void clock.setTimer(resolve, 5_000)))
    const poller = createPoller({ load, intervalMs: 60_000, minGapMs: 60_000, ...clock })
    poller.start()
    for (let elapsed = 0; elapsed < 20 * 60_000; elapsed += 5_000) {
      poller.nudge()
      await clock.advance(5_000)
    }

    // At the start and after each of the 20 minutes.
    expect(load).toHaveBeenCalledTimes(21)
  })

  it('still loads soon after activity when the clock is set back', async () => {
    const clock = fakeTimers()
    let setBack = 0
    const load = vi.fn(async () => undefined)
    const poller = createPoller({ load, intervalMs: 300_000, minGapMs: 20_000, setTimer: clock.setTimer, now: () => clock.now() - setBack })
    poller.start()
    await clock.advance(0)

    setBack = 24 * 60 * 60_000
    poller.nudge()
    await clock.advance(20_000)

    expect(load).toHaveBeenCalledTimes(2)
  })

  it('loads when the Mac wakes, and again a minute later in case the network was not back', async () => {
    const clock = fakeTimers()
    const load = vi.fn(async () => undefined)
    const poller = createPoller({ load, intervalMs: 300_000, minGapMs: 60_000, ...clock })
    poller.start()
    await clock.advance(0)

    await poller.wake()
    expect(load).toHaveBeenCalledTimes(2)
    await clock.advance(60_000)
    expect(load).toHaveBeenCalledTimes(3)
    await clock.advance(299_000)
    expect(load).toHaveBeenCalledTimes(3)

    poller.stop()
    await poller.wake()
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('never overlaps loads, and stops scheduling after stop()', async () => {
    const clock = fakeTimers()
    let release!: () => void
    const load = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
    const poller = createPoller({ load, intervalMs: 60_000, minGapMs: 0, ...clock })

    poller.start()
    void poller.refresh()
    expect(load).toHaveBeenCalledTimes(1)
    release()
    await clock.advance(0)
    expect(load).toHaveBeenCalledTimes(2)
    release()
    await clock.advance(0)

    poller.stop()
    await clock.advance(120_000)
    expect(load).toHaveBeenCalledTimes(2)
  })
})
