# win-shell-progress

A Claude Code plugin for Windows that shows, above the prompt, the shell commands
Claude is running: always how long each one has taken and, when its output allows it,
the percent done and the estimated time left.

```text
Shell commands
◦ ██████░░░░░░  50%  2:10  ~2:08           4/8  Build modules
◦ 4:12                                          Barrier test
• ███░░░░░░░░░  28%  1:41  no output 1:05  2/7  Copy assets
```

It covers the PowerShell and Bash tools, in the foreground and in the background
(`run_in_background`, Ctrl+B, or a command moved there by its timeout).

| On screen | Meaning |
|---|---|
| `•` / `◦` | Running in the foreground / in the background |
| `2:10` | Time since the command started, permission prompt excluded |
| `~2:08` | Estimated time left; absent until there is enough data to tell |
| `no output 1:05` | A command that reports progress has written nothing for that long; the row turns from cyan to yellow |
| `4/8` | The last step the command reported |

A row appears once its command has run for 3 seconds and goes away when the command
ends, fails or is cancelled. Up to 5 rows are shown; the rest are counted in a last line.

## Installation

Requires Claude Code on Windows. Developed and tested with version 2.1.352.

```powershell
claude plugin marketplace add samfaina/claude-win-shell-progress
claude plugin install win-shell-progress@win-shell-progress
```

To update it:

```powershell
claude plugin marketplace update win-shell-progress
claude plugin update win-shell-progress@win-shell-progress
```

To remove it:

```powershell
claude plugin uninstall win-shell-progress@win-shell-progress
claude plugin marketplace remove win-shell-progress
```

## What counts as progress

- Steps: `[3/8]`, `(3/8)`, `3 of 8`. A bare `3/8` is ignored: it is often a date or a path.
- A percent: `45%`, `73.5%`. Lines about coverage, CPU, memory, disk, packet loss or
  test results are ignored, since their percent is not how far the command has got.

When the output has both, the steps win.

The time left is worked out from the rate since the first reading, and only after the
progress has advanced at least twice. It is hidden again once it proves wrong. A step
can be printed as it begins or as it ends; the time of the first one tells which, and
the estimate allows for it. The percent does not: `[4/8]` reads 50% while step 4
runs. It stops at 99%, since the row is only there while the command runs.

## Options

Change them in `/config`:

| Option | Default | What it does |
|---|---|---|
| `guidance` | `true` | Adds a short section to the system prompt asking Claude to print `[i/n]` steps in long Bash and PowerShell commands |
| `showAfterSeconds` | `3` | Seconds a command must run before its row appears |
| `stallSeconds` | `60` | Seconds without new output before a command that reports progress turns yellow; `0` never marks it |

## Limitations

- Claude Code does not document where it writes the output of a running command. If a
  version moves it, rows keep showing the elapsed time but no progress. Only
  `hooks/output.ts` knows that path.
- Foreground commands that start at the same time show only their time while it is
  unclear which output belongs to which. Background commands do not have this problem.
- Many tools print no progress when their output is not a terminal, and PowerShell's
  `Write-Progress` is never captured. Those commands show only their time.
- Only the last 64 KB of the output is read, once a second and only when it has changed.
- `no output` does not mean hung. A command in a long silent step, or one that holds its
  output back until the end, looks the same from outside. Commands without progress are
  never marked, since many write nothing until they finish.
- A step count or a percent that has nothing to do with progress can still be mistaken
  for it.
- Commands you run yourself with `!` are not shown.
- When the plugin is reloaded, the commands in the foreground at that moment lose their
  row. Those in the background keep it.
- macOS and Linux are not supported.

## How it works

The plugin never rewrites, delays or blocks a command: its hooks pass the call on at
once and do their own work aside. If they fail, the command goes on and only the row is
missing.

| File | Purpose |
|---|---|
| `hooks/register.tsx` | The hooks, the one-second timer, the band and the prompt section |
| `hooks/tracker.ts` | The commands in flight, and which output file belongs to each |
| `hooks/output.ts` | Finds and reads the output files; the only module that knows the path |
| `hooks/parse.ts` | Finds progress in the output |
| `hooks/row.ts` | The text of the rows, the time left and the `no output` mark |

A row closes on the command's result, on the `<task-notification>` of its task, or when
Claude stops the task. As a safety net, the end of a turn closes the foreground commands
of that turn, and the background ones that Claude Code no longer lists as running.

## Development

To run it from a clone for one session, without installing it:

```powershell
git clone https://github.com/samfaina/claude-win-shell-progress
cd claude-win-shell-progress
claude --plugin-dir .
```

After editing it, run `/reload-plugins`. To check it:

```powershell
claude plugin validate .
claude plugin test .
```

## License

[MIT](LICENSE). Based on
[claude-shell-progress](https://github.com/Disaldr/claude-shell-progress) by disaldr,
also MIT.
