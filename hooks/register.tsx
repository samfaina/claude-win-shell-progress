// Structure after claude-shell-progress (MIT, Copyright (c) 2026 disaldr).

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Run } from '../types'
import { listShellOutputs, outputNameOf, readTail, taskFileOf } from './output'
import { parseProgress } from './parse'
import { layout } from './row'
import { Tracker } from './tracker'

const TICK_MS = 1000
const MAX_ROWS = 5
// A blank line and the title, left out where they would take the rows' place.
const HEADER_ROWS = 2
const MIN_ROWS_WITH_HEADER = 4
// An older board was left by a process that is gone, and its shells with it.
const STALE_BOARD_MS = 10_000

const EMPTY: Board = { now: 0, runs: [] }
const board = atom({ plugin: 'win-shell-progress', key: 'board' } as const, EMPTY, { shape: '2' })

const GUIDANCE = `# Progress of shell commands

The person sees a live row for each Bash and PowerShell command, read from its output. When a loop or a multi-step command will take more than about 10 seconds, print a plain \`[i/n] name\` line before each step: \`echo "[$i/$n] name"\` in Bash, \`"[$i/$n] name"\` in PowerShell (Write-Progress is not captured). Prefer flags that print progress as plain text, and do not hide it behind \`tail\`, \`head\`, \`grep\` or \`Select-Object\`. Leave quick commands as they are.`

// A Monitor's events are notices too, with a task id and no status.
const ENDED_NOTICE =
  /<task-notification>\s*<task-id>([\w-]+)<\/task-id>\s*(?:<(tool-use-id|output-file)>[^<]*<\/\2>\s*)*<status>(?!running|pending)\w+<\/status>/g

// The runs live in module memory, where hooks reach them without waiting;
// `$.state` holds a copy for the band and for the plugin's next load.
const tracker = new Tracker()
/** The size of each output file when it was last read. */
const seenSizes = new Map<string, number>()
let hasRowsOnBoard = false

function labelOf(command: string, description: string | undefined): string {
  return (description || command).replace(/[\s\p{C}]+/gu, ' ').trim()
}

function milliseconds(value: unknown, fallbackSeconds: number): number {
  return (typeof value === 'number' && value >= 0 ? value : fallbackSeconds) * 1000
}

async function stamp($: EngineInterface, run: Run | undefined, key: 'calledAt' | 'startedAt') {
  const now = await $.clock.now()
  if (run !== undefined) {
    run[key] = now
  }
}

async function publish($: EngineInterface, now: number) {
  const runs = tracker.all.map(run => ({ ...run }))
  if (runs.length === 0 && !hasRowsOnBoard) {
    return
  }
  hasRowsOnBoard = runs.length > 0
  await update($, board, () => ({ now, runs }))
}

/** Redraws now that a row may have closed, rather than at the next tick. */
async function refresh($: EngineInterface) {
  if (hasRowsOnBoard) {
    await publish($, await $.clock.now())
  }
}

async function readProgress($: EngineInterface, run: Run, now: number) {
  if (run.file === null) {
    return
  }
  const seen = seenSizes.get(run.file)
  const tail = await readTail($, run.file, seen)
  if (tail === null) {
    return
  }
  seenSizes.set(run.file, tail.size)
  tracker.wrote(run, now, seen !== undefined)
  const measure = parseProgress(tail.text)
  if (measure !== null) {
    tracker.observe(run, measure, now, seen !== undefined)
  }
}

async function tick($: EngineInterface) {
  if (tracker.all.length === 0 && !hasRowsOnBoard) {
    seenSizes.clear()

    return
  }
  const now = await $.clock.now()
  if (tracker.needsFiles) {
    tracker.attribute(await listShellOutputs($))
  }
  for (const run of tracker.all) {
    await readProgress($, run, now)
  }
  await publish($, now)
}

/** Picks up the background commands that an earlier load of the plugin followed. */
async function resume($: EngineInterface) {
  const last = await read($, board)
  if ((await $.clock.now()) - last.now <= STALE_BOARD_MS) {
    tracker.restore(last.runs)
  }
  hasRowsOnBoard = last.runs.length > 0
  // Files already there belong to commands this load never saw start.
  for (const file of await listShellOutputs($)) {
    tracker.ignore(file.name)
  }
}

