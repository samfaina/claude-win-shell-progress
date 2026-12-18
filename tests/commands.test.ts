import { describe, expect, test } from 'claude-code/testing'

import type { ShellTool } from './fake'
import { ended, TASKS, TEMP, world } from './fake'

const TOOLS: ShellTool[] = ['PowerShell', 'Bash']

for (const tool of TOOLS) {
  describe(tool, () => {
    test('a silent command gets a row with its time after 3 s, and loses it at the end', async ($, on) => {
      const w = await world($, on)
      const running = w.start('1', { tool })
      await w.clock.advance(2000)
      expect(await w.band()).toEqual([])
      await w.clock.advance(3000)
      expect(await w.band()).toEqual(['• 0:05  Job 1'])
      await w.clock.advance(250_000)
      expect(await w.band()).toEqual(['• 4:15  Job 1'])
      w.end('1')
      await running
      expect(await w.band()).toEqual([])
    })

    test('a quick command never shows', async ($, on) => {
      const w = await world($, on)
      const running = w.start('1', { tool })
      await w.clock.advance(1500)
      expect(await w.band()).toEqual([])
      w.end('1')
      await running
      await w.clock.advance(5000)
      expect(await w.band()).toEqual([])
    })

    test('steps in the output give a bar, percent, time left and count', async ($, on) => {
      const w = await world($, on)
      const running = w.start('1', { tool })
      for (let i = 1; i <= 4; i++) {
        w.print('b1', `[${i}/8] module\r\n`)
        await w.clock.advance(10_000)
      }
      const [row] = await w.band()
      expect(row).toMatch(/^• ██████░{6} {2}50% {2}0:40 {2}~0:4\d {2}4\/8 {2}Job 1$/)
      w.end('1')
      await running
      expect(await w.band()).toEqual([])
    })

    test('run_in_background is followed by its task id until its notice', async ($, on) => {
      const w = await world($, on)
      await w.start('1', { tool, isBackground: true })
      w.print('b1', '[1/4] a\n')
      await w.clock.advance(4000)
      expect((await w.band())[0]).toMatch(/^◦ ███░{9} {2}25% {2}0:04 {2}1\/4 {2}Job 1$/)
      await w.notice(ended('b1', 'completed'))
      expect(await w.band()).toEqual([])
    })

    test('Ctrl+B or a timeout keeps the row, its time and its progress', async ($, on) => {
      const w = await world($, on)
      const running = w.start('1', { tool })
      w.print('b1', '[1/4] a\n')
      await w.clock.advance(5000)
      expect((await w.band())[0]).toMatch(/^• .*0:05 {2}1\/4/)
      w.background('1')
      await running
      w.print('b1', '[2/4] b\n')
      await w.clock.advance(5000)
      expect((await w.band())[0]).toMatch(/^◦ .*50% {2}0:10 {2}2\/4/)
    })

    test('the command and its result pass through untouched', async ($, on) => {
      const w = await world($, on)
      const running = w.start('1', { tool })
      await w.clock.settle()
      w.end('1', { result: { stdout: 'out', stderr: 'err', interrupted: false } })
      const answer = await running
      expect(w.commands).toEqual(['run 1'])
      expect(answer.result).toEqual({ stdout: 'out', stderr: 'err', interrupted: false })
    })
  })
}

