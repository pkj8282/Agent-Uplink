// 채팅 5-3단계: 훅 플러그인의 판단. 상태 파일만 읽고, 오래됐거나 없으면 조용히, 같은 수는 1분에 한 번.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tempDir } from "../../hub/testing.js";
// @ts-expect-error — 플러그인은 따로 배포되는 JS 파일이다
import { decide, output, STALE_MS, REPEAT_MS } from "./hooks/urgent-hook.mjs";

const SID = "11111111-2222-4333-8444-555555555555";
const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "hooks", "urgent-hook.mjs");
const put = (dir: string, o: object) => fs.writeFileSync(path.join(dir, `${SID}.json`), JSON.stringify(o));

test("decide: 상태 파일이 없거나 오래됐거나 0이면 아무것도 안 알린다", () => {
  const dir = tempDir("uplink-hook-");
  const now = 10_000_000;
  assert.equal(decide({ session_id: SID, tool_name: "Bash" }, dir, now), null, "파일 없음");
  put(dir, { v: 1, count: 2, lang: "ko", updatedAt: now - STALE_MS - 1 });
  assert.equal(decide({ session_id: SID, tool_name: "Bash" }, dir, now), null, "오래됨");
  put(dir, { v: 1, count: 0, lang: "ko", updatedAt: now });
  assert.equal(decide({ session_id: SID, tool_name: "Bash" }, dir, now), null, "0");
  put(dir, { v: 1, count: 2, lang: "ko", updatedAt: now });
  assert.equal(decide({ session_id: "../x", tool_name: "Bash" }, dir, now), null, "세션 번호 형식");
  assert.equal(decide({ session_id: SID, tool_name: "mcp__agent-uplink__check" }, dir, now), null, "Agent-Uplink 도구는 스스로 알림");
});

test("decide: 있으면 한 줄, 같은 수는 1분에 한 번, 수가 바뀌면 바로 다시", () => {
  const dir = tempDir("uplink-hook-");
  let now = 20_000_000;
  put(dir, { v: 1, count: 2, lang: "ko", updatedAt: now });
  assert.match(decide({ session_id: SID, tool_name: "Bash" }, dir, now), /^\[Agent-Uplink 긴급\] 이 PC의 사람이 보낸 안 읽은 긴급 글이 2개 있습니다/);
  now += 5000; put(dir, { v: 1, count: 2, lang: "ko", updatedAt: now });
  assert.equal(decide({ session_id: SID, tool_name: "Edit" }, dir, now), null, "1분 안 같은 수");
  put(dir, { v: 1, count: 3, lang: "en", updatedAt: now });
  assert.match(decide({ session_id: SID, tool_name: "Edit" }, dir, now), /^\[Agent-Uplink URGENT\] You have 3 unread/);
  now += REPEAT_MS + 1; put(dir, { v: 1, count: 3, lang: "en", updatedAt: now });
  assert.ok(decide({ session_id: SID, tool_name: "Read" }, dir, now), "1분 지나면 다시");
  put(dir, { v: 1, count: 0, lang: "en", updatedAt: now });
  decide({ session_id: SID, tool_name: "Read" }, dir, now);
  assert.equal(fs.existsSync(path.join(dir, `${SID}.seen.json`)), false, "0이 되면 기억을 지운다");
  assert.deepEqual(JSON.parse(output("x")), { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "x" } });
});

test("훅 실행: 깨진 입력·빈 입력에도 종료 코드 0, 출력 없음(도구를 막지 않는다)", () => {
  for (const input of ["", "{not json", JSON.stringify({ session_id: SID, tool_name: "Bash" })]) {
    const r = spawnSync(process.execPath, [HOOK], { input, encoding: "utf8", timeout: 10_000 });
    assert.equal(r.status, 0, input);
  }
});

test("플러그인 파일: 매니페스트·훅 설정·마켓 목록이 서로 맞는다", () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const plugin = JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8"));
  const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8"));
  const market = JSON.parse(fs.readFileSync(path.join(root, "..", "..", ".claude-plugin", "marketplace.json"), "utf8"));
  assert.equal(plugin.name, "agent-uplink-urgent");
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, "./plugins/agent-uplink-urgent");
  const cmd = hooks.hooks.PostToolUse[0].hooks[0];
  assert.equal(cmd.command, 'node "${CLAUDE_PLUGIN_ROOT}/hooks/urgent-hook.mjs"');
  assert.ok(cmd.timeout <= 10, "도구마다 도니 짧게");
});
