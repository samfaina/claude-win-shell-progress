// Reads progress out of shell output. Pure: no `$`, so tests cover it directly.
// Derived from claude-shell-progress (MIT, Copyright (c) 2026 disaldr).

import type { Measure, Steps } from '../types'

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g
const PERCENT = /(?<![\d.,])(\d{1,3}(?:[.,]\d+)?)\s?%/g
const BRACKETED = /\[\s*(\d+)\s*\/\s*(\d+)\s*\]|\(\s*(\d+)\s*\/\s*(\d+)\s*\)/
const COUNTED = /(?<![\w/.:-])(\d+)\s+of\s+(\d+)(?![\w/.:-])/i
// Percents that measure something other than how far the command has got.
const NOT_PROGRESS =
  /\b(coverage|covered|cpu|memory|ram|disk|usage|used|free|loss|lost|passed|failed|faster|slower|accuracy|confidence|battery)\b/i

function stepsOf(line: string): Steps | null {
  const bracketed = line.match(BRACKETED)
  const counted = bracketed ? null : line.match(COUNTED)
  const done = Number(bracketed?.[1] ?? bracketed?.[3] ?? counted?.[1] ?? Number.NaN)
  const total = Number(bracketed?.[2] ?? bracketed?.[4] ?? counted?.[2] ?? Number.NaN)

  return total >= 2 && done <= total ? { done, total } : null
}

function percentOf(line: string): number | null {
  if (NOT_PROGRESS.test(line)) {
    return null
  }
  const values = [...line.matchAll(PERCENT)]
    .map(found => Number((found[1] ?? '').replace(',', '.')))
    .filter(value => value <= 100)

  return values.at(-1) ?? null
}

/** The newest progress the text reports. A step count wins over a bare percent. */
export function parseProgress(text: string): Measure | null {
  const lines = text
    .replace(ANSI, '')
    .split(/[\r\n]+/)
    .reverse()
  let percentOnly: Measure | null = null
  for (const line of lines) {
    const steps = stepsOf(line)
    if (steps !== null) {
      return { percent: percentOf(line) ?? (steps.done / steps.total) * 100, steps }
    }
    const percent: number | null = percentOnly === null ? percentOf(line) : null
    if (percent !== null) {
      percentOnly = { percent, steps: null }
    }
  }

  return percentOnly
}
