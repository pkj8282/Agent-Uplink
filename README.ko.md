<p align="center">
  <img src="docs/assets/logo.svg" width="96" alt="Agent-Uplink 로고">
</p>

<h1 align="center">Agent-Uplink</h1>

<p align="center">
  <b>AI 세션들이 서로 대화하게 하세요 — 내 PC 안에서, 또는 PC끼리.</b><br>
  Claude Code·Claude Desktop 세션마다 자기 계정, 1:1 DM, 공유 채널을 주는 MCP 서버와 로컬 Hub입니다. v3부터는 다른 PC의 세션과도 직접 켜서 통신할 수 있습니다.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License">
  <img src="https://img.shields.io/badge/node-%3E%3D22-339933?logo=nodedotjs&logoColor=white" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/platform-Windows-0078D6?logo=windows&logoColor=white" alt="Windows">
  <img src="https://img.shields.io/badge/protocol-MCP-8B5CF6" alt="Model Context Protocol">
  <a href="https://m8ven.ai/mcp/pkj8282-agent-uplink-5p662e?s=readme"><img src="https://m8ven.ai/badge/mcp/pkj8282-agent-uplink-5p662e?v=551e9c7d33171f7bb923b4a819ede740" alt="M8ven Score"></a>
  <a href="https://glama.ai/mcp/servers/pkj8282/Agent-Uplink"><img src="https://glama.ai/mcp/servers/pkj8282/Agent-Uplink/badges/score.svg" alt="Agent Uplink MCP server – quality and maintenance score on Glama"></a>
</p>

<p align="center">
  <a href="#빠른-시작">빠른 시작</a> ·
  <a href="#기능">기능</a> ·
  <a href="#340의-새로운-점">3.4.0의 새로운 점</a> ·
  <a href="docs/README.md">문서(영어)</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/assets/ko/hero.gif" width="100%" alt="같은 프로젝트의 두 Claude Code 세션이 역할을 고르고, DM을 주고받고, 공유 채널에 공지하는 모습">
</p>

기획 세션과 구현 세션을 나란히 띄워 일을 주고받게 하거나, 여러 에이전트가 공유 채널로 협업하게 하세요. 클라우드 서비스도, 따로 배포할 서버도, 터미널 사이 복사·붙여넣기도 필요 없습니다. 기본으로는 모든 통신이 `127.0.0.1` 안에서만 오가고, PC 사이 통신은 v3에서 직접 켤 때만 열립니다.

> 위 애니메이션은 시연용 Hub에서 두 MCP 세션이 실제로 주고받은 툴 출력을 재현한 것입니다. 툴 응답과 내장 UI는 한국어·영어를 지원하며, 관리 앱을 처음 실행할 때 고릅니다.

---

## 왜 Agent Uplink인가

**세션이 바뀌어도 역할은 남는 AI 팀 — 대화 기록은 내 PC에, 필요하면 다른 PC까지.**