describe('the output folder', () => {
  test('is found under %TEMP% by session id, with Windows paths', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'PowerShell' })
    await w.clock.advance(5000)
    expect(w.fsCalls).toContain(`list ${TEMP}\\claude`)
    expect(w.fsCalls).toContain(`exists ${TASKS}`)
    expect(w.fsCalls).toContain(`list ${TASKS}`)
    expect(w.fsCalls.filter(call => call.includes('/'))).toEqual([])
  })

  test('when missing, rows still show the time and close, with few searches', async ($, on) => {
    const w = await world($, on, { hasFolder: false })
    const running = w.start('1', { tool: 'Bash' })
    w.print('b1', '[1/4] a\n')
    await w.clock.advance(60_000)
    expect(await w.band()).toEqual(['• 1:00  Job 1'])
    expect(w.fsCalls.filter(call => call === `list ${TEMP}\\claude`).length).toBeLessThan(9)
    w.end('1')
    await running
    expect(await w.band()).toEqual([])
  })

  test('a file system that never answers holds up no command', async ($, on) => {
    const w = await world($, on, { fsHangs: true })
    const first = w.start('1', { tool: 'Bash' })
    const second = w.start('2', { tool: 'PowerShell' })
    await w.clock.settle()
    expect(w.commands).toEqual(['run 1', 'run 2'])
    w.end('1')
    w.end('2')
    await Promise.all([first, second])
  })

  test('a huge output is read by its last 64 KB, and only when it grows', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash' })
    w.print('b1', `${'x'.repeat(5_000_000)}\n[3/4] c\n`)
    await w.clock.advance(20_000)
    expect((await w.band())[0]).toContain('3/4')
    expect(w.reads).toEqual([{ offset: 5_000_009 - 65_536, length: 65_536 }])
  })
})

describe('whose output it is', () => {
  test('parallel commands show their time alone, never each other\'s progress', async ($, on) => {
    const w = await world($, on)
    const first = w.start('1', { tool: 'Bash' })
    const second = w.start('2', { tool: 'PowerShell' })
    w.print('b1', '[1/4] a\n')
    w.print('b2', '[9/10] b\n')
    await w.clock.advance(5000)
    expect(await w.band()).toEqual(['• 0:05  Job 1', '• 0:05  Job 2'])
    w.end('1')
    await first
    await w.clock.advance(3000)
    const rows = await w.band()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatch(/90% {2}0:08 {2}9\/10 {2}Job 2/)
    w.end('2')
    await second
  })

  test('parallel background commands each follow their own file', async ($, on) => {
    const w = await world($, on)
    await Promise.all([
      w.start('1', { tool: 'Bash', isBackground: true }),
      w.start('2', { tool: 'PowerShell', isBackground: true }),
    ])
    w.print('b1', '[1/4] a\n')
    w.print('b2', '[9/10] b\n')
    await w.clock.advance(5000)
    const rows = await w.band()
    expect(rows[0]).toMatch(/25%.*1\/4 .*Job 1/)
    expect(rows[1]).toMatch(/90%.*9\/10 .*Job 2/)
  })

  test('a call waiting for permission has no row, and its time starts when it runs', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash', isAllowed: false })
    await w.clock.advance(30_000)
    expect(await w.band()).toEqual([])
    w.decide('1', 'allow')
    await w.clock.advance(4000)
    expect(await w.band()).toEqual(['• 0:04  Job 1'])
  })

  test('a denied call leaves nothing behind', async ($, on) => {
    const w = await world($, on)
    const asked = w.start('1', { tool: 'PowerShell', isAllowed: false })
    await w.clock.advance(5000)
    w.decide('1', 'deny')
    await asked
    await w.clock.advance(5000)
    expect(w.commands).toEqual([])
    expect(await w.band()).toEqual([])
  })

  test('while another call waits for permission, the output could be either\'s', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash', agentId: 'a1' })
    const asked = w.start('2', { tool: 'Bash', isAllowed: false })
    w.print('b1', '[1/4] a\n')
    await w.clock.advance(5000)
    expect(await w.band()).toEqual(['• 0:05  Job 1'])
    w.decide('2', 'deny')
    await asked
    await w.clock.advance(3000)
    expect((await w.band())[0]).toContain('1/4')
  })

  test('subagent files and Monitor files are not taken for a shell\'s', async ($, on) => {
    const w = await world($, on)
    await $.tool.call({ tool: 'Monitor', tool_use_id: '7', command: 'x', description: 'm' } as never)
    void w.start('1', { tool: 'Bash' })
    w.print('a90a99a20360eabb9', '[5/6] agent\n')
    w.print('b7', '[6/7] monitor\n')
    await w.clock.advance(5000)
    expect(await w.band()).toEqual(['• 0:05  Job 1'])
  })

  test('a command started before the plugin loaded is not mixed up', async ($, on) => {
    const w = await world($, on, { files: ['bold'] })
    void w.start('1', { tool: 'Bash' })
    w.print('bold', '[5/6] old\n')
    w.print('b1', '[1/4] new\n')
    await w.clock.advance(5000)
    expect((await w.band())[0]).toContain('1/4')
  })

  test('a command run by a subagent has a row too', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash', agentId: 'a1' })
    await w.clock.advance(5000)
    expect(await w.band()).toEqual(['• 0:05  Job 1'])
  })
})