export const register: Register = (on, options) => {
  const layoutOptions = {
    showAfterMs: milliseconds(options.showAfterSeconds, 3),
    quietMs: milliseconds(options.stallSeconds, 60),
  }

  on('session.start', ($, e, next) => {
    let isBusy = true
    const release = () => {
      isBusy = false
    }
    void resume($).catch(() => undefined).finally(release)
    $.clock.every(TICK_MS, () => {
      if (!isBusy) {
        isBusy = true
        void tick($).catch(() => undefined).finally(release)
      }
    })

    return next(e)
  })

  // The whole call, permission prompt included: its output file can be created
  // before the command is allowed to run.
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const run = tracker.called(e.tool_use_id, labelOf(e.command, e.description), e.agentId ?? null)
    void stamp($, run, 'calledAt').catch(() => undefined)
    try {
      return await next(e)
    } finally {
      tracker.closed(e.tool_use_id)
      void refresh($).catch(() => undefined)
    }
  })

  // The command itself, from the moment it is allowed to run.
  on('tool.run', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    void stamp($, tracker.find(e.tool_use_id), 'startedAt').catch(() => undefined)
    const answer = await next(e)
    const result = answer.deny === undefined && answer.isError !== true ? answer.result : undefined
    const taskId = result?.backgroundTaskId
    if (taskId === undefined) {
      tracker.closed(e.tool_use_id)
    } else {
      const file = taskFileOf(taskId, result?.backgroundOutputPath)
      tracker.movedToBackground(e.tool_use_id, taskId, file)
    }
    void refresh($).catch(() => undefined)

    return answer
  })

  // A Monitor writes the same kind of file, which must not pass for a shell's.
  on('tool.run', { tool: 'Monitor' }, async ($, e, next) => {
    const answer = await next(e)
    if (answer.deny === undefined && answer.isError !== true) {
      tracker.ignore(outputNameOf(answer.result.taskId))
    }

    return answer
  })

  // Claude stopping a task is not announced in the conversation.
  on('tool.run', { tool: 'TaskStop' }, async ($, e, next) => {
    const answer = await next(e)
    if (answer.deny === undefined && answer.isError !== true) {
      tracker.taskEnded(answer.result.task_id)
      void refresh($).catch(() => undefined)
    }

    return answer
  })

  // Every other end of a task is announced as it happens, even in mid-turn.
  on('session.append', ($, e, next) => {
    if (e.door === 'queue' || e.origin.kind === 'task-notification') {
      for (const block of e.message.content) {
        const text = block.type === 'text' ? String(block.text) : ''
        for (const [, taskId = ''] of text.matchAll(ENDED_NOTICE)) {
          tracker.taskEnded(taskId)
        }
      }
      void refresh($).catch(() => undefined)
    }

    return next(e)
  })

  // Two safety nets, so that no row outlives its command if a notice is missed.
  on('turn.complete', ($, e, next) => {
    tracker.turnEnded(e.agentId ?? null)
    void refresh($).catch(() => undefined)

    return next(e)
  })
  on('classic.Stop', ($, e, next) => {
    if (e.background_tasks !== undefined) {
      tracker.reconcile(new Set(e.background_tasks.map(task => task.id)))
      void refresh($).catch(() => undefined)
    }

    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const hasShell = e.tools.includes('Bash') || e.tools.includes('PowerShell')
    if (options.guidance === false || !hasShell || e.traits.includes('bare')) {
      return composed
    }
    const section = { id: 'win-shell-progress:guidance', text: GUIDANCE, scope: 'session' } as const

    return { sections: [...composed.sections, section] }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { now, runs } = await read($, board)
    const rows = layout(runs, now, e.props.bodyColumns, layoutOptions)
    if (e.props.hasSurvey || rows.length === 0) {
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)
    const { maxRows } = e.props
    const hasHeader = maxRows >= MIN_ROWS_WITH_HEADER
    const room = Math.max(2, Math.min(MAX_ROWS, maxRows - (hasHeader ? HEADER_ROWS : 0)))
    const shown = rows.length > room ? rows.slice(0, room - 1) : rows

    return (
      <Box flexDirection="column" marginTop={hasHeader ? 1 : 0}>
        {hasHeader && <Text bold>Shell commands</Text>}
        {shown.map(row => (
          <Box key={row.id}>
            <Text color={row.isQuiet ? 'yellow' : 'cyan'}>
              {`${row.isBackground ? '◦' : '•'} ${row.columns}`}
            </Text>
            <Text dimColor>{`  ${row.label}`}</Text>
          </Box>
        ))}
        {rows.length > shown.length && (
          <Text dimColor>{`  +${rows.length - shown.length} more`}</Text>
        )}
      </Box>
    )
  })
}