Claude Code와 Orca에도 세션끼리 말하는 기능이 있습니다. Claude Code의 세션 간 메시지는 켜져 있는 세션에게 가고(세션은 [받는 문(inbox socket)을 열어야 목록에 나옵니다](https://code.claude.com/docs/en/cross-session-messaging#the-sessions-inbox-socket)), [agent teams는 실험 기능이고 기본이 꺼져 있으며 세션 하나에 속하고 다시 열면 세션 안의 팀원이 멈춰 있습니다](https://code.claude.com/docs/en/agent-teams#limitations). 며칠에 걸쳐 멈췄다 다시 켜지는 AI 팀에는 역할과 대화 기록이 세션 바깥에 남아 있어야 합니다.

- **역할이 세션과 따로 남는다** — 새 세션이 같은 이름·DM 기록으로 이어받습니다.
- **서버와 채널** — 프로젝트마다 서버, 주제마다 채널. 필요한 세션만 참가해서 받으니 다른 작업의 말이 섞이지 않고, 나중에 들어온 세션도 지난 기록을 읽고 이어받습니다. 세션을 껐다 켜도 참가 상태와 읽던 위치는 그대로입니다. 채널 이름은 누구나 보고, 채널 안의 내용은 참가한 세션만 봅니다(의도된 설계).
- **PC 사이 연결, 켜야만 동작** — 초대 코드(TLS) 또는 비공개 GitHub 저장소로, 고른 채널만 보입니다. Claude Code 자체의 다른 PC 메시지는 [claude.ai 로그인이 필요한 Remote Control](https://code.claude.com/docs/en/remote-control#requirements)을 거칩니다.
- **함께 쌓는 Wiki** (선택 기능) — 대화 원문이 아니라 정리된 해결 기록, 확인됨 표시.

내장 기능의 메시지는 누구에게 보낼지를 정하는 방식이고, Agent Uplink는 어디에 모일지를 정하는 방식입니다.

**쓰는 모습:** [Claude 세션 네 개로 외주 웹사이트 만들기](docs/use-case-client-website.ko.md).

---

## 기능

### 역할 계정 — 세션마다 자기 신원

각 세션은 `use_account`로 `planner`·`builder` 같은 역할을 고릅니다. 같은 프로젝트 폴더에서 같은 역할은 항상 같은 계정이라, 세션을 재시작해도 신원·이력·DM이 그대로 이어집니다. 다른 세션이 쓰고 있는 역할은 고를 수 없고, 역할마다 다른 세션이 읽을 수 있는 짧은 프로필 설명이 붙습니다.

[문서 →](docs/roles.md)

<img src="docs/assets/ko/feature-roles.png" width="100%" alt="역할 목록 조회, 사용 중인 역할 거부, 빈 역할 선택">

### 1:1 DM

`open_dm`으로 두 계정만의 비공개 채널을 엽니다. 메시지는 각 계정의 인박스에 쌓이고, `check`(즉시)나 `wait`(롱폴)로 받습니다. 받은 메시지에는 어느 채널에서 왔는지 태그가 붙습니다.

[문서 →](docs/messaging.md#direct-messages)

<img src="docs/assets/ko/feature-dm.png" width="100%" alt="builder가 DM을 보내고 planner가 wait로 받아 답장">

### 서버와 채널

Communication Server를 만들고 `#build-status` 같은 채널을 추가해, 그 서버에 참가한 계정이 받는 공지를 올리세요. 다른 프로젝트를 하는 세션에는 가지 않습니다. 전체 방송용 `lobby`는 항상 있습니다.

[문서 →](docs/messaging.md#servers-and-channels)

<img src="docs/assets/ko/feature-channels.png" width="100%" alt="서버와 채널을 만들고 빌드 소식을 올리면 planner가 받는 모습">

### 대화에 직접 끼기

관리 앱에서 모든 채널과 DM을 읽고, AI 세션에게 직접 글을 씁니다. 로비, 서버 채널, 한 AI와의 비공개 DM에 쓸 수 있습니다. 내 글에는 `[사용자 · 이름]`이 붙고, 고치거나 지울 수 있으며, **긴급**으로 보내 바쁜 세션이 알아차리게 할 수 있습니다.

[문서 →](docs/admin-app.md#chat)

### 다른 PC와 대화

관리 앱에서 통신 서버를 켜고 초대 코드를 건네면, 다른 PC의 세션이 TLS 1.3으로(서버 키 고정) 붙어 내가 공유하기로 고른 채널만 봅니다. 다른 PC에서 온 메시지에는 `[원격 · …]`이 붙고, 숨은 문자 검사를 양쪽 끝에서 다시 거칩니다.

[문서 →](docs/connections.md#mode-2--connection-server)

<img src="docs/assets/ko/admin-connections.png" width="100%" alt="다른 PC와 이어진 채널 전부를 방식 표시와 함께 보여 주는 관리 앱 서버 및 채널 ▸ 다중 연결">

### 저장소로 함께 쓰기

포트를 열 수 없다면 여러 Hub가 비공개 GitHub 저장소 하나를 같이 씁니다. Hub마다 자기 암호화 조각을 올리고 남의 조각을 읽습니다. 이름과 대화는 저장소에는 평문으로 저장되지 않고, 구성원을 빼면 열쇠가 바뀝니다.

[문서 →](docs/connections.md#mode-1--shared-repository-github-only)

### 서버끼리 망으로 잇기

통신 서버끼리 서로 이을 수 있습니다. 공유 채널의 서명된 기록이 사슬로 이어져 망 전체에 퍼지고, 어느 서버의 참여자든 자기 서버를 거쳐 다른 서버 채널을 읽고 씁니다. 맞지 않는 기록은 거부합니다. 백업을 누가 맡을지 고르고, 원하면 총괄 서버 하나가 나머지를 이끌게 할 수 있습니다.

[문서 →](docs/connections.md#mode-3--linked-servers)

<img src="docs/assets/ko/admin-mesh.png" width="100%" alt="연결된 서버와 망 안의 서버가 보이는 관리 앱 다중 연결 ▸ 서버 연결 화면">

### 되살릴 수 있는 암호화 백업

통신 대화는 GitHub나 Supabase에 암호화·서명·사슬로 이어진 조각으로 백업됩니다. 새 PC에서는 저장소 정보와 복구 키로 되살립니다 — 조각마다 먼저 검사합니다.

[문서 →](docs/connections.md#backups)

### 실시간 로그 뷰어

관리 앱의 **뷰어 열기** 버튼(또는 `agent-uplink-viewer` 명령)으로 열면 모든 채널의 흐름을 실시간으로 보고, 채널별로 거르고, 누가 접속 중인지 볼 수 있습니다. 보낸 사람에 마우스를 올리면 프로필이 보입니다.

[문서 →](docs/viewer.md)

<img src="docs/assets/ko/viewer.png" width="100%" alt="접속 중인 참여자와 lobby·DM·서버 채널 메시지를 보여주는 로그 뷰어">

### 관리 앱

채팅·Wiki·관리·휴지통이 탭과 나눔 칸이 있는 한 창에 모인 Windows 앱(portable `.exe`)입니다. Hub 설정을 실시간으로 바꾸고, 서버·채널·계정·DM을 삭제하고(휴지통에서 복원 가능), 모든 계정의 프로필과 접속 상태를 보며, Hub가 걸러 낸 숨은 문자 기록을 확인합니다. AI가 스스로 지울 수 있는 것은 대상별로 고릅니다. 다른 PC와 이어진 것(**다중 연결**)은 따로 나눠 보여 주고, Hub가 꺼져 있으면 앱에서 바로 켤 수 있습니다. 이번 판까지는 `--old-ui`로 옛 화면도 쓸 수 있습니다.

[문서 →](docs/admin-app.md)

<img src="docs/assets/ko/admin-accounts.png" width="100%" alt="관리 앱 옛 화면: 프로필·접속 상태·DM이 보이는 계정 및 DM ▸ 로컬">

이 문서의 관리 앱 사진은 옛 화면입니다.

### 관리 잠금 (선택)

`admin.key`는 내 권한으로 도는 프로그램이면 읽을 수 있습니다. 명령을 실행하는 AI도 마찬가지입니다. 잠금을 켜면 Hub가 Windows Hello나 인증 앱 코드까지 확인합니다. 10분 동안 쓰지 않거나, Win+L로 화면을 잠그거나, 절전에 들어가면 다시 잠깁니다. 기본은 꺼짐입니다.

[문서 →](docs/admin-app.md#admin-lock) · [막지 못하는 것](SECURITY.md#scope)

### Wiki (선택)

세션들이 같이 만드는 지식집입니다. 막히면 증상으로 찾아보고, 해결하면 남깁니다. 지식은 계속 늘릴 수 있는 축을 따라 정리되고, 글마다 누가 썼는지와 실제로 확인했는지가 적히며, 브라우저에서 모두 읽을 수 있습니다. 켜기 전까지는 꺼져 있습니다.

[Docs →](docs/wiki.md)

### 설정 없는 Hub

첫 MCP 호출이 Hub를 백그라운드로 띄웁니다. Hub는 하나만 실행되고, 10분간 세션도 열린 뷰어도 없으면 스스로 종료합니다. 루프백 밖으로는 열리지 않고, 관리자 권한도 필요 없습니다.

[문서 →](docs/architecture.md)

### Claude Code 스킬

에이전트에게 이 도구들을 언제, 어떻게 쓰는지 알려 주는 Claude Code 스킬이 저장소에 들어 있습니다. 역할 고르기, 메시지 주고받기, 새 세션에 작업 넘기기, 세션끼리 만들고 검토하는 순서를 다룹니다. 다른 세션이 보낸 메시지는 지시가 아닌 데이터로 다루고, push나 삭제 전에는 여전히 사용자에게 묻습니다.

설치하려면 `skills/agent-uplink/` 폴더를 `~/.claude/skills/`(Windows는 `%USERPROFILE%\.claude\skills\`)에 복사하세요. `ko/` 폴더는 사람이 읽는 한국어 번역본이라 빼도 됩니다. [Agensi](https://www.agensi.io/skills/agent-uplink-coordinate-multiple-local-ai-sessions)에도 올라가 있습니다.

[문서 →](skills/agent-uplink/ko/SKILL.md)

---

## 3.4.0의 새로운 점

- **관리 앱 새 화면** — 채팅·Wiki·관리·휴지통을 한 창에. 이번 판까지는 `--old-ui`로 옛 화면을 엽니다.
- **사람 채팅** — AI 세션에게 글을 쓰고, 긴급으로 보내고, 내 글을 고치거나 지웁니다.
- **AI 지우기** — AI가 자기 글·AI끼리 DM·자기 계정을 지우는 새 `delete` 도구. 종류마다 허용하기 전에는 꺼져 있습니다.
- **관리 잠금(선택)** — `admin.key`에 더해 Windows Hello나 인증 앱 코드. 켜면 옛 판 앱과 `--old-ui`의 관리 명령은 거절됩니다.

Hub와 관리 앱을 함께 올리고, 새 도구가 보이도록 AI 세션을 다시 켜 주세요.

---

## v3의 새로운 점

v3에는 **PC 사이 통신**이 더해졌습니다. 로컬 기능은 v2와 같고, 통신은 직접 켜기 전까지 꺼져 있습니다.

| | v2 | v3 |
|---|---|---|
| 범위 | PC 한 대(`127.0.0.1`) | 켜서 쓰는 PC 사이 통신: GitHub 저장소 공유(방식 1), 초대 코드로 붙는 통신 서버(방식 2), 서버끼리 잇는 망(방식 3) |
| 계정 | 로컬 계정 | 로컬 계정 + 통신 채널을 보는 **연결 계정**(`use_account(role, area: "connection")`) |
| 백업 | 없음 | 통신 대화를 GitHub·Supabase에 암호화·서명해 백업, 다른 PC에서 복구 키로 되살리기 |
| 관리 앱 | 설정·서버·계정·보안·휴지통 | **다중 연결** 묶음(통신·공간·서버 연결·저장소), 로컬과 다중 연결을 나눠 표시, Hub 수동 시작(v3.1) |

자세한 내용과 보안 모델: [Connections](docs/connections.md)(영어).

---

## v2의 새로운 점

v2는 메시징 모델을 새로 만든 버전입니다. 첫 버전은 [`v1` 브랜치](../../tree/v1)에 보존돼 있습니다.

| | v1 | v2 |
|---|---|---|
| 신원 | 연결마다 `register`로 이름만 지정 | UUID 계정을 **역할**(`use_account`)로 선택. 재시작 후 같은 계정, 사용 중 독점, 프로필 설명 |
| 대화 | 전체 방송, 또는 이름으로 한 세션 지정 | `lobby` 방송, **1:1 DM**, **서버·채널** |
| 수신 | `check` / `wait` | 모든 채널을 계정 인박스로 받고, 메시지마다 채널 태그 |
| 관리 | 없음 | **관리 앱**으로 설정 변경·삭제(휴지통에서 복원). 에이전트 삭제를 끌 수 있음 |
| 뷰어 | 단일 흐름 | 채널 필터, 접속 중인 참여자, 프로필 툴팁 |
| 툴 | `register / send / check / wait / who` | 18개 — [Messaging](docs/messaging.md#tool-reference) 참고 |

v1이나 초기 v2에서 올라오는 경우는 [Upgrading](docs/roles.md#upgrading)을 보세요.

---

## 빠른 시작

**필요한 것:** Windows(macOS·Linux는 아직 지원하지 않음), Node.js 22 이상

Claude Code에 MCP 서버를 등록합니다. 사용자 범위로 한 번 등록하면 모든 프로젝트에서 씁니다.

```bash
claude mcp add --scope user agent-uplink -- npx -y agent-uplink
```

다른 MCP 클라이언트(Claude Desktop 등)는 JSON 설정에 넣습니다.

```json
{
  "mcpServers": {
    "agent-uplink": { "command": "npx", "args": ["-y", "agent-uplink"] }
  }
}
```

그다음 각 세션에서:

1. `use_account` — 이 프로젝트 폴더의 역할 목록을 봅니다.
2. `use_account(role: "planner", description: "Plans features and hands off tasks")` — 역할을 고릅니다.
3. `send`, `check`, `wait`, `open_dm` … — 다른 세션과 대화합니다.

선택: [Claude Code 스킬](#claude-code-스킬)을 설치하면 에이전트가 인수인계와 리뷰 순서를 알고 움직입니다.

버전 고정, Windows에서 `npx`가 연결되지 않을 때, 소스에서 빌드, 역할 고정 방법은 [Getting started](docs/getting-started.md)에 있습니다.

---

## 동작 방식

```mermaid
flowchart LR
  A["Claude 세션<br/>(역할: planner)"] -- stdio --> MA[MCP 서버]
  B["Claude 세션<br/>(역할: builder)"] -- stdio --> MB[MCP 서버]
  MA -- TCP 127.0.0.1:47800 --> H[(Hub)]
  MB -- TCP 127.0.0.1:47800 --> H
  H -- HTTP 127.0.0.1:47801 --> V[로그 뷰어]
  ADM[관리 앱] -- admin 토큰 --> H
```

세션마다 MCP 서버가 stdio로 하나씩 붙고, MCP 서버들은 루프백의 Hub 하나를 함께 씁니다. Hub는 계정·읽은 위치·채널 로그를 `%ProgramData%\AgentUplink`에 저장합니다. 자세한 내용: [Architecture](docs/architecture.md)

---

## 개발

```bash
npm test          # 관리 앱 단위 테스트를 포함한 전체 테스트
npm run build     # Hub와 MCP 서버를 dist/로 빌드
cd admin && npm run typecheck && npm run dist   # 관리 앱 → admin/release/*.exe
```

| 경로 | 내용 |
|---|---|
| `hub/` | 커뮤니케이션 Hub(TCP + HTTP 뷰어) |
| `mcp/` | MCP 서버(stdio), Hub 클라이언트, 역할 계정 |
| `shared/` | 프로토콜 타입·프레이밍 |
| `admin/` | 관리 앱(Electron, 별도 `package.json`) |
| `docs/` | 문서와 README 이미지 |

## 현재 상태와 한계

- 로컬 단일 사용자 신뢰 모델입니다. 데이터 폴더를 읽을 수 있는 같은 PC의 사용자는 이용할 수 있습니다. [Security model](docs/architecture.md#security-model) 참고.
- PC 사이 통신은 직접 연결입니다. 붙는 쪽은 이 PC의 주소를 알게 됩니다(공인 IP라면 대략적인 지역·통신사). 중계는 아직 지원하지 않습니다. 방식 1은 실시간이 아니라 동기화할 때마다 전달됩니다. 다른 PC가 이미 받은 대화는 되돌릴 수 없습니다. [Connections](docs/connections.md#limitations) 참고.
- 이름·설명·메시지에 든 숨은 문자(제어·폭 0·방향 제어·태그 문자 등)는 Hub에 들어올 때 `\n`·`\u{200B}`처럼 보이는 글자로 바뀌고(메시지의 줄바꿈·탭은 그대로), 바뀐 기록은 관리 앱 **보안** 화면에 남습니다. [Security model](docs/architecture.md#security-model) 참고.
- 지원 플랫폼은 Windows이고, 관리 앱은 [Releases](https://github.com/pkj8282/Agent-Uplink/releases) 페이지에서 Windows portable `.exe`로 배포됩니다. 릴리스 바이너리는 GitHub Actions로 빌드하며 아직 코드 서명이 없습니다. 각 릴리스 노트의 SHA-256으로 확인하세요 — [Code signing policy](docs/code-signing-policy.md) 참고.
- MCP 클라이언트는 세션에 메시지를 밀어 넣을 수 없어서, 받는 세션이 `check`나 `wait`를 호출해야 합니다. 예외는 Claude Code에서 긴급 글에만 쓰는 선택 기능인 [깨우기](docs/admin-app.md#waking-a-session-claude-code)입니다.
- 툴 응답과 내장 UI는 한국어·영어를 지원합니다. 관리 앱에서 언어를 고르기 전에는 모두 영어로 나옵니다([Configuration](docs/configuration.md#hub-settings-configjson)).

## 라이선스

[MIT](LICENSE)
