// The commands in flight. Pure: no `$`, and every method is synchronous, so a
// hook can call it without holding up the command.

import type { Measure, Progress, Run } from '../types'
import type { OutputFile } from './output'
import { outputNameOf } from './output'

// A first reading taken this soon after the start dates the progress well enough.
const FRESH_MS = 2500

/** The progress after reading `measure` at `now`. */
export function advance(
  last: Progress | null,
  measure: Measure,
  now: number,
  isFresh: boolean,
): Progress {
  const reading = { done: measure.steps?.done ?? measure.percent, at: now }
  if (last === null) {
    return { ...measure, changedAt: now, anchor: isFresh ? reading : null, advances: 0 }
  }
  // Once a command counts steps, a stray percent in its output is something else.
  if (last.steps !== null && measure.steps === null) {
    return last
  }
  const isSamePhase = last.steps?.total === measure.steps?.total
  if (isSamePhase && measure.percent === last.percent) {
    return last
  }
  if (!isSamePhase || measure.percent < last.percent || last.anchor === null) {
    return { ...measure, changedAt: now, anchor: reading, advances: 0 }
  }

  return { ...measure, changedAt: now, anchor: last.anchor, advances: last.advances + 1 }
}

export class Tracker {
  private readonly runs = new Map<string, Run>()
  /** Names of output files that have an owner, or that are nobody's here. */
  private readonly claimed = new Set<string>()
  /** Tasks whose end was announced before their tool result arrived. */
  private readonly endedTasks = new Set<string>()
  /** A call ended with its file unknown, so the next listing may still hold it. */
  private hasLeftover = false

  get all(): Run[] {
    return [...this.runs.values()]
  }

  called(id: string, label: string, agentId: string | null): Run {
    const run: Run = {
      id,
      label,
      agentId,
      calledAt: null,
      startedAt: null,
      taskId: null,
      file: null,
      wroteAt: null,
      progress: null,
    }
    this.runs.set(id, run)

    return run
  }

  find(id: string): Run | undefined {
    return this.runs.get(id)
  }

  /** The call is over, unless its command lives on as a background task. */
  closed(id: string): void {
    const run = this.runs.get(id)
    if (run !== undefined && run.taskId === null) {
      this.remove(run)
    }
  }

  /** The command goes on as background task `taskId`, which writes to `file`. */
  movedToBackground(id: string, taskId: string, file: string | null): void {
    const name = outputNameOf(taskId)
    this.claimed.add(name)
    const run = this.runs.get(id)
    if (run === undefined) {
      return
    }
    run.taskId = taskId
    // The task's own file is certain; one worked out earlier was an inference.
    if (run.file === null || !run.file.endsWith(name)) {
      run.file = file
      run.wroteAt = null
      run.progress = null
    }
    if (this.endedTasks.delete(taskId)) {
      this.remove(run)
    }
  }

  taskEnded(taskId: string): void {
    const run = this.all.find(one => one.taskId === taskId)
    if (run === undefined) {
      this.endedTasks.add(taskId)
    } else {
      this.remove(run)
    }
  }

  /** Drops background runs that Claude Code no longer lists as running. */
  reconcile(liveTaskIds: ReadonlySet<string>): void {
    for (const run of this.all) {
      if (run.taskId !== null && !liveTaskIds.has(run.taskId)) {
        this.remove(run)
      }
    }
  }

  /** A loop's turn is over, so no foreground command of it can still run. */
  turnEnded(agentId: string | null): void {
    for (const run of this.all) {
      if (run.taskId === null && run.agentId === agentId) {
        this.remove(run)
      }
    }
  }

  /** Takes back the background runs that an earlier load of the plugin followed. */
  restore(runs: readonly Run[]): void {
    for (const run of runs) {
      if (run.taskId !== null && !this.runs.has(run.id)) {
        this.runs.set(run.id, { ...run })
        this.claimed.add(outputNameOf(run.taskId))
      }
    }
  }

  /** An output file that no command followed here writes to. */
  ignore(name: string): void {
    this.claimed.add(name)
  }

  get needsFiles(): boolean {
    return this.all.some(run => run.startedAt !== null && run.taskId === null && run.file === null)
  }

  /**
   * Gives a foreground command its output file, only when there is no doubt: it
   * is the one command without a file, and there is one file without a command.
   * Anything else (parallel commands, a call waiting for permission, one that
   * has just ended) leaves the row with its elapsed time alone.
   */
  attribute(files: readonly OutputFile[]): void {
    const isClean = !this.hasLeftover
    this.hasLeftover = false
    const open = this.all.filter(run => run.taskId === null && run.file === null)
    const run = open[0]
    if (!isClean || open.length !== 1 || run === undefined || run.startedAt === null) {
      return
    }
    const since = run.calledAt ?? run.startedAt
    // An empty file counts whatever its age: it can be a silent command's.
    const free = files.filter(
      file => !this.claimed.has(file.name) && (file.size === 0 || file.mtimeMs >= since),
    )
    const file = free[0]
    if (file !== undefined && free.length === 1) {
      run.file = file.path
      this.claimed.add(file.name)
    }
  }

  /** The output has a new size, or is read for the first time by this load. */
  wrote(run: Run, now: number, wasReadBefore: boolean): void {
    // A first look after a reload says nothing new about a run already followed.
    if (wasReadBefore || run.wroteAt === null) {
      run.wroteAt = now
    }
  }

  observe(run: Run, measure: Measure, now: number, wasReadBefore: boolean): void {
    const isFresh = wasReadBefore || now - (run.startedAt ?? 0) <= FRESH_MS
    run.progress = advance(run.progress, measure, now, isFresh)
  }

  private remove(run: Run): void {
    this.runs.delete(run.id)
    if (run.taskId === null && run.file === null) {
      this.hasLeftover = true
    }
  }
}
