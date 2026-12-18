// What the band's rows say, from the runs alone. Pure: no `$`.
// Derived from claude-shell-progress (MIT, Copyright (c) 2026 disaldr).

import type { Progress, Run } from '../types'

const BAR_WIDTH = 12
const MIN_LABEL = 10
// A row is there only while its command runs, so it never reads as finished.
const MAX_PERCENT = 99
const MIN_SPENT_MS = 2000
// One step says little about the next ones: the rate needs at least two.
const MIN_ADVANCES = 2
/** The columns, in order, that align to the right: percent and elapsed time. */
const RIGHT_ALIGNED = new Set([1, 2])

export type Row = {
  id: string
  isBackground: boolean
  isQuiet: boolean
  /** The columns before the description, padded so that descriptions line up. */
  columns: string
  label: string
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor(seconds / 60) % 60
  const s = String(seconds % 60).padStart(2, '0')

  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export function bar(percent: number): string {
  const filled = Math.floor((Math.min(100, Math.max(0, percent)) / 100) * BAR_WIDTH)

  return '█'.repeat(filled) + '░'.repeat(BAR_WIDTH - filled)
}

export function truncate(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, width - 1)}…` : text
}

/** The time left at the rate seen so far, or null while that would be a guess. */
export function etaOf(progress: Progress, now: number, startedAt: number): number | null {
  const { anchor, percent, steps, changedAt, advances } = progress
  const done = steps?.done ?? percent
  if (anchor === null || advances < MIN_ADVANCES || done <= anchor.done) {
    return null
  }
  const spent = changedAt - anchor.at
  if (spent < MIN_SPENT_MS) {
    return null
  }
  const pace = spent / (done - anchor.done)
  // `[i/n]` can be printed as step i begins or as it ends. The first one came too
  // early for i whole steps to be over: then step i itself is still to be done.
  const isStepAhead = steps !== null && anchor.at - startedAt < (anchor.done - 0.5) * pace
  const pending = (steps?.total ?? 100) - done + (isStepAhead ? 1 : 0)
  const left = pending * pace - (now - changedAt)

  // Past its own estimate, the rate no longer holds.
  return left > 0 ? left : null
}

/**
 * How long a command that reports progress has written nothing, once that reaches
 * `quietMs`; else null. It may be hung or busy with a long step: nothing tells which.
 */
export function quietFor(run: Run, now: number, quietMs: number): number | null {
  if (run.progress === null || run.wroteAt === null || quietMs <= 0) {
    return null
  }
  const quiet = now - run.wroteAt

  return quiet >= quietMs ? quiet : null
}

function hintOf(run: Run, progress: Progress, now: number, quietMs: number): string {
  const quiet = quietFor(run, now, quietMs)
  if (quiet !== null) {
    return `no output ${formatDuration(quiet)}`
  }
  const eta = etaOf(progress, now, run.startedAt ?? now)

  return eta === null ? '' : `~${formatDuration(eta)}`
}

/** Bar, percent, elapsed time, time left and steps; the elapsed time alone without progress. */
function cellsOf(run: Run, now: number, quietMs: number): string[] {
  const elapsed = formatDuration(now - (run.startedAt ?? now))
  if (run.progress === null) {
    return [elapsed]
  }
  const { steps } = run.progress
  const percent = Math.min(MAX_PERCENT, run.progress.percent)

  return [
    bar(percent),
    `${Math.floor(percent)}%`,
    elapsed,
    hintOf(run, run.progress, now, quietMs),
    steps === null ? '' : `${steps.done}/${steps.total}`,
  ]
}

function alignColumns(rows: readonly string[][]): string[] {
  const measured = rows.filter(row => row.length > 1)
  const widths = (measured[0] ?? []).map((_, column) =>
    Math.max(...measured.map(row => row[column]?.length ?? 0)),
  )
  const lines = rows.map(row =>
    row.length === 1
      ? (row[0] ?? '')
      : row
          .map((cell, column) => {
            const width = widths[column] ?? 0

            return RIGHT_ALIGNED.has(column) ? cell.padStart(width) : cell.padEnd(width)
          })
          .filter(cell => cell.length > 0)
          .join('  '),
  )
  const total = Math.max(0, ...lines.map(line => line.length))

  return lines.map(line => line.padEnd(total))
}

/** The rows of the commands that have run for `showAfterMs`, laid out in `width` cells. */
export function layout(
  runs: readonly Run[],
  now: number,
  width: number,
  options: { quietMs: number; showAfterMs: number },
): Row[] {
  const { quietMs, showAfterMs } = options
  const shown = runs.filter(run => run.startedAt !== null && now - run.startedAt >= showAfterMs)
  const lines = alignColumns(shown.map(run => cellsOf(run, now, quietMs)))

  return shown.map((run, index) => {
    const columns = lines[index] ?? ''
    // Two cells go to the mark, and two between the columns and the description.
    const labelWidth = Math.max(MIN_LABEL, width - columns.length - 4)

    return {
      id: run.id,
      isBackground: run.taskId !== null,
      isQuiet: quietFor(run, now, quietMs) !== null,
      columns,
      label: truncate(run.label, labelWidth),
    }
  })
}
