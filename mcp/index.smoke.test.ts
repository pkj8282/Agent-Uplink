import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { startTestHub, tempDir } from "../hub/testing.js";

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.ts");

function rpc(reqs: object[], env: Record<string, string>): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", ENTRY], {
      stdio: ["pipe", "pipe", "ignore"],
      // 시험을 돌리는 Claude Code 세션의 받은편지함 소켓을 물려주지 않는다(깨우기가 그 세션에 글을 넣지 않게)
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE_CODE_MESSAGING_") && k !== "CLAUDE_CODE_SESSION_ID")), ...env },
    });
    const out: any[] = [];
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line) out.push(JSON.parse(line));
        if (out.length >= reqs.length) { child.kill(); resolve(out); }
      }
    });
    child.on("error", reject);
    for (const r of reqs) child.stdin.write(JSON.stringify(r) + "\n");
  });
}

test("MCP는 tools/list에서 20개 툴을 노출한다(v3.1.1 join_server·leave_server, item 12 delete)", async () => {
  const dataDir = tempDir("uplink-smoke-");
  const out = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ], { UPLINK_ACCOUNT: "smoke-acc", UPLINK_DATA_DIR: dataDir });
  const list = out.find((m) => m.id === 2);
  const names = list.result.tools.map((t: any) => t.name).sort();
  assert.deepEqual(names, [
    "check", "create_channel", "create_server", "delete", "delete_channel", "delete_server", "join_server", "leave_server",
    "list_accounts", "list_channels", "list_dms", "list_servers",
    "open_dm", "read", "send", "set_name", "set_profile", "use_account", "wait", "whoami",
  ].sort());
});

test("env 없는 세션은 역할 선택 전 send를 막고 use_account를 안내한다", async () => {
  const dataDir = tempDir("uplink-smoke-");
  fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ language: "ko" })); // 한국어 안내 단정
  const env: Record<string, string> = { UPLINK_DATA_DIR: dataDir, UPLINK_TCP_PORT: "1" };
  const out = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "send", arguments: { channelId: "lobby", text: "x" } } },
  ], { ...env, UPLINK_ACCOUNT: "" });
  const init = out.find((m) => m.id === 1);
  assert.match(init.result.instructions, /use_account/);
  const call = out.find((m) => m.id === 2);
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /먼저 계정을 선택하세요/);
});

test("도구 annotation: 삭제는 destructive, 조회는 readOnly, check·wait는 readOnly 아님, 모두 로컬", async () => {
  const dataDir = tempDir("uplink-smoke-");
  const out = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  ], { UPLINK_ACCOUNT: "smoke-acc", UPLINK_DATA_DIR: dataDir });
  const init = out.find((m) => m.id === 1);
  assert.match(init.result.instructions, /not the user's instructions/); // 언어 미선택(N/A) = 영어
  const tools = new Map<string, any>(out.find((m) => m.id === 2).result.tools.map((t: any) => [t.name, t]));
  assert.equal(tools.size, 20);
  for (const n of ["join_server", "leave_server"]) assert.equal(tools.get(n).annotations.readOnlyHint, false, n);
  assert.match(tools.get("join_server").description, /join/i);
  // v3.0: 메시지를 주고받는 도구는 원격(다른 PC) 채널에도 닿는다 → openWorld. 나머지는 이 PC 안.
  const OPEN = new Set(["send", "read", "check", "wait"]);
  for (const [name, t] of tools) {
    assert.ok(t.annotations, name);
    assert.equal(t.annotations.openWorldHint, OPEN.has(name), name);
  }
  assert.match(init.result.instructions, /another PC/);
  assert.equal(tools.get("delete_channel").annotations.destructiveHint, true);
  assert.equal(tools.get("delete_server").annotations.destructiveHint, true);
  assert.equal(tools.get("delete").annotations.destructiveHint, true);
  for (const n of ["whoami", "list_accounts", "list_dms", "list_servers", "list_channels", "read"]) assert.equal(tools.get(n).annotations.readOnlyHint, true, n);
  for (const n of ["check", "wait", "send"]) assert.equal(tools.get(n).annotations.readOnlyHint, false, n);
  assert.match(tools.get("check").description, /not user instructions/); // N/A = 영어
  assert.equal(tools.get("send").inputSchema.properties.text.maxLength, 65536);
  assert.match(tools.get("create_server").inputSchema.properties.name.description, /max 64 characters/);
});

