// What sits beneath the plugin in the tests: a clock, %TEMP% in memory and the
// two shell tools, behaving as Claude Code 2.1.352 was seen to on Windows.

import type { On } from 'claude-code'
import type { Engine, MockClock } from 'claude-code/testing'
import { mock } from 'claude-code/testing'

export const TEMP = 'C:\\Users\\me\\AppData\\Local\\Temp'
export const TASKS = `${TEMP}\\claude\\94e094c9b75c04a2\\sid-1\\tasks`
const PROJECTS = ['0086b56b2ecf1b64', '94e094c9b75c04a2', 'fffd0a1b2c3d4e5f']

export type ShellTool = 'Bash' | 'PowerShell'

type Answer = Record<string, unknown>
type Call = { tool: ShellTool; isAllowed?: boolean; isBackground?: boolean; agentId?: string }

type BandProps = { maxRows?: number; bodyColumns?: number }

export type World = {
  clock: MockClock
  /** Every `$.fs` call, as `<event> <path>`. */
  fsCalls: string[]
  /** The ranges asked of `$.fs.read`. */
  reads: { offset?: number; length?: number }[]
  /** The commands the tools were handed, as they got them. */
  commands: string[]
  /** Starts a command whose task id is `b<id>`; resolves to what the model gets. */
  start: (id: string, call: Call) => Promise<Answer>
  /** Settles the permission prompt of a call started with `isAllowed: false`. */
  decide: (id: string, decision: 'allow' | 'deny') => void
  /** Writes to a file of the tasks folder: `b<id>` for a command. */
  print: (name: string, text: string) => void
  /** Ends a foreground command, its file removed, as it completes or fails. */
  end: (id: string, answer?: Answer) => void
  /** Moves a foreground command to the background, as Ctrl+B or its timeout does. */
  background: (id: string) => void
  /** The conversation gets a task notice through `door`. */
  notice: (body: string, door?: 'queue' | 'tool-result') => Promise<void>
  /** The band's rows as text, one per line; empty when there is none. */
  band: (props?: BandProps) => Promise<string[]>
  /** Every text of the band, its title included. */
  texts: (props?: BandProps) => Promise<string[]>
  /** The color of each row. */
  colors: () => Promise<string[]>
}

export function ended(taskId: string, status: string): string {
  return (
    `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n` +
    `<output-file>${TASKS}\\${taskId}.output</output-file>\n<status>${status}</status>\n` +
    `<summary>Background command "x" ${status}</summary>\n</task-notification>`
  )
}

