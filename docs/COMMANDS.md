# 채팅 명령어

입력창 첫 글자로 `/`를 입력하세요. 명령 이름, 별칭, 한국어 설명과 스킬 이름을 검색합니다. 예를 들어 `/권한`과 `/approvals`는 모두 `/permissions`를 찾습니다. 현재 CLI와 대화 상태에 따라 사용할 수 있는 항목이 달라집니다. 예시 화면의 서버와 데이터는 테스트용입니다.

![채팅 명령과 스킬을 함께 찾는 메뉴](images/slash-ui.png)

| 키 | 동작 |
| --- | --- |
| ↑ ↓ 또는 Page Up, Page Down | 한 항목씩 또는 여섯 항목씩 이동 |
| Tab | 선택한 명령 이름 완성. 이름이 이미 완성되면 해당 항목 열기 |
| Enter | 항목 열기 또는 실행. 스킬은 호출 문구를 입력창에 넣음 |
| Esc | 입력을 유지하고 닫기 |

`/skills`, `/mcp`, `/plugins` 뒤에 공백을 입력하면 하위 명령을 선택할 수 있습니다. 입력창에 바로 `/help`를 입력해 현재 명령의 별칭과 인자도 확인할 수 있습니다.

## 스킬

- `/skills`에서 프로젝트, 개인, 플러그인 등 출처별로 찾아보세요. 프로젝트 파일 아이콘을 누르면 현재 폴더 안의 원본을 편집기에서 엽니다. 새로고침 버튼은 목록 캐시를 건너뜁니다.
- `/skills new test-review`로 이름, 설명, 지침을 작성합니다. 만들기 전에 파일 경로를 확인하세요. Claude Code는 `.claude/skills/test-review/SKILL.md`, Codex와 Antigravity는 `.agents/skills/test-review/SKILL.md`를 만듭니다. 기존 폴더를 덮어쓰지 않습니다. 읽기 전용 대화에서는 생성할 수 없습니다.
- **사용**을 누른 뒤 구체적인 요청을 덧붙여 전송하세요. 예를 들어 Codex에서 `$test-review 로그인 변경 사항을 검토해 줘`를 사용합니다. 다른 두 CLI에서는 `/test-review`를 사용합니다. CLI 버전과 실행 방식에 따라 실제 호출 지원 범위가 다릅니다.
- Claude Code의 기존 `.claude/commands/*.md`와 한 단계 아래의 명령도 찾아봅니다. 같은 이름이 있으면 스킬을 우선합니다. 비활성 항목은 선택할 수 없습니다.
- Antigravity에서 [`disable-slash-command: true`로 설정한 스킬](https://antigravity.google/docs/slash-commands/)은 메뉴와 검색 결과에서 제외합니다.

![스킬 출처와 설명, 원본 파일 열기, 사용 버튼](images/skill-ui.png)

## MCP와 플러그인

| 입력 예시 | 결과 |
| --- | --- |
| `/mcp list` | 현재 계정과 폴더에 등록된 서버를 확인합니다. |
| `/mcp search figma` | 추천 목록에서 Figma를 찾습니다. |
| `/mcp add docs https://example.org/mcp` | 입력한 이름과 주소로 등록 창을 엽니다. 예시 주소는 실제 서버 주소로 바꾸세요. |
| `/mcp add` | HTTP 또는 stdio를 고릅니다. 실행 인수는 한 줄에 하나씩 입력합니다. |
| `/mcp remove docs` | 해당 이름으로 등록 목록을 좁힙니다. 휴지통을 누르고 확인해야 해제됩니다. |
| `/plugins list` | 설치한 플러그인을 봅니다. |
| `/plugins search review` | 설치 가능한 플러그인에서 이름이나 설명을 검색합니다. |
| `/plugins install name@marketplace` | 해당 플러그인 이름으로 설치 창을 엽니다. |

서버의 설정 범위, 전송 방식과 인증 정보 유무는 확인 가능한 항목만 표시합니다. 목록을 열 때 프로젝트의 stdio 서버를 실행하지 않습니다. 서버 등록 상태만으로 실제 연결이나 로그인 성공을 확인할 수는 없습니다. 사용자 범위임을 확인할 수 있는 서버만 등록 해제가 가능합니다. 같은 계정의 다른 폴더에도 영향을 줄 수 있습니다.

![등록 서버의 설정 범위와 추천 MCP 목록](images/mcp-ui.png)

## 자주 쓰는 명령

| 작업 | 명령 |
| --- | --- |
| 대화 | `/new`, `/resume`, `/history`, `/projects`, `/rename`, `/split`, `/ps`, `/stop`, `/copy` |
| 계정과 모델 | `/agent`, `/accounts`, `/login`, `/model`, `/effort`, `/fast`, `/permissions`, `/usage`, `/status` |
| 코드 작업 | `/plan 목표`, `/review 검토할 부분`, `/subagent`, `/changes`, `/context`, `/mention`, `/init` |
| 봇 전용 | `/memory`, `/remember 기억할 내용` |
| 편집기 | `/terminal`, `/ports`, `/theme`, `/help` |

`/ps`는 현재 계정에서 실행 중인 대화를 엽니다. `/stop`은 현재 대화의 응답을 중지합니다. `/plan`은 권한을 읽기 전용으로 변경하고 계획 요청 초안을 작성합니다. 편집을 다시 시작하려면 `/permissions`를 확인하세요.

## 참고한 구현과 호출 규칙

명령과 스킬을 함께 검색하는 흐름은 [Orca의 명령 정의](https://github.com/stablyai/orca/blob/e256c787191113d8715d3422644f0acede31ab3b/src/shared/native-chat/input/commands/native-chat-slash-commands.ts)와 [선택기](https://github.com/stablyai/orca/blob/e256c787191113d8715d3422644f0acede31ab3b/src/renderer/src/components/native-chat/composer/pickers/use-native-chat-composer-command-picker.ts)를 참고했습니다. CLI별 문법은 [Codex 명령](https://github.com/openai/codex/blob/main/codex-rs/tui/src/slash_command.rs), [Codex 스킬](https://developers.openai.com/codex/skills/), [Claude Code 스킬](https://code.claude.com/docs/en/skills), [Antigravity 명령](https://antigravity.google/docs/slash-commands/)에서 확인할 수 있습니다.
