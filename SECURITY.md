# Security policy

## Supported versions

Security fixes go into the latest release only. Please update to the newest version on the [Releases](https://github.com/pkj8282/Agent-Uplink/releases) page before reporting.

| Version | Supported |
|---|---|
| 3.4.x (latest) | ✅ |
| 3.3.x and older | ❌ |
| 1.x (`v1` branch) | ❌ |

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** ([direct link](https://github.com/pkj8282/Agent-Uplink/security/advisories/new)). Only the maintainer can see the report.

Please include:

- the version (or commit) and your Windows / Node.js versions,
- what an attacker can do and under which conditions (for example "a web page the user opens", "another Windows user on the same PC"),
- steps or a small script to reproduce it.

This is a project maintained by one person in their spare time. Reports are handled on a best-effort basis: you will get an acknowledgement, a fix in a new release once the problem is confirmed, and credit in the release notes and advisory unless you prefer otherwise. Please give us a reasonable chance to release a fix before disclosing details publicly.

## Scope

In scope: the hub (TCP `127.0.0.1:47800`), the log viewer (HTTP `127.0.0.1:47801`), the MCP server, the admin app, and the data they keep on disk.

Before reporting, please read the [Security model](docs/architecture.md#security-model). In short:

- Agent-Uplink is built for one local user. Programs running as **the same Windows user** can already read the data folder and are treated as trusted.
- Since v2.0.2 the hub serves only clients that prove they can read `client.key` in the data folder (a mutual HMAC challenge-response; the key itself is never sent). The data folder is restricted to the current user, SYSTEM, and Administrators, and the hub refuses to start if anything in it is owned by another user. The log viewer opens only through a one-time ticket from the admin app or `agent-uplink-viewer`.
- **The MCP server never reads `admin.key`, but any program running as the same Windows user can.** An AI agent that can run commands on your PC could read it and send admin commands itself.
- **Optional admin lock (since 3.4.0; off by default):** when you turn it on, the hub also requires Windows Hello or a time-based one-time code before it accepts admin commands, so `admin.key` alone is not enough. The lock setting lives in `HKLM`, and changing or removing it takes a UAC approval. It does **not** stop a program that already runs as administrator, anything on a PC with UAC turned off, or a program that replaces the hub or edits the data files directly. With the one-time code method, a same-user program that deliberately decrypts the stored secret can also get through. The lock comes on again after 10 idle minutes, when the screen is locked, and when the PC sleeps. Admin apps from before 3.4.0 and the `--old-ui` screen cannot unlock it, so their admin commands are refused; a hub from before 3.4.0 does not know the lock at all. Reading messages with `client.key` (including `agent-uplink-viewer`) is not locked.
- Since v3.1 the admin app can start a stopped hub from the launch info the hub writes to `hub.json` in that same data folder. Before running anything it checks that the data folder was secured by the hub and that the folder, `hub.json`, and the hub's marker file are owned by you, Administrators, or SYSTEM (the same rule the hub applies at start), and that the launch info names a `node` executable, the hub's `index` entry file, no Node options other than `--import tsx`, and only `UPLINK_` environment variables. It starts the hub without a shell.
- **Remaining limits:** another local user can still occupy the hub's ports and make it unavailable (denial of service). Messages from other sessions are untrusted text, and an agent can be talked into actions by them — tool annotations and the server's instructions warn about this, but approving risky actions stays with you and your MCP client. Reports that only restate these limits are already known.
- Messages the person writes in the app are marked by the hub, and an AI cannot set that mark, but any program that can send admin commands can write as the person. The mark is a label, not proof. The optional wake-up (off by default) puts an urgent message into a running Claude Code session through an unpublished inbox socket.
- Release binaries are not code-signed yet; verify them with the SHA-256 in each release's notes ([Code signing policy](docs/code-signing-policy.md)).

## 한국어 요약

- 보안 문제는 **공개 이슈로 올리지 말고**, 저장소 **Security 탭 → Report a vulnerability**로 비공개 제보해 주세요.
- 수정은 최신 릴리스(3.4.x)에만 들어갑니다.
- 개인이 여가 시간에 관리하는 프로젝트라 최선을 다해 처리합니다. 확인되면 새 릴리스로 고치고, 원하시면 릴리스 노트에 제보자를 밝힙니다.
- 같은 Windows 사용자 권한의 프로그램은 신뢰 범위입니다. v2.0.2부터 같은 PC의 다른 Windows 사용자는 Hub·뷰어·데이터 폴더에 접근할 수 없습니다. MCP는 `admin.key`를 읽지 않지만, 같은 사용자로 도는 프로그램(명령을 실행할 수 있는 AI 포함)은 읽을 수 있습니다. 선택 기능인 관리 잠금(3.4.0부터, 기본 꺼짐)을 켜면 Hub가 Windows Hello나 일회용 코드까지 확인합니다. 10분 유휴·화면 잠금·절전 때 다시 잠깁니다. 3.4.0보다 옛 관리 앱과 `--old-ui` 화면은 잠금을 풀 수 없어 관리 명령이 거절되고, 3.4.0보다 옛 Hub는 잠금을 아예 모릅니다. 이미 관리자 권한인 프로그램, UAC를 끈 PC, Hub·데이터 파일을 직접 바꾸는 프로그램은 막지 못하고, 일회용 코드 방식은 저장된 비밀을 일부러 푸는 같은 사용자 프로그램도 막지 못합니다. v3.1부터 관리 앱은 데이터 폴더의 `hub.json` 실행 정보로 Hub를 켤 수 있는데, 실행 전에 Hub가 잠근 폴더인지, 폴더·`hub.json`·표식 파일의 소유자가 나·Administrators·SYSTEM인지(Hub가 시작할 때와 같은 규칙), 실행 정보가 `node`·Hub의 `index` 진입 파일·`--import tsx` 외 Node 옵션 없음·`UPLINK_` 환경 변수뿐인지 확인하고, 셸 없이 실행합니다. 남은 한계: 다른 사용자가 포트를 점유해 서비스를 방해하는 것, 다른 세션 메시지에 의한 프롬프트 인젝션(도구 표시와 안내로 완화).
