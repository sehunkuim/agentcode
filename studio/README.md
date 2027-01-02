# agentcode

Windows용 설치본은 `windows\install.ps1`로 만듭니다. 시작 메뉴 또는 바탕 화면에서 agentcode를 실행하면 WebView2 창이 열립니다. 로컬 개발 서버가 이미 실행 중이면 해당 서버를 재사용합니다. 서버가 없을 때는 설치된 런타임을 실행하므로 개발 폴더를 이동해도 앱을 열 수 있습니다.

Code - OSS의 웹 워크벤치를 직접 빌드합니다. 기존 VS Code 설치와 별개입니다.

## 실행

Windows PowerShell에서 이 디렉터리의 `./start.ps1`을 실행한 뒤 [개발 화면](http://127.0.0.1:4173)을 엽니다. Node 26, Python 3, Git, Windows OpenSSH가 필요합니다. 프런트엔드 수정 시 새로고침하며 src의 TS와 CSS는 번들 생성 후 새로고침합니다. 앱 서버 코드 변경 시 사용 중인 세션을 먼저 종료하고 서버를 재시작하세요. PID는 studio.pid에 기록됩니다. 재빌드는 `node build.mjs`로 합니다.

## 사용 및 테스트

[시작하기와 화면 안내](../README.md) · [채팅 명령어](../docs/COMMANDS.md) · [빌드 및 테스트](../docs/BUILD.md)

기본 권한은 **Full Permissions**입니다. 첫 요청 전에 작업 폴더, 실행할 계정과 접근 범위를 확인하세요. 앱이 시작되면 SSH 설정의 숨기지 않은 호스트에 연결을 시도합니다. 로컬 서비스는 현재 사용자 권한으로 파일 및 셸에 접근하므로 외부에 포트를 공개하지 마세요.

- 브라우저 UI와 Code - OSS 연결은 `client.js`, `app.ts`, `compatible.patch`에서 처리합니다.
- 대화, 작업 대기열과 백그라운드 세션은 `chat.mjs`, `turn.py`, `rpc.py`에서 관리합니다.
- SSH 호스트와 프로필은 `backend.mjs`, `ssh-auth.mjs`를 사용합니다. `ports.mjs`는 로컬 포트와 SSH 터널의 생명주기를 관리합니다.
- 원격 파일 작업과 체크포인트는 `files.py`, `reviews.mjs`를 확인하세요. 채팅에서는 해당 요청의 쓰기 대상만 추적합니다. 실행 중 동적으로 생성한 경로는 누락될 수 있습니다.

## 참고한 구현

- [Codex app-server](https://github.com/openai/codex/tree/main/codex-rs/app-server) 및 [입력창](https://github.com/openai/codex/blob/main/codex-rs/tui/src/bottom_pane/chat_composer.rs)
- [Antigravity CLI의 구조화된 응답](https://antigravity.google/docs/cli/headless/) 및 [커뮤니티 VS Code 확장](https://github.com/lyadhgod/antigravity-vscode/blob/main/src/ui/chatViewProvider.ts)
- [Orca 대화 렌더링](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/native-chat/messages/rows/NativeChatTranscriptRow.tsx)

- [Orca 터미널 붙여넣기](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/terminal-pane/input/paste/terminal-bracketed-paste.ts)
- [Orca 체크아웃 병렬 처리](https://github.com/stablyai/orca/blob/main/src/main/git/worktrees/creation/checkout-workers-git-args.ts)
- [OpenVSCode Server 터미널 재연결](https://github.com/gitpod-io/openvscode-server/blob/main/src/vs/server/node/remoteTerminalChannel.ts)
- [VS Code Git 확장](https://github.com/microsoft/vscode/blob/main/extensions/git/src/git.ts)
- [Symbols](https://github.com/miguelsolorio/vscode-symbols) 테마는 Antigravity 설치 경로에서 읽습니다. 없으면 Seti를 사용합니다.

