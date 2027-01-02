# AgentCode

A Windows IDE for working with Codex, Claude Code and Antigravity CLI in local folders and over SSH. Open a project, follow commands and file edits next to the Code - OSS editor, and review a diff before keeping a change.

**[Download for Windows x64](https://github.com/sehunkuim/agentcode/releases/latest/download/agentcode-Setup-x64.exe)** · [Release notes and checksums](https://github.com/sehunkuim/agentcode/releases/latest) · [Source ZIP](https://github.com/sehunkuim/agentcode/archive/refs/heads/main.zip) · [한국어](README.md)

![Inspecting a Python edit and its tests in AgentCode](docs/images/overview.png)

> [!IMPORTANT]
> AgentCode can preconnect to visible hosts from your SSH configuration on startup. A fresh chat defaults to **Full Permissions**, which allows commands and file changes. Choose **Read only** in the permission menu before sending a message if you just want to explore. Use trusted devices, servers and folders. Keep local service ports private.

## Quick start

1. Install Python 3.11+ on PATH, Git and WebView2 Runtime. For SSH, install Windows OpenSSH Client and make sure Python 3 is available on the host.
2. Check the unsigned installer's SHA-256 against the release using `Get-FileHash .\agentcode-Setup-x64.exe`. Run the installer on Windows x64. Node.js is included. The Python and Jupyter add-on is optional. Setup starts with an empty workspace and reads your own SSH configuration. It exits if the installation folder already exists.
3. Open a local folder or choose a host in the left rail. Install your preferred agent CLI on the machine running the task. Select an account at the bottom and sign in. The CLI, credentials and subscriptions are separate. Providers may process submitted text and files according to their terms.

## Work across two sessions

Open history in either column to search from the center of the window. The chosen conversation opens in that column. Ungrouped sessions stay on their original host. Projects can include sessions across hosts.

![Side-by-side chats with a diff and a Mermaid diagram](docs/images/split.png)

- Split the chat into two adjustable columns or switch sessions while a reply is streaming. The original task continues in the background. Unsent text and images stay in that pane's memory until the window closes.
- Press **Enter** to queue a follow-up. **Send now** and **Ctrl+Enter** skip confirmation. If the current turn cannot accept a follow-up, AgentCode stops that turn and sends the selected message first.
- Review tool activity and changed lines. Chat reviews use write targets reported by the agent. Scripts that compute paths dynamically may not appear. Folders without Git can use checkpoints. Large folders and files may have partial comparisons. Keep separate backups and use separate worktrees for concurrent edits.
- Click an HTTP or HTTPS link to choose Simple Browser or the system browser. In an SSH workspace, remote loopback links use the **Ports** panel's forwarding mechanism. Forwarding only listens on the local loopback address. On Windows, localhost previews use a separate WebView2 profile inside the editor. You may need to sign in again. In the web version, open sites that block embedding in the system browser.
- Open HWPX, DOCX, XLSX or PPTX files up to 16 MiB from a local or SSH workspace to preview text and tables. The viewer is read-only. It omits embedded media and may omit formulas or change the layout. Encrypted documents and legacy HWP files are unsupported.
- Paste or drop up to six PNG, JPEG, GIF or WebP images per message, each up to 16 MiB. Switching conversations or accounts during upload cancels the send.

Click a filename in **Analyzed** or **Searched** to open the file at the recorded line. Click the action label to expand the command. Use `/theme` for the editor, SSH sidebar and both chats. Set `chat.fontFamily` and `chat.fontSize` to adjust chat text.

## Inspect work and review changes

[Open the SSH chat example](docs/images/chat-activity.png) (Korean interface, sample data).

Expand a finished group to inspect commands and output in order. Click a file with a line range to select those lines in the editor. The change card belongs to one reply. The pending review bar covers the current session.

For some older conversations, AgentCode reads matching CLI logs for the same workspace and account to fill gaps. It never replays commands. Deleted logs or entries outside the read window may leave gaps.

## Commands, skills, MCP and plugins

Type `/` to browse commands and skills together. Use the arrow keys to select, Tab to complete, and Esc to dismiss. Open `/help` for aliases and arguments. Use `/skills` to filter by source or `/skills new` to create a project skill. Selecting a skill inserts its CLI syntax so you can add instructions before sending. [Command guide and screenshots in Korean](docs/COMMANDS.md)

Type a space after `/mcp` or `/plugins` for subcommands. The MCP list shows configuration scope and transport when available. Removing a server requires a confirmed user-owned entry and explicit approval.

Type `/mcp` in chat to see registered servers and suggested services, or add an HTTP endpoint or stdio command. Type `/plugins` to browse marketplace entries without a search, filter by source or install a specific `name@marketplace`. Review the target host, account and command before confirming. Only install trusted tools. An MCP service may require separate authorization.

Codex and Claude Code use their CLI catalogs. Antigravity uses cached marketplace metadata first and queries the [official public catalogs](https://antigravity.google/docs/marketplace/?tab=cli) when the cache is empty. Offline results may be limited. The last regular workspace and each folder's chat layout, split widths and selected agents are remembered when you reopen the app.

## Startup and memory

SSH file connections warm up in the background. Editors, extension hosts and file watchers load when you first open a workspace. Previously opened workspaces retain drafts, editors and terminals. Close an unused workspace from its server context menu. While typing, the chat batches intermediate renders, while approvals and final replies stay immediate.

## Run notebooks on SSH hosts

Open an `.ipynb` under the SSH workspace. Use **Select Kernel → Remote - SSH (agentcode)** and verify the host and interpreter path. The picker lists remote Python kernels and project `.venv` or `venv` interpreters with ipykernel. If Jupyter is missing, choose **Select Kernel → Install Python Kernel on SSH…** and approve installation into `~/.agcode/jupyter`. Only run cells in trusted folders. Kernels start on demand over SSH, without an exposed Jupyter web server. Closing a notebook or losing SSH can discard kernel state.

## Reconnect to SSH tasks

On Linux, an active agent turn can continue for up to 24 hours after the last heartbeat. Reopen the conversation on the same Windows profile to reattach or recover completed output. No permanent daemon or extra TCP port is required. Queued messages and login requests are excluded. Approvals, host restarts and server policies that terminate processes on logout can interrupt work.

Private journals in `~/.agcode/runs` contain CLI output, potentially including sensitive code or data, and exit status. A turn stops at 128 MiB of output. Starting another turn prunes completed journals older than seven days or beyond the newest 512 MiB in aggregate. Protect `%LOCALAPPDATA%\agentcode\ssh-turns`, which contains local recovery keys and conversations.

## Organize projects, bots and profiles

![Project folders, multiple providers and bot shortcuts](docs/images/projects.png)

Focus a chat in the project sidebar or history and use `F2` to rename it or `Delete` to remove it. Running and queued chats are protected. Removal preserves workspace files and native CLI transcripts. Restore a synced CLI entry from the hidden sessions view in history. This does not restore custom labels or project membership.

Group conversations across hosts, rename sessions, and reopen supported CLI conversations with `/resume`. Each bot has its own folder and instructions in `SOUL.md` and `memory.md`. Add profiles from the accounts bar. Quota information depends on the CLI. Some desktop-only extensions may be incompatible.

The screenshots show the real interface with illustrative code, hosts and responses. The current UI mixes Korean and English.

[Building from source](docs/BUILD.md) · [MIT license](LICENSE.txt) · [Third-party notices](ThirdPartyNotices.txt)

AgentCode is an independent Code - OSS project. Third-party components and trademarks belong to their respective owners.
