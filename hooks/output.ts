// Where Claude Code keeps a shell command's output while it runs. This is an
// internal detail of Claude Code, so no other module knows about it.
//
// Observed on Windows with Claude Code 2.1.352:
//   %TEMP%\claude\<project hash>\<session id>\tasks\<task id>.output
// - Task ids of shells and Monitors start with `b`, those of subagents with `a`.
// - A foreground command has such a file too. It is removed when the command ends.
// - A command moved to the background keeps the file it had.

import type { EngineInterface } from 'claude-code'

export type OutputFile = { path: string; name: string; size: number; mtimeMs: number }

const SHELL_OUTPUT = /^b[\w-]*\.output$/
const TAIL_BYTES = 64 * 1024
// Projects are looked into this many at a time: a machine can have hundreds.
const BATCH = 64
const MAX_LOOKS_TO_SKIP = 60

/** Every tasks folder this session is known to use: /clear changes the session id. */
const knownDirs = new Set<string>()
let searchedFor: string | null = null
let looksToSkip = 0
let nextSkip = 1

/** The name of background task `taskId`'s output file. */
export function outputNameOf(taskId: string): string {
  return `${taskId}.output`
}

/**
 * The output file of background task `taskId`, learning its folder on the way.
 * `reported` is the path the tool result gave; it is used only if it is that task's.
 */
export function taskFileOf(taskId: string, reported: string | undefined): string | null {
  const name = outputNameOf(taskId)
  if (reported !== undefined && reported.split(/[\\/]/).at(-1) === name) {
    knownDirs.add(reported.slice(0, -name.length - 1))

    return reported
  }
  const [dir, ...others] = knownDirs

  return dir !== undefined && others.length === 0 ? `${dir}\\${name}` : null
}

async function searchRoot($: EngineInterface, root: string, sid: string): Promise<string | null> {
  const projects = (await $.fs.list(root).catch(() => [])).filter(one => one.kind === 'dir')
  for (let at = 0; at < projects.length; at += BATCH) {
    const dirs = projects.slice(at, at + BATCH).map(one => `${root}\\${one.name}\\${sid}\\tasks`)
    const found = await Promise.all(dirs.map(dir => $.fs.exists(dir).catch(() => false)))
    const hit = dirs.find((_, index) => found[index])
    if (hit !== undefined) {
      return hit
    }
  }

  return null
}

/** Finds the session's tasks folder; after each miss it skips more looks before the next. */
async function findDirs($: EngineInterface): Promise<void> {
  const sid = await $.session.id()
  if (sid !== searchedFor) {
    searchedFor = sid
    looksToSkip = 0
    nextSkip = 1
  }
  if ([...knownDirs].some(dir => dir.includes(sid))) {
    return
  }
  if (looksToSkip > 0) {
    looksToSkip -= 1

    return
  }
  looksToSkip = nextSkip
  nextSkip = Math.min(nextSkip * 2, MAX_LOOKS_TO_SKIP)

  const temps = [
    await $.env.get('CLAUDE_CODE_TMPDIR').catch(() => undefined),
    await $.env.get('TEMP').catch(() => undefined),
    await $.env.get('TMP').catch(() => undefined),
  ]
  const roots = new Set(
    temps.flatMap(temp =>
      temp ? [`${temp.replaceAll('/', '\\').replace(/\\+$/, '')}\\claude`] : [],
    ),
  )
  for (const root of roots) {
    const dir = await searchRoot($, root, sid)
    if (dir !== null) {
      knownDirs.add(dir)

      return
    }
  }
}

/** The output files of shells in this session; subagents' files are left out. */
export async function listShellOutputs($: EngineInterface): Promise<OutputFile[]> {
  await findDirs($)
  const files: OutputFile[] = []
  for (const dir of knownDirs) {
    for (const entry of await $.fs.list(dir).catch(() => [])) {
      if (entry.kind === 'file' && SHELL_OUTPUT.test(entry.name)) {
        const { name, size, mtimeMs } = entry
        files.push({ path: `${dir}\\${name}`, name, size, mtimeMs })
      }
    }
  }

  return files
}

/** The end of an output file, 64 KB at most, or null when its size is still `seenSize`. */
export async function readTail(
  $: EngineInterface,
  path: string,
  seenSize: number | undefined,
): Promise<{ size: number; text: string } | null> {
  const stat = await $.fs.stat(path).catch(() => null)
  if (stat === null || stat.size === seenSize) {
    return null
  }
  const offset = Math.max(0, stat.size - TAIL_BYTES)
  const text = await $.fs.read(path, { offset, length: TAIL_BYTES }).catch(() => null)

  return text === null ? null : { size: stat.size, text }
}
