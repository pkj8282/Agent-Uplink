# agent-uplink-urgent (Claude Code plugin)

After every tool call, tells Claude when this session has **unread urgent messages** from the person on this PC in Agent-Uplink.
Agent-Uplink already adds this notice to the end of its own tool results; this plugin adds it after *other* tools too (Bash, Edit, Read …), so an agent busy with other work still notices.

- Reads only a small state file that the Agent-Uplink MCP server writes for its own Claude Code session: `<temp>/agent-uplink/hook/<session id>.json` (count, language, time — no message text).
- Does not connect to the Hub and does not read any key. If the file is missing or older than 30 seconds, it stays silent.
- Repeats the same count at most once a minute. Never blocks a tool (always exits 0).
- Nothing is written to your settings files: you install and remove it with `/plugin`.

## Install

```
/plugin marketplace add pkj8282/Agent-Uplink
/plugin install agent-uplink-urgent@agent-uplink
```

From a local clone: `/plugin marketplace add ./path/to/Agent-Uplink`. Remove with `/plugin uninstall agent-uplink-urgent@agent-uplink`.

Turn the state file off on the MCP side with `UPLINK_HOOK_STATE=0` in the MCP server's environment.

---

## 한국어

도구를 쓸 때마다, 이 PC의 사람이 Agent-Uplink로 보낸 **안 읽은 긴급 글**이 있으면 Claude에게 한 줄로 알립니다.
Agent-Uplink 도구는 이미 결과 끝에 알리고, 이 플러그인은 Bash·Edit 같은 다른 도구 뒤에도 알려서 다른 일을 하던 AI도 알아차리게 합니다.

- Agent-Uplink MCP 서버가 자기 세션용으로 적는 작은 상태 파일만 읽습니다(수·언어·시각, 글 내용 없음).
- Hub에 붙지 않고 열쇠도 읽지 않습니다. 파일이 없거나 30초보다 오래되면 조용합니다.
- 같은 수는 1분에 한 번만 알립니다. 도구를 막지 않습니다.
- 설정 파일에 아무것도 쓰지 않습니다. `/plugin`으로 직접 설치하고 지웁니다.
