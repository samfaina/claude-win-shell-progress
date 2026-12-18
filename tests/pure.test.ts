import { describe, expect, test } from 'claude-code/testing'

import { parseProgress } from '../hooks/parse'
import { etaOf, formatDuration } from '../hooks/row'
import { advance } from '../hooks/tracker'
import type { Progress } from '../types'

function read(...readings: [percent: number, at: number][]): Progress {
  let progress: Progress | null = null
  for (const [percent, at] of readings) {
    progress = advance(progress, { percent, steps: null }, at, true)
  }

  return progress as unknown as Progress
}

describe('parseProgress', () => {
  test('reads steps in brackets, in parentheses and as "N of M"', async () => {
    expect(parseProgress('[3/8] Linking\r\n')).toEqual({ percent: 37.5, steps: { done: 3, total: 8 } })
    expect(parseProgress('compiled (2/4)')?.percent).toBe(50)
    expect(parseProgress('file 3 of 8')?.steps).toEqual({ done: 3, total: 8 })
  })

  test('takes the newest percent across carriage returns and colours', async () => {
    expect(parseProgress(' 10% |#\r 45% |##\r\u001b[32m 73.5%\u001b[0m |###')).toEqual({
      percent: 73.5,
      steps: null,
    })
  })

  test('prefers the step count to a later stray percent', async () => {
    expect(parseProgress('[3/8] copy\nfile.bin 99%')?.steps).toEqual({ done: 3, total: 8 })
  })

  test('finds no progress in dates, paths, versions, ratios or other percents', async () => {
    const out = '12/18 src/a 3/4 v1.2/3\n250%\nCoverage: 87%\n0% packet loss\nCPU 40%\n[5/3]\n[1/1]'
    expect(parseProgress(out)).toBeNull()
  })
})

describe('the time left', () => {
  test('follows the rate since the first reading and counts down between steps', async () => {
    const progress = read([10, 0], [20, 10_000], [30, 20_000])
    expect(etaOf(progress, 20_000, 0)).toBe(70_000)
    expect(etaOf(progress, 25_000, 0)).toBe(65_000)
  })

  test('is not given before two advances, at 100%, or once overdue', async () => {
    expect(etaOf(read([10, 0]), 5000, 0)).toBeNull()
    expect(etaOf(read([10, 0], [20, 10_000]), 10_000, 0)).toBeNull()
    expect(etaOf(read([0, 0], [50, 5000], [100, 10_000]), 10_000, 0)).toBeNull()
    expect(etaOf(read([80, 0], [85, 5000], [90, 10_000]), 60_000, 0)).toBeNull()
  })

  test('counts the step under way when markers come before their steps', async () => {
    const steps = (firstAt: number, count: number) => {
      let progress: Progress | null = null
      for (let i = 0; i < count; i++) {
        const measure = { percent: (i + 1) * 20, steps: { done: i + 1, total: 5 } }
        progress = advance(progress, measure, firstAt + i * 3000, true)
      }

      return progress as unknown as Progress
    }
    expect(etaOf(steps(500, 3), 6500, 0)).toBe(9000)
    expect(etaOf(steps(500, 5), 13_500, 0)).toBe(2000)
    expect(etaOf(steps(3000, 3), 9000, 0)).toBe(6000)
    expect(etaOf(steps(3000, 5), 15_000, 0)).toBeNull()
  })

  test('starts over when the percent drops, as in a second download', async () => {
    const progress = read([10, 0], [60, 10_000], [90, 20_000], [5, 21_000])
    expect(progress.advances).toBe(0)
    expect(etaOf(progress, 22_000, 0)).toBeNull()
  })

  test('a late first reading does not date the rate', async () => {
    const first = advance(null, { percent: 50, steps: null }, 60_000, false)
    expect(first.anchor).toBeNull()
    expect(advance(first, { percent: 60, steps: null }, 61_000, true).anchor).toEqual({
      done: 60,
      at: 61_000,
    })
  })
})

test('durations', async () => {
  expect(formatDuration(12_900)).toBe('0:12')
  expect(formatDuration(252_000)).toBe('4:12')
  expect(formatDuration(3_725_000)).toBe('1:02:05')
})