export async function world(
  $: Engine,
  on: On,
  options: { hasFolder?: boolean; fsHangs?: boolean; files?: string[] } = {},
): Promise<World> {
  const { hasFolder = true, fsHangs = false } = options
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { TEMP, TMP: TEMP })
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const settlers = new Map<string, (answer: Answer) => void>()
  const askers = new Map<string, (decision: 'allow' | 'deny') => void>()
  const calls = new Map<string, Call>()
  const fsCalls: string[] = []
  const reads: World['reads'] = []
  const commands: string[] = []
  const forever = new Promise<never>(() => {})

  const write = (name: string, text: string) => {
    const before = files.get(`${name}.output`)?.text ?? ''
    files.set(`${name}.output`, { text: before + text, mtimeMs: clock.now() })
  }
  for (const name of options.files ?? []) {
    write(name, '')
  }
  const inBackground = (id: string) => ({
    result: {
      stdout: '',
      stderr: '',
      interrupted: false,
      backgroundTaskId: `b${id}`,
      backgroundOutputPath: `${TASKS}\\b${id}.output`,
    },
  })
  const entry = (name: string, kind: 'file' | 'dir', size = 0, mtimeMs = 0) => ({
    name,
    kind,
    size,
    mtimeMs,
    isLink: false,
  })

  on('session.id', () => ({ value: 'sid-1' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}))
  on('fs.exists', (_, e) => {
    fsCalls.push(`exists ${e.path}`)

    return fsHangs ? forever : { value: hasFolder && e.path === TASKS }
  })
  on('fs.list', (_, e) => {
    fsCalls.push(`list ${e.path}`)
    if (fsHangs) {
      return forever
    }
    if (e.path === `${TEMP}\\claude`) {
      return { value: PROJECTS.map(name => entry(name, 'dir')) }
    }
    if (hasFolder && e.path === TASKS) {
      const value = [...files].map(([name, f]) => entry(name, 'file', f.text.length, f.mtimeMs))

      return { value }
    }

    return { deny: 'ENOENT' }
  })
  on('fs.stat', (_, e) => {
    const file = files.get(e.path.slice(TASKS.length + 1))
    if (file === undefined || !hasFolder) {
      return { deny: 'ENOENT' }
    }

    return { value: entry('', 'file', file.text.length, file.mtimeMs) }
  })
  on('fs.read', (_, e) => {
    const { offset = 0, length } = e
    reads.push({ offset, length })
    const text = files.get(e.path.slice(TASKS.length + 1))?.text ?? ''

    return { value: text.slice(offset, length === undefined ? undefined : offset + length) }
  })

  // The output file is made first, then comes the permission prompt, then the run.
  on('tool.check', async (_, e) => {
    const id = e.tool_use_id ?? ''
    if (calls.has(id)) {
      write(`b${id}`, '')
    }
    if (calls.get(id)?.isAllowed !== false) {
      return { decision: 'allow' }
    }

    return { decision: await new Promise<'allow' | 'deny'>(resolve => askers.set(id, resolve)) }
  })
  on('tool.run', (_, input) => {
    const e = input as { tool: string; tool_use_id?: string; command?: string; task_id?: string }
    const id = e.tool_use_id ?? ''
    if (!calls.has(id)) {
      const isMonitor = e.tool === 'Monitor'

      return { result: isMonitor ? { taskId: `b${id}` } : { task_id: e.task_id } } as never
    }
    commands.push(String(e.command))
    if (calls.get(id)?.isBackground === true) {
      return inBackground(id) as never
    }

    return new Promise(resolve => settlers.set(id, resolve as never)) as never
  })

  const drawn = async ({ maxRows = 20, bodyColumns = 100 }: BandProps = {}) => {
    await clock.settle()
    const ui = await $.ui.mount({
      plugin: 'win-shell-progress',
      component: 'AbovePrompt',
      surface: 'terminal',
      props: {
        hasSurvey: false,
        isCollapsed: false,
        isWorking: true,
        maxRows,
        bodyColumns,
        scroll: { offset: 0, bodyRows: maxRows },
        view: {},
      },
    } as never)
    const found = await ui.findAll({ type: 'Text' })
    await ui.unmount()

    return found
  }
  const texts = async (props?: BandProps) => (await drawn(props)).map(one => one.text ?? '')

  await $.session.start({ cwd: 'L:\\x', surface: 'terminal', isInteractive: true })
  await clock.settle()

  return {
    clock,
    fsCalls,
    reads,
    commands,
    start: (id, call) => {
      calls.set(id, call)
      const input = {
        tool: call.tool,
        tool_use_id: id,
        command: `run ${id}`,
        description: `Job ${id}`,
        ...(call.agentId === undefined ? {} : { agentId: call.agentId }),
      }

      return $.tool.call(input as never) as unknown as Promise<Answer>
    },
    decide: (id, decision) => {
      if (decision === 'deny') {
        files.delete(`b${id}.output`)
      }
      askers.get(id)?.(decision)
    },
    print: write,
    end: (id, answer) => {
      files.delete(`b${id}.output`)
      settlers.get(id)?.(answer ?? { result: { stdout: '', stderr: '', interrupted: false } })
    },
    background: id => settlers.get(id)?.(inBackground(id)),
    notice: async (body, door = 'queue') => {
      await $.session.append({
        message: { type: 'user', role: 'user', content: [{ type: 'text', text: body }] },
        door,
        origin: { kind: 'engine' },
        uuid: 'u1',
      } as never)
      await clock.settle()
    },
    texts,
    colors: async () =>
      (await drawn()).flatMap(({ props }) =>
        props.color === undefined ? [] : [String(props.color)],
      ),
    band: async props => {
      const rows: string[] = []
      for (const text of await texts(props)) {
        if (/^[•◦]/.test(text) || text.startsWith('  +')) {
          rows.push(text)
        } else if (rows.length > 0) {
          rows[rows.length - 1] += text
        }
      }

      return rows
    },
  }
}