describe('how a row closes', () => {
  test('a foreground command interrupted with Esc', async ($, on) => {
    const w = await world($, on)
    const running = w.start('1', { tool: 'Bash' })
    await w.clock.advance(5000)
    w.end('1', { isError: true, result: 'Exit code 137', text: 'Exit code 137' })
    await running
    expect(await w.band()).toEqual([])
  })

  for (const status of ['completed', 'failed', 'killed']) {
    test(`a background command that ended as ${status}`, async ($, on) => {
      const w = await world($, on)
      await w.start('1', { tool: 'PowerShell', isBackground: true })
      await w.clock.advance(5000)
      expect(await w.band()).toEqual(['◦ 0:05  Job 1'])
      await w.notice(ended('b1', status))
      expect(await w.band()).toEqual([])
    })
  }

  test('a background command stopped by Claude, which sends no notice', async ($, on) => {
    const w = await world($, on)
    await w.start('1', { tool: 'Bash', isBackground: true })
    await w.clock.advance(5000)
    await $.tool.call({ tool: 'TaskStop', tool_use_id: 't', task_id: 'b1' } as never)
    expect(await w.band()).toEqual([])
  })

  test('a notice that comes before the tool result', async ($, on) => {
    const w = await world($, on)
    const running = w.start('1', { tool: 'Bash' })
    await w.clock.settle()
    await w.notice(ended('b1', 'completed'))
    w.background('1')
    await running
    await w.clock.advance(5000)
    expect(await w.band()).toEqual([])
  })

  test('a missed notice: the next Stop lists what still runs', async ($, on) => {
    const w = await world($, on)
    await w.start('1', { tool: 'Bash', isBackground: true })
    await w.start('2', { tool: 'Bash', isBackground: true })
    await w.clock.advance(5000)
    const task = { id: 'b2', type: 'shell', status: 'running', description: 'Job 2' }
    await $.classic.Stop({ stop_hook_active: false, background_tasks: [task] } as never)
    expect(await w.band()).toEqual(['◦ 0:05  Job 2'])
  })

  test('a foreground command whose result never came: the end of its turn', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash' })
    await w.clock.advance(5000)
    await $.turn.complete({ reason: 'aborted', text: '' } as never)
    expect(await w.band()).toEqual([])
  })

  test('not on a Monitor event, another task\'s end or a notice quoted in output', async ($, on) => {
    const w = await world($, on)
    await w.start('1', { tool: 'Bash', isBackground: true })
    await w.clock.advance(5000)
    const event = '<task-notification>\n<task-id>b1</task-id>\n<event>tick</event>\n</task-notification>'
    await w.notice(`${event}\n${ended('b9', 'completed')}`)
    await w.notice(ended('b1', 'completed'), 'tool-result')
    expect(await w.band()).toEqual(['◦ 0:05  Job 1'])
  })
})