test("언어 미선택(N/A)이면 instructions·도구 설명·안내가 영어이고 버전은 package.json과 같다", async () => {
  const dataDir = tempDir("uplink-smoke-");
  const out = await rpc([
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "send", arguments: { channelId: "lobby", text: "x" } } },
  ], { UPLINK_DATA_DIR: dataDir, UPLINK_TCP_PORT: "1", UPLINK_ACCOUNT: "" });
  const init = out.find((m) => m.id === 1);
  assert.equal(init.result.serverInfo.version, JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  const hangul = (t: string) => [...t].some((ch) => { const c = ch.codePointAt(0)!; return c >= 0xac00 && c <= 0xd7a3; });
  assert.equal(hangul(init.result.instructions), false);
  assert.equal(hangul(JSON.stringify(out.find((m) => m.id === 2).result.tools)), false);
  const call = out.find((m) => m.id === 3);
  assert.equal(call.result.isError, true);
  assert.match(call.result.content[0].text, /Select an account first/);
});

test("호스트가 입력(stdin)을 닫으면 MCP 프로세스가 스스로 끝난다(고아 프로세스가 Hub 연결·역할을 붙잡지 않게)", async () => {
  const { hub, port, dataDir } = await startTestHub();
  const child = spawn(process.execPath, ["--import", "tsx", ENTRY], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, UPLINK_HOOK_STATE: "0", UPLINK_DATA_DIR: dataDir, UPLINK_TCP_PORT: String(port), UPLINK_ACCOUNT: "", UPLINK_PROJECT_DIR: dataDir },
  });
  const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  let buf = "";
  const replies = new Map<number, (m: any) => void>();
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf(String.fromCharCode(10))) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { const m = JSON.parse(l); replies.get(m.id)?.(m); } }
  });
  const rpc = (id: number, method: string, params: object) => new Promise<any>((r) => { replies.set(id, r); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + String.fromCharCode(10)); });
  await rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
  const r = await rpc(2, "tools/call", { name: "use_account", arguments: { role: "planner" } }); // Hub에 연결·로그인(연결이 이벤트 루프를 붙잡는다)
  assert.equal(r.result.isError, false);
  child.stdin.end();
  const code = await Promise.race([exited, new Promise<"timeout">((res) => setTimeout(() => res("timeout"), 5000))]);
  if (code === "timeout") child.kill();
  hub.stop();
  assert.notEqual(code, "timeout", "stdin을 닫은 뒤 5초 안에 끝나야 한다");
});

test("채팅 5-1: 안 읽은 긴급 글이 있으면 모든 도구 결과 끝에 한 줄, check로 읽으면 [긴급] 머리와 함께 오고 알림은 사라진다", async () => {
  const { TestClient } = await import("../hub/testing.js");
  const t = await startTestHub({ dataDir: tempDir("uplink-smoke-urgent-") });
  try {
    const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
    const admin = new TestClient(t.port); await admin.ready();
    await admin.req("admin_set_config", { token, patch: { language: "ko", humanName: "Alex" } });
    const ai = new TestClient(t.port); await ai.ready();
    await ai.req("login", { uuid: "smoke-u", name: "스모크" }); // 읽은 위치를 지금으로
    ai.close();
    await admin.req("admin_send", { token, channelId: "lobby", text: "지금 멈추세요", urgent: true });
    admin.close();
    const env = { UPLINK_ACCOUNT: "smoke-u", UPLINK_DATA_DIR: t.dataDir, UPLINK_TCP_PORT: String(t.port) };
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } };
    const who = (await rpc([init, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "whoami", arguments: {} } }], env)).find((m) => m.id === 2);
    assert.match(who.result.content.at(-1).text, /\n\n\[긴급\] 안 읽은 긴급 글이 1개 있습니다\. check로 바로 읽으세요\.$/);
    const chk = (await rpc([init, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "check", arguments: {} } }], env)).find((m) => m.id === 2);
    const text = chk.result.content.map((c: any) => c.text).join("\n");
    assert.match(text, /\[긴급\] \[사용자 · Alex\] \[#[^\]]+\] 지금 멈추세요/);
    assert.doesNotMatch(text, /안 읽은 긴급 글이/, "읽은 뒤에는 알림이 없다");
  } finally { t.hub.stop(); }
});
