# Kawan

A local-first desktop workspace for persistent AI teammates. Every teammate owns a model, a folder on disk and a permission profile. Chat with a cloud model, run a local Ollama model offline, and let an agent read, write and run commands — with approval before anything destructive.

Built as a response to [OpenBot](https://github.com/nightly-labs/openbot), which is powerful but grants every agent `danger-full-access` with `approvalPolicy: never`. Kawan keeps the persistent-teammate idea and changes the defaults.

![Workspace](docs/workspace.png)
![Approval gate](docs/approval.png)

## What is different

| | OpenBot | Kawan |
|---|---|---|
| Dependency surface | Electron + large monorepo | Electron + 4 runtime deps, one app folder |
| Agent access | `danger-full-access`, never asks | Three permission profiles, approvals on writes and commands |
| Offline | local-first, still needs a cloud CLI | first-class Ollama provider, works with no internet |
| Tools | built-in ACP providers + plugins | built-in file/shell/web tools + any MCP stdio server |
| Skills | marketplace + local library | plain `SKILL.md` folders on disk |
| Data | SQLite + hosted API | JSON/JSONL in the app data folder, readable and portable |
| Accounts | optional cloud account | none; no telemetry |

Kawan does not try to match every OpenBot feature. It is the smaller, auditable core: providers, workspace, tools, approvals, automation.

Built by [Muhamad Irfan Afriyansyah](https://github.com/Irfandroid).

## Features

- **Multi-provider chat** — any OpenAI-compatible endpoint (OpenAI, OpenRouter, xAI, LM Studio, vLLM, llama.cpp) plus native Ollama.
- **Persistent teammates** — name, emoji, accent, instructions, model, temperature, workspace folder, permission profile, skills.
- **Workspaces** — file tree, viewer/editor, reveal in Explorer; agents work in their own folder.
- **Tool calling** — `list_dir`, `read_file`, `write_file`, `run_command`, `web_fetch`, plus MCP tools discovered at runtime.
- **Approvals** — a modal shows the exact resolved command or path before it runs. Deny is one click; a denied call is reported back to the model. Stopping a turn answers any pending tool call so the transcript stays valid.
- **MCP over stdio** — spawn any Model Context Protocol server from Settings; tools appear as `mcp__server__tool` and follow the same approval policy. A server that fails to start is reported, not fatal.
- **Skills** — markdown instruction folders toggled per teammate.
- **Automations** — interval or daily prompt runs that create a fresh session; the first run waits one full interval after creation.
- **Conversation compaction** — summarize long threads before the context window fills, keeping a provider-valid tail.
- **Streaming UI** — token streaming, tool activity, markdown with sanitized HTML.

## Quick start

```bash
npm install
npm run dev          # Vite + Electron with HMR
npm run build        # production bundles in out/
npm start            # run the built app
```

Requirements: Node.js 20+ on Windows, macOS or Linux. No Rust, no native build tools.

### First run

1. Kawan creates `Atlas` with the first Ollama model it finds, or an empty model you can set.
2. Open **Settings → Providers**, set a base URL and key, press **Test**.
3. Open the teammate editor (double-click the agent) and pick the model.
4. Type in the composer. Press <kbd>Enter</kbd> to send, <kbd>Shift+Enter</kbd> for a newline.

Offline example:

```bash
ollama pull qwen2.5:0.5b
# Settings → Providers already has http://127.0.0.1:11434 as "Ollama (local)"
```

## Permission profiles

| Profile | Reads | Writes | Commands | Web |
|---|---|---|---|---|
| `read-only` | yes | blocked | blocked | allowed (asks) |
| `workspace` | yes | inside workspace, asks | asks | asks |
| `full` | yes | anywhere, asks | asks | allowed |

`auto-approve` on a teammate skips the write/command prompt. Paths are resolved against the workspace and rejected if they escape it, unless the profile is `full`.

Approval requests time out after 3 minutes and are denied. Tool calls run with a 120 s command timeout and output truncation.

## MCP servers

Add a server in **Settings → MCP tools**:

```
name:    filesystem
command: npx
args:    -y @modelcontextprotocol/server-filesystem C:\work
```

Press **Save changes**; Kawan spawns the process, runs `initialize` and `tools/list`, and exposes the tools to every teammate that may write. Calls are still gated by the permission profile.

## Skills

**Skills → New skill** creates `<data>/skills/<id>/SKILL.md`:

```markdown
---
name: release-notes
description: Turn merged PRs into a release note.
---

Collect merged changes since the last tag, group them by area, and write short bullets.
```

Enable it in the teammate editor. The body is injected into the system prompt for that agent only.

## Automations

Create one in **Automations**: name, teammate, prompt, and either "every N minutes" or "every day at HH:MM". A run creates a new session titled with the automation name and time. **Run now** does the same immediately.

## Data layout

Everything lives in the Electron user-data folder (shown in Settings):

```
agents.json          teammates
settings.json        providers, sealed API keys, MCP servers
sessions.json        chat index
messages/<id>.jsonl  append-only chat transcript
automations.json     schedules and last status
skills/<id>/SKILL.md skill library
workspaces/<agent>/  agent working folders
```

JSON writes use temp-file + rename, so a crash cannot leave a half-written file. Chat transcripts are append-only JSONL.

## Security model

- Renderer runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`; all FS/network work happens in the main process behind a narrow IPC surface.
- IPC validates agent ids, session ids, skill ids and provider URLs, and derives workspace paths from stored agents instead of trusting the renderer.
- Navigation to non-app URLs is blocked and handed to the system browser.
- Tool paths are validated against the workspace; `..` escapes throw. Symlinks inside a workspace are not resolved, so a symlinked folder can point outside it.
- Writes, commands, web fetches and MCP calls ask first unless the teammate is explicitly configured otherwise. A `read-only` teammate is refused before the tool runs, and MCP tools are blocked before the server process is called.
- API keys are sealed with Electron `safeStorage` (OS keychain / DPAPI) before they touch disk. If the keychain is unavailable the key is stored as plain text, and the Settings field makes that visible. Startup never rewrites settings, so a transient keychain failure cannot erase them. Keys never enter logs.
- MCP servers that fail to spawn are logged and skipped; the app keeps running.

Limits: this is a power tool, not a sandbox. A `full` teammate with auto-approve can do whatever your user can do. Run untrusted prompts and untrusted MCP servers at your own risk. Release builds from `npm run package:dir` are unsigned.

## Development

```bash
npm run typecheck   # tsc for main/preload and renderer
npm test            # vitest: SSE + JSON transport, tool policy, path guard, key sealing, settings validation, schedules, compaction, argv splitting
npm run e2e         # Playwright drives the real Electron app
npm run e2e:recovery # corrupt config files and a torn transcript must not break the app
```

The e2e smoke test starts a mock OpenAI-compatible server plus a mock MCP server, then verifies: IPC path/id guards, workspace browsing, provider testing (including an unsaved draft), keys sealed at rest, agent create/edit/remove, read-only writes and MCP calls blocked without reaching the tool, streaming chat, skill injection, attachments, stop mid-stream, cancel while an approval is open, tool call → approval → file write, denied write leaves no file, compaction that still yields a provider-valid transcript, a scheduled automation run, an MCP round trip, a broken MCP server that must not crash startup, restart persistence, and a real offline Ollama turn when the model is installed.

The mock provider rejects orphaned `tool_calls` with HTTP 400, so a bad compaction or a cancel that skips a tool result fails the suite instead of passing quietly.

Screenshots land in `e2e/shots/`. To check the Vite dev renderer, start `npx electron-vite dev -- --remote-debugging-port=9333` and run `node e2e/dev-check.mjs`.

`npm run e2e:recovery` covers startup resilience: corrupt `settings.json`/`agents.json` are backed up instead of silently overwritten, and a torn JSONL line is skipped without hiding the rest of the transcript.

### Packaging

```bash
npm run package       # NSIS installer (needs code-signing tools; on Windows this needs symlink privilege)
npm run package:dir   # unpacked build in release/win-unpacked, no signing tools required
```

`package:dir` disables executable editing, so the icon and version resource stay Electron defaults. Producing a signed installer needs a machine that can create symlinks (Developer Mode or an elevated shell) and a certificate.

### Layout

```
electron/main      window, IPC, store, providers, chat loop, tools, MCP, scheduler
electron/preload   typed contextBridge API
shared/types.ts    contracts shared by both sides
src                React UI (chat, files, settings, automations, skills)
e2e                Playwright smoke test + mock servers
```

## Roadmap

- CLI agent adapters (Codex, Claude Code, Grok, OpenCode) over ACP/JSONL
- Browser control through a Playwright sidecar, not the app webview
- Prompt queue per teammate and crash-safe resume
- Import/export of teammates as a single file