describe('the band', () => {
  test('lines up descriptions and says how many rows do not fit', async ($, on) => {
    const w = await world($, on)
    for (const id of ['1', '2', '3', '4', '5', '6']) {
      await w.start(id, { tool: 'Bash', isBackground: true })
    }
    w.print('b2', '[4/8] b\n')
    await w.clock.advance(5000)
    const rows = await w.band()
    expect(rows).toHaveLength(5)
    expect(rows[4]).toBe('  +2 more')
    expect(rows[0]?.indexOf('Job')).toBe(rows[1]?.indexOf('Job'))
  })

  test('has a title, unless that would take the place of the rows', async ($, on) => {
    const w = await world($, on)
    expect(await w.texts()).not.toContain('Shell commands')
    for (const id of ['1', '2', '3']) {
      await w.start(id, { tool: 'Bash', isBackground: true })
    }
    await w.clock.advance(5000)
    expect((await w.texts())[0]).toBe('Shell commands')
    expect(await w.band()).toHaveLength(3)
    expect(await w.band({ maxRows: 4 })).toEqual(['◦ 0:05  Job 1', '  +2 more'])
    expect(await w.texts({ maxRows: 3 })).not.toContain('Shell commands')
    expect(await w.band({ maxRows: 3 })).toHaveLength(3)
  })

  test('marks a command that has gone quiet', { options: { stallSeconds: 20 } }, async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash' })
    w.print('b1', '[2/8] b\n')
    await w.clock.advance(10_000)
    expect((await w.band())[0]).not.toContain('no output')
    expect(await w.colors()).toEqual(['cyan'])
    await w.clock.advance(30_000)
    expect((await w.band())[0]).toMatch(/25% {2}0:40 {2}no output 0:3\d {2}2\/8/)
    expect(await w.colors()).toEqual(['yellow'])
    w.print('b1', 'still here\n')
    await w.clock.advance(1000)
    expect((await w.band())[0]).not.toContain('no output')
    expect(await w.colors()).toEqual(['cyan'])
  })

  test('but not one that writes without a new step', { options: { stallSeconds: 20 } }, async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash' })
    w.print('b1', '[2/8] b\n')
    for (let i = 0; i < 6; i++) {
      await w.clock.advance(10_000)
      w.print('b1', `file ${i}\n`)
    }
    expect((await w.band())[0]).toMatch(/25% {2}1:00 {2}2\/8/)
    expect(await w.colors()).toEqual(['cyan'])
  })

  test('nor a silent one without progress', { options: { stallSeconds: 20 } }, async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash' })
    await w.clock.advance(60_000)
    expect(await w.band()).toEqual(['• 1:00  Job 1'])
    expect(await w.colors()).toEqual(['cyan'])
  })

  test('never reads as finished while the command runs', async ($, on) => {
    const w = await world($, on)
    void w.start('1', { tool: 'Bash' })
    w.print('b1', '[5/5] last\n')
    await w.clock.advance(5000)
    expect((await w.band())[0]).toMatch(/^• █{11}░ {2}99% {2}0:05 {2}5\/5 {2}Job 1$/)
  })
})

describe('the guidance', () => {
  const ask = { model: 'm', promptModel: 'm', traits: [], surfaces: [], outputStyle: null }
  const ids = (composed: { sections: readonly { id: string }[] }) => composed.sections.map(s => s.id)

  test('is added when either shell tool is offered, and names both', async ($, on) => {
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
    for (const tool of TOOLS) {
      const composed = await $.prompt.compose({ ...ask, tools: [tool] } as never)
      expect(ids(composed)).toEqual(['intro', 'win-shell-progress:guidance'])
      expect(composed.sections[1]?.text).toMatch(/Bash[\s\S]*PowerShell/)
    }
    expect(ids(await $.prompt.compose({ ...ask, tools: ['Read'] } as never))).toEqual(['intro'])
  })

  test('can be switched off', { options: { guidance: false } }, async ($, on) => {
    on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'hi', scope: 'shared' }] }))
    expect(ids(await $.prompt.compose({ ...ask, tools: ['Bash'] } as never))).toEqual(['intro'])
  })
})
