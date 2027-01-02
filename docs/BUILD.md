# Building AgentCode on Windows x64

Use a clean Windows user profile when preparing a distribution. The local development build shares service ports and the extension runtime with the desktop installation. Close existing sessions before starting another copy.

## Development

Install Git, Python 3.11+ on PATH, the Windows OpenSSH client and Node.js 26 for Windows x64. The desktop build uses the official Node.js ZIP with its LICENSE file next to node.exe. The verified toolchain used Node.js 26.13.1. Run these commands from the repository root in PowerShell.

```powershell
Set-Location studio
npm.cmd ci
.\setup-host.ps1
node.exe build.mjs
.\start.ps1
```

Open [the local workbench](http://127.0.0.1:4173). The extension host, workbench and chat service use loopback sockets. Keep them private. The scripts record process IDs in the studio folder. Run `node.exe build.mjs` after changing bundled modules. Refresh after changing the browser client. Restart the relevant local service after changing server code.

- `setup-host.ps1` fetches a sparse checkout of Code - OSS 1.143.1 at `e646868227c3e3a9e3f24277c8c7220be42c0be7` and applies `compatible.patch`. The packaged extension host uses VSCodium 1.143.17232. Its archive is checked against a pinned SHA-256.
- The selected built-in themes and languages under `extensions/` come from [Code - OSS](https://github.com/microsoft/vscode/tree/002aecd5bc3f324bce031159354771df65489185/extensions). See the [license](../LICENSE.txt) and [notices](../ThirdPartyNotices.txt).
- `-WithJupyter` opts into Python and Jupyter extensions and kernel setup. Provider CLIs must be installed separately, including on remote hosts.
- Existing VS Code installations are separate. AgentCode services and the extension runtime use the Windows user's local application data.

## Tests

The first two commands run independently. The browser tests require Chrome and the local workbench at port 4173. They use scripted replies and fixture hosts. Run the tests sequentially.

```powershell
node.exe queue-ws-test.mjs
python.exe -B turn-ownership-test.py
node.exe review-stream-test.mjs
node.exe history-host-scope-test.mjs
node.exe --test ports-test.mjs
node.exe session-switch-test.mjs
node.exe session-switch-test.mjs --legacy
node.exe agy-add-account-test.mjs
python.exe -B addons-test.py
python.exe -B skills-test.py
node.exe activity-path-test.mjs
node.exe activity-theme-test.mjs
node.exe queue-ui-test.mjs
node.exe queue-ui-test.mjs --interrupt
node.exe queue-ui-test.mjs --legacy
node.exe slash-menu-test.mjs
node.exe addons-ui-test.mjs
node.exe chat-layout-restore-test.mjs
node.exe split-resize-test.mjs --ssh
node.exe ports-ui-test.mjs
node.exe browser-preview-test.mjs
node.exe ssh-workbench-test.mjs
```

For an opt-in recovery test, run `node ssh-durable-test.mjs HOST` in `studio` with a trusted Linux SSH alias and noninteractive access. It runs a synthetic adapter, kills isolated test services, checks PID continuity and offline replay, then tests stopping after reconnect. The test writes small journals under the remote user's `~/.agcode/runs`.

## Desktop build

The following command writes the application under `%LOCALAPPDATA%\Programs\agentcode` and creates shortcuts. It requires WebView2 Runtime, the Windows .NET Framework 4.x compiler, and the Node.js ZIP described above. Run it in a clean test profile to avoid replacing files belonging to another installation.

```powershell
.\windows\install.ps1
```

To build the unsigned installer after installing in that profile, run `.\windows\release.ps1`. It packages a clean server archive and a blank workspace configuration. Inspect `dist\win\share.zip` before distribution. The executable and its checksum are written to `dist\win`. Do not distribute a copy of a live user's installed directory.

## Reporting problems

When filing an issue, include the version, Windows build, provider CLI, steps and expected result. Use a small example workspace. Remove account details, authentication links, tokens, SSH addresses, keys and private paths from logs or screenshots.
