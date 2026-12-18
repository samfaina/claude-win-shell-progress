export type Steps = { done: number; total: number }

/** What one look at a command's output says about its progress. */
export type Measure = { percent: number; steps: Steps | null }

export type Progress = Measure & {
  /** When the percent last changed: the estimate counts from it. */
  changedAt: number
  /** A reading whose time is known, in steps or else in percent: the rate's start. */
  anchor: { done: number; at: number } | null
  /** How many times the percent has grown since the anchor. */
  advances: number
}

/** One shell command Claude started, from its tool call until it ends. */
export type Run = {
  id: string
  label: string
  /** The subagent that made the call; null for the main conversation. */
  agentId: string | null
  /** When the call was made; what its output file says is never older than this. */
  calledAt: number | null
  /** When the command started to run, permission prompt excluded. */
  startedAt: number | null
  /** The background task id, once the command runs in the background. */
  taskId: string | null
  /** The output file, once known for certain. */
  file: string | null
  /** When its output was last seen to grow; null until it is first read. */
  wroteAt: number | null
  progress: Progress | null
}

/** What the band draws from: the live runs as of `now`. */
export type Board = { now: number; runs: Run[] }

declare module 'claude-code' {
  interface PluginState {
    'win-shell-progress': { board: Shaped<Board> }
  }
}
