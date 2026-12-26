// 채팅 5-3단계: 훅 플러그인이 읽는 세션 상태 파일. MCP가 자기 Claude Code 세션의 안 읽은 긴급 글 수를 적는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "../hub/testing.js";
import { hookStateFile, HookStateWriter } from "./hookState.js";

const SID = "db9c387d-5807-4294-a6c8-5e6de4e282b9";

test("hookStateFile: 세션 번호 형식이 맞을 때만, 끄기(UPLINK_HOOK_STATE=0)", () => {
  const dir = tempDir("uplink-hookstate-");
  assert.equal(hookStateFile({ CLAUDE_CODE_SESSION_ID: SID }, dir), path.join(dir, `${SID}.json`));
  assert.equal(hookStateFile({}, dir), null);
  assert.equal(hookStateFile({ CLAUDE_CODE_SESSION_ID: "../../x" }, dir), null);
  assert.equal(hookStateFile({ CLAUDE_CODE_SESSION_ID: SID, UPLINK_HOOK_STATE: "0" }, dir), null);
});

test("HookStateWriter: 수와 언어·시각을 적고, 바뀌었거나 10초가 지났을 때만 다시 쓴다. 못 세면 파일을 지운다", async () => {
  const dir = tempDir("uplink-hookstate-");
  const file = path.join(dir, `${SID}.json`);
  let n = 2; let now = 1_000_000; let fail = false;
  const w = new HookStateWriter({ file, count: async () => { if (fail) throw new Error("hub down"); return n; }, lang: () => "ko", now: () => now });
  await w.tick();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 1, count: 2, lang: "ko", updatedAt: 1_000_000 });
  now += 3000; await w.tick();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).updatedAt, 1_000_000, "같고 10초 안이면 다시 안 씀");
  now += 8000; await w.tick();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).updatedAt, 1_011_000, "10초가 지나면 살아 있다는 표시로 다시");
  n = 0; now += 1000; await w.tick();
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).count, 0, "바뀌면 바로");
  fail = true; await w.tick();
  assert.equal(fs.existsSync(file), false, "모르면 지운다(훅이 옛 수를 알리지 않게)");
  fail = false; await w.tick();
  fs.writeFileSync(path.join(dir, `${SID}.seen.json`), "{}");
  w.stop();
  assert.equal(fs.existsSync(file), false, "멈추면 지운다");
  assert.equal(fs.existsSync(path.join(dir, `${SID}.seen.json`)), false, "훅의 기록도 지운다");
});
