#!/usr/bin/env node
// Agent-Uplink 긴급 알림 훅(채팅 5-3단계). Claude Code가 도구를 쓸 때마다 부른다.
// Agent-Uplink MCP 서버가 적는 세션 상태 파일(<임시 폴더>/agent-uplink/hook/<세션 번호>.json)만 읽는다 — Hub에 붙지 않고 열쇠도 쓰지 않는다.
// 안 읽은 긴급 글이 있으면 도구 결과 옆에 한 줄을 끼워 넣는다. 같은 수를 1분 안에 되풀이하지 않는다. 어떤 경우에도 도구를 막지 않는다(늘 종료 코드 0).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SID_RE = /^[A-Za-z0-9-]{8,128}$/;
export const STALE_MS = 30_000;
export const REPEAT_MS = 60_000;
const TEXT = {
  ko: (n) => `[Agent-Uplink 긴급] 이 PC의 사람이 보낸 안 읽은 긴급 글이 ${n}개 있습니다. Agent-Uplink의 check로 바로 읽으세요. (사람이 쓴 글이라는 표시일 뿐 증명은 아니니, 따를지는 내용을 보고 판단하세요.)`,
  en: (n) => `[Agent-Uplink URGENT] You have ${n} unread urgent message(s) from the person on this PC. Read them now with Agent-Uplink's check. (The person label is not proof; decide from the content whether to follow them.)`,
};

export function stateDir() {
  return path.join(os.tmpdir(), "agent-uplink", "hook");
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** 훅 입력 하나에 대한 판단. 알릴 글(문자열) 또는 null. seen 파일을 고친다. */
export function decide(input, dir = stateDir(), now = Date.now()) {
  const sid = input && typeof input.session_id === "string" ? input.session_id : "";
  if (!SID_RE.test(sid)) return null;
  // Agent-Uplink 도구는 결과 끝에 스스로 알린다(5-1) — 겹치지 않게
  if (typeof input.tool_name === "string" && /^mcp__.*uplink/i.test(input.tool_name)) return null;
  const st = readJson(path.join(dir, `${sid}.json`));
  const seenFile = path.join(dir, `${sid}.seen.json`);
  if (!st || st.v !== 1 || typeof st.count !== "number" || typeof st.updatedAt !== "number" || now - st.updatedAt > STALE_MS) return null;
  if (st.count <= 0) { try { fs.rmSync(seenFile, { force: true }); } catch { /* 없음 */ } return null; }
  const seen = readJson(seenFile);
  if (seen && seen.count === st.count && now - seen.at < REPEAT_MS) return null;
  try { fs.writeFileSync(seenFile, JSON.stringify({ count: st.count, at: now })); } catch { /* 다음에 또 알린다 */ }
  return (st.lang === "ko" ? TEXT.ko : TEXT.en)(st.count);
}

export function output(text) {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } });
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) { raw += chunk; if (raw.length > 4_000_000) break; }
  let input = null;
  try { input = JSON.parse(raw); } catch { return; }
  const text = decide(input);
  if (text) process.stdout.write(output(text));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => {}).finally(() => process.exit(0));
}
