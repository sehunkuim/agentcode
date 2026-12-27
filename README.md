# AgentCode

**로컬과 SSH 서버에서 여러 코딩 에이전트를 함께 쓰는 Windows용 IDE**

Code - OSS 편집기 옆에서 Codex, Claude Code, Antigravity CLI를 실행합니다. 에이전트가 읽은 파일과 실행한 명령을 따라가고, 바뀐 줄을 바로 비교할 수 있습니다.

**[Windows x64 다운로드](https://github.com/sehunkuim/agentcode/releases/latest/download/agentcode-Setup-x64.exe)**　·　[릴리스 및 SHA-256](https://github.com/sehunkuim/agentcode/releases/latest)　·　[소스 ZIP](https://github.com/sehunkuim/agentcode/archive/refs/heads/main.zip)　·　[English](README.en.md)

![AgentCode에서 검색 함수의 변경 전후와 테스트 결과를 확인하는 화면](docs/images/overview.png)

> [!IMPORTANT]
> 처음 실행하면 로컬 SSH 설정에 등록된 호스트에 자동 연결을 시도할 수 있습니다. 처음 사용하는 채팅은 **Full Permissions**가 기본입니다. 명령 실행과 파일 변경을 허용하므로 신뢰할 수 있는 컴퓨터와 폴더에서만 사용하세요. 먼저 내용을 살펴보려면 첫 질문을 보내기 전에 입력창의 자물쇠에서 **Read only**를 선택하세요.

## 3단계로 시작하기

1. **설치**　Windows x64에 Python 3.11 이상(`PATH` 등록), Git, WebView2 Runtime을 준비합니다. SSH를 사용한다면 Windows OpenSSH 클라이언트도 필요합니다. [설치 파일](https://github.com/sehunkuim/agentcode/releases/latest/download/agentcode-Setup-x64.exe)을 실행합니다. Node.js는 설치 파일에 포함됩니다. Python 및 Jupyter 확장 설치는 선택 사항입니다.
2. **폴더 열기**　왼쪽에서 **Local**을 선택하거나 SSH 호스트를 골라 폴더를 엽니다. 원격 작업에는 해당 호스트의 Python 3와 사용할 에이전트 CLI가 필요합니다. 원격 터미널에서 CLI 설치와 실행 여부를 확인하세요.
3. **계정 연결**　하단에서 에이전트를 선택한 뒤 **Sign in**으로 로그인합니다. 별도 계정을 쓰려면 **+ Add account**로 이름을 지정합니다. 사용할 계정과 권한을 확인하고 “이 폴더의 진입점과 테스트 방법을 알려 줘”로 시작해 보세요.

각 제공자의 CLI, 로그인 정보, 이용권은 포함되지 않습니다. CLI 기능과 사용량 표시는 제공자와 버전에 따라 달라집니다.

## 두 대화를 나란히, 또는 번갈아

채팅 상단의 분할 버튼으로 두 열을 열고 경계를 드래그해 폭을 조절합니다. 한쪽에서 코드를 수정하는 동안 다른 쪽에서 설계도를 확인할 수 있습니다. 같은 파일을 동시에 수정할 때는 충돌에 주의하세요.

![왼쪽 편집기 옆에 Codex 코드 리뷰와 Claude Code의 Mermaid 흐름도를 두 열로 표시한 화면](docs/images/split.png)

| 하고 싶은 일 | 사용 방법 |
| --- | --- |
| 실행 중인 대화에서 다른 작업으로 이동 | **+** 또는 대화 기록을 엽니다. 원래 작업은 계속되며, 돌아오면 최신 응답과 대기열을 확인할 수 있습니다. 전송하지 않은 문장과 이미지는 창이 열려 있는 동안 해당 대화에 보관합니다. |
| 응답 도중 요청 추가 | **Enter**로 대기열에 추가합니다. **지금 보내기** 또는 **Ctrl+Enter**는 확인창 없이 바로 전달합니다. 실행 중인 작업에 추가로 전달할 수 없으면 현재 응답을 중단하고 선택한 메시지를 먼저 보냅니다. |
| 분석한 파일로 이동 | **Analyzed**와 **Searched**의 파일명을 누릅니다. 기록에 행 번호가 있으면 해당 행으로 이동합니다. 명령과 출력은 왼쪽 작업명을 눌러 펼칩니다. |
| 테마 변경 | `/theme`로 고른 색상이 SSH 목록과 두 채팅 열에도 반영됩니다. 본문과 입력창의 글꼴은 `chat.fontFamily`, 크기는 `chat.fontSize`로 조절합니다. |
| 무엇이 바뀌었는지 확인 | 채팅에서 파일 조회, 편집, 명령 실행을 펼칩니다. **Review**에서 비교하고 유지하거나 되돌립니다. Git이 없는 폴더는 체크포인트를 사용하며 큰 파일이나 폴더는 비교가 제한됩니다. |
| 도식과 코드 읽기 | Mermaid 블록을 다이어그램으로 보고 그 위에서 **Ctrl+휠**로 확대합니다. 코드 블록에서는 구문 강조와 복사를 사용할 수 있습니다. |

## 채팅 명령, 스킬, MCP와 플러그인

`/`를 입력한 뒤 한글 설명이나 별칭으로 검색하세요. ↑ ↓로 이동하고 Tab으로 완성합니다. `/help`에서 지금 사용할 수 있는 명령을 확인하세요. [명령어 안내 및 화면 보기](docs/COMMANDS.md)

![명령 및 스킬 선택 메뉴 예시](docs/images/slash-ui.png)

입력창에 명령을 입력하고 Enter를 누릅니다. 창 위쪽에서 대상 SSH 서버, 에이전트와 계정을 먼저 확인하세요.

| 명령 | 바로 할 수 있는 일 |
| --- | --- |
| `/skills` | 계정과 프로젝트의 스킬을 찾습니다. `/skills new`로 지침 파일을 만들고, **사용**을 눌러 CLI에 맞는 호출 문구를 넣습니다. |
| `/mcp` | 등록된 서버와 추천 목록을 봅니다. 추천 항목에서 **등록**을 누르거나 **서버 직접 등록**에서 HTTP 주소 또는 stdio 실행 파일과 인수를 입력합니다. |
| `/plugins` | 검색하지 않아도 설치된 플러그인과 마켓에서 가져온 항목을 표시합니다. 마켓을 고르거나 검색한 뒤 **설치**를 누릅니다. 목록에 없으면 **이름으로 설치**에서 `이름@마켓`을 입력합니다. |

설치와 등록은 확인 창에서 승인한 항목만 현재 CLI 계정으로 진행합니다. 신뢰하는 플러그인과 명령만 사용하세요. 인증 정보는 입력란에 붙여 넣지 마세요. 원격 MCP는 등록 후 서비스에서 별도로 로그인해야 할 수 있습니다.

Codex와 Claude Code는 CLI에서 마켓 목록을 조회합니다. Antigravity는 로컬 마켓 캐시를 우선 사용하고, 캐시가 없으면 [공식 마켓](https://antigravity.google/docs/marketplace/?tab=cli)의 공개 목록을 요청합니다. 오프라인에서는 일부 예시만 표시될 수 있습니다. MCP 추천 주소는 [Microsoft Learn](https://learn.microsoft.com/training/support/mcp), [Context7](https://context7.com/docs/resources/all-clients), [Figma](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/), [Linear](https://linear.app/docs/mcp), [Notion](https://developers.notion.com/guides/mcp/get-started-with-mcp)의 연결 안내를 따릅니다.

## SSH에서 Jupyter 실행하기

SSH 폴더 안의 `.ipynb`를 열고 **Select Kernel → Remote - SSH (agentcode)**에서 서버 이름과 Python 경로를 확인하세요. 서버의 Python 커널과 ipykernel이 설치된 프로젝트 `.venv`, `venv`를 찾습니다. 서버에 Jupyter가 없으면 설치 동의 후 `~/.agcode/jupyter`에 전용 가상환경을 만듭니다. 셀 실행에는 신뢰한 폴더가 필요합니다.

노트북마다 첫 셀 실행 때 SSH로 커널을 시작합니다. 노트북을 닫거나 연결이 끊기면 커널 상태가 사라질 수 있습니다. 별도 Jupyter 웹 서버나 외부 공개 포트는 필요하지 않습니다.

## SSH 작업 이어보기

Linux 서버에서 이미 시작한 에이전트 작업은 PC를 종료해도 마지막 연결 후 최대 24시간 실행됩니다. 같은 Windows 계정으로 같은 대화를 열면 진행 중인 작업이나 완료된 출력을 불러옵니다. 서버에 상시 데몬이나 별도 TCP 포트를 만들지 않습니다. 전송 대기 중인 메시지와 로그인은 대상에서 제외됩니다. 승인 대기, 서버 재시작, 로그아웃 시 프로세스를 종료하는 서버 정책에 따라 작업이 멈출 수 있습니다.

서버의 개인 폴더 `~/.agcode/runs`에 CLI 출력과 종료 상태가 남습니다. 출력에 코드와 민감한 정보가 포함될 수 있습니다. 작업당 출력이 128 MiB를 넘으면 중단됩니다. 다음 작업을 시작할 때 7일이 지난 완료 기록과 최신순 누적 512 MiB를 초과한 완료 기록을 삭제합니다. Windows의 `%LOCALAPPDATA%\agentcode\ssh-turns`에는 복구 키와 대화가 저장됩니다. 이 폴더를 공유하지 마세요.

## SSH 웹 서버 열기

1. 터미널 옆 **Ports** 탭에서 **Forward a Port**를 누르고 원격 포트 번호(예: **8080**)를 입력합니다.
2. 표시된 로컬 주소로 접속합니다. 같은 포트가 이미 사용 중이면 다른 빈 포트를 할당합니다. 전달된 주소는 이 컴퓨터의 루프백 인터페이스에서만 수신합니다.
3. 에이전트가 답변한 `http://127.0.0.1:8080` 같은 링크를 클릭하면 **IDE에서 열기**와 **외부 브라우저에서 열기** 중 선택할 수 있습니다. SSH 작업공간에서는 해당 서버의 포트를 전달하고, 이미 전달한 포트는 재사용합니다. 미리보기를 차단하는 사이트는 외부 브라우저를 이용하세요.
4. 사용이 끝나면 **Ports**에서 전달을 종료합니다. 서버에서 실행 중인 웹 앱 자체는 계속 동작합니다.

앱을 다시 열면 마지막 일반 작업 폴더를 복원합니다. 호스트와 폴더별로 채팅창 표시 여부, 한 열 또는 두 열, 창 너비와 분할 비율, 각 열의 에이전트를 기억합니다. 원격 연결을 복원할 수 없으면 로컬 폴더로 돌아갑니다. 저장하지 않은 입력은 앱을 종료하기 전에 따로 보관하세요.

## 서버가 달라도 같은 프로젝트로

채팅 상단의 폴더 아이콘으로 프로젝트 목록을 엽니다. 프로젝트에서 새 세션을 시작하거나 기존 세션을 추가합니다. 같은 프로젝트에 속한 대화는 서버와 에이전트를 구분해 함께 표시합니다.

![프로젝트별로 서버와 에이전트를 구분해 정리한 세션 목록과 왼쪽 Bots 바로가기](docs/images/projects.png)

프로젝트 또는 대화 목록에서 세션을 선택해 `F2`로 표시 이름을 바꾸거나 `Delete`로 삭제합니다. 실행 중이거나 대기 메시지가 있는 세션은 보호됩니다. AgentCode에서 삭제해도 작업 파일과 CLI 원본은 유지됩니다. 동기화된 CLI 기록은 대화 목록의 **숨긴 세션 → 복원**에서 다시 표시할 수 있습니다. 표시 이름과 프로젝트 연결은 복구되지 않습니다.

- **SSH**　호스트를 드래그해 정렬하고 작업 중 표시와 새 답변 알림을 확인합니다. 대화 기록 또는 `/resume`에서 현재 폴더의 지원되는 CLI 기록을 불러옵니다.
- **Bots**　실행할 호스트와 역할, 폴더를 지정합니다. 봇마다 전용 작업 폴더에 `SOUL.md`, `memory.md`, `memory/`를 만들고 일반 SSH 채팅과 분리합니다.
- **계정**　하단에서 호스트별 CLI 프로필을 바꾸고 제공된 사용량을 확인합니다. 작업 중에도 새 프로필을 등록할 수 있습니다. 작업을 마치면 새 프로필의 **Sign in**으로 로그인하세요.

화면은 실제 AgentCode에 가상 프로젝트와 예시 응답을 표시해 촬영했습니다.

## 설치 전 알아둘 점

- 배포 파일은 코드 서명되지 않았습니다. [릴리스의 SHA256SUMS.txt](https://github.com/sehunkuim/agentcode/releases/latest/download/SHA256SUMS.txt)와 PowerShell의 `Get-FileHash .\agentcode-Setup-x64.exe` 결과를 대조할 수 있습니다.
- 로컬 서비스는 개발 컴퓨터에서 사용하도록 설계했습니다. 로컬 포트를 네트워크에 공개하지 마세요. 파일과 채팅 내용은 선택한 CLI의 처리 정책에 따라 외부로 전송될 수 있습니다.
- 변경 비교는 백업을 대체하지 않습니다. 중요한 작업은 먼저 커밋하거나 사본을 만드세요. 동시 작업에는 별도 폴더나 Git worktree를 권장합니다.
- 공식 VS Code와는 별도의 프로젝트입니다. 일부 데스크톱 전용 확장, 인증 및 하드웨어 연동은 동작하지 않을 수 있습니다.

[소스에서 빌드하고 테스트하기](docs/BUILD.md) · [문제 신고](https://github.com/sehunkuim/agentcode/issues) · [MIT 라이선스](LICENSE.txt) · [외부 구성 요소](ThirdPartyNotices.txt)

AgentCode는 Code - OSS를 기반으로 합니다. 각 CLI 및 상표의 권리는 해당 소유자에게 있으며, 각 외부 구성 요소에는 해당 라이선스가 적용됩니다.
