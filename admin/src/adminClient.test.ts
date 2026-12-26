import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Raw, tempDir } from "../../hub/testing.js";
import { hubProof } from "../../shared/auth.js";
import { encodeFrame, FrameDecoder } from "./framing.js";
import { AdminClient, HubNotRunningError, hubDownMessage, opTimeoutMs, resolveAdminTarget, toResult } from "./adminClient.js";
import { hasHangul } from "../../hub/testing.js";

/** 데이터 폴더(언어 기본 ko — 기존 한국어 안내 단정을 유지한다). */
function tmp(language: "ko" | "en" = "ko"): string {
  const d = tempDir("uplink-admin-");
  fs.writeFileSync(path.join(d, "config.json"), JSON.stringify({ language }));
  return d;
}

async function startHub(dataDir?: string) {
  const t = await startTestHub({ dataDir, http: true });
  const client = new AdminClient({ port: t.port, keyPath: path.join(t.dataDir, "admin.key"), clientKeyPath: path.join(t.dataDir, "client.key"), timeoutMs: 2000 });
  return { ...t, client };
}

async function seed(port: number) {
  const a = new Raw(port); await a.ready(); await a.req("login", { uuid: "u1", name: "A" });
  const b = new Raw(port); await b.ready(); await b.req("login", { uuid: "u2", name: "B" });
  const srv = await a.req("create_server", { name: "S" });
  const ch = await a.req("create_channel", { serverId: srv.serverId, name: "c1" });
  const dm = await a.req("open_dm", { peer: "u2" });
  return { a, b, serverId: srv.serverId as string, channelId: ch.channelId as string, dmId: dm.channelId as string };
}

/** 지금 비어 있는(아무도 listen하지 않는) 포트. */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

test("resolveAdminTarget은 Hub와 같은 env 규칙을 따른다", () => {
  assert.deepEqual(resolveAdminTarget({ PROGRAMDATA: "C:\\PD" }), {
    port: 47800,
    keyPath: path.join("C:\\PD", "AgentUplink", "admin.key"),
    clientKeyPath: path.join("C:\\PD", "AgentUplink", "client.key"),
    dataDir: path.join("C:\\PD", "AgentUplink"),
  });
  assert.deepEqual(resolveAdminTarget({ PROGRAMDATA: "C:\\PD", UPLINK_DATA_DIR: "D:\\data", UPLINK_TCP_PORT: "47900" }), {
    port: 47900,
    keyPath: path.join("D:\\data", "admin.key"),
    clientKeyPath: path.join("D:\\data", "client.key"),
    dataDir: "D:\\data",
  });
});

test("snapshot은 config·서버·계정·DM을 반환한다", async () => {
  const { hub, port, client } = await startHub();
  const s = await seed(port);
  const snap = await client.snapshot();
  assert.equal(snap.config.maxChannelsPerServer, 30);
  assert.equal(snap.servers.length, 1);
  assert.equal(snap.servers[0].id, s.serverId);
  assert.deepEqual(snap.servers[0].channels.map((c) => c.name), ["c1"]);
  assert.deepEqual(snap.accounts.map((a) => a.name).sort(), ["A", "B"]);
  assert.equal(snap.dms.length, 1);
  assert.deepEqual([...snap.dms[0].members].sort(), ["u1", "u2"]);
  s.a.close(); s.b.close(); hub.stop();
});

test("setConfig는 저장된 config를 반환하고, 잘못된 값은 Hub 메시지로 거부하며 기존 값을 유지한다", async () => {
  const { hub, client } = await startHub();
  const cfg = await client.setConfig({ maxChannelsPerServer: 5, allowDevDelete: false });
  assert.equal(cfg.maxChannelsPerServer, 5);
  assert.equal(cfg.allowDevDelete, false);
  await assert.rejects(client.setConfig({ inboxMaxBatch: 0 }), /inboxMaxBatch/);
  assert.equal((await client.snapshot()).config.maxChannelsPerServer, 5); // 유지
  hub.stop();
});

test("delete*는 대상을 제거하고, 없는 대상은 명확히 거부한다", async () => {
  const { hub, port, client } = await startHub();
  const s = await seed(port);
  await client.deleteChannel(s.channelId);
  assert.deepEqual((await client.snapshot()).servers[0].channels, []);
  await client.deleteServer(s.serverId);
  assert.equal((await client.snapshot()).servers.length, 0);
  await client.deleteAccount("u1");
  const snap = await client.snapshot();
  assert.deepEqual(snap.accounts.map((a) => a.uuid), ["u2"]);
  assert.equal(snap.dms.length, 0);
  await assert.rejects(client.deleteChannel("nope"), /없습니다/);
  await assert.rejects(client.deleteServer("nope"), /없습니다/);
  await assert.rejects(client.deleteAccount("nope"), /없습니다/);
  s.a.close(); s.b.close(); hub.stop();
});

test("Hub 미실행(접속 거부)과 사용 중 Hub 종료는 HubNotRunningError → toResult hubDown:true", async () => {
  const port = await closedPort();
  const dead = new AdminClient({ port, keyPath: path.join(tmp(), "admin.key"), timeoutMs: 2000 });
  await assert.rejects(dead.snapshot(), (e: unknown) => e instanceof HubNotRunningError && (e as Error).message === hubDownMessage("ko"));
  assert.deepEqual(await toResult(() => dead.snapshot()), { ok: false, error: hubDownMessage("ko"), hubDown: true });

  const { hub, client } = await startHub();
  await client.snapshot(); // 정상
  hub.stop(); // 앱 사용 중 Hub 종료
  await assert.rejects(client.snapshot(), HubNotRunningError);
});

test("admin.key 없음/빈 파일/불일치는 크래시 없이 명확한 에러", async () => {
  const { hub, port, dataDir } = await startHub();
  const clientKeyPath = path.join(dataDir, "client.key"); // 인증은 통과시키고 admin.key 문제만 본다
  const missing = new AdminClient({ port, clientKeyPath, keyPath: path.join(tmp(), "admin.key"), timeoutMs: 2000 });
  await assert.rejects(missing.snapshot(), /admin\.key/);
  await assert.rejects(missing.snapshot(), /관리 기능이 있는 버전/);

  const emptyKey = path.join(tmp(), "admin.key");
  fs.writeFileSync(emptyKey, "  \n");
  await assert.rejects(new AdminClient({ port, clientKeyPath, keyPath: emptyKey, timeoutMs: 2000 }).snapshot(), /admin\.key/);

  const wrongKey = path.join(tmp(), "admin.key");
  fs.writeFileSync(wrongKey, "f".repeat(64));
  const r = await toResult(() => new AdminClient({ port, clientKeyPath, keyPath: wrongKey, timeoutMs: 2000 }).snapshot());
  assert.deepEqual(r, { ok: false, error: "admin 인증 실패", hubDown: false, code: "admin_auth_failed" });

  // 키 파일의 앞뒤 공백/개행은 무시한다
  const padded = path.join(tmp(), "admin.key");
  fs.writeFileSync(padded, `\n${fs.readFileSync(path.join(dataDir, "admin.key"), "utf8").trim()}\r\n`);
  assert.equal((await new AdminClient({ port, clientKeyPath, keyPath: padded, timeoutMs: 2000 }).snapshot()).servers.length, 0);
  hub.stop();
});

test("무응답 서버(포트 점유)는 무한 대기 없이 타임아웃 에러", async () => {
  const socks = new Set<net.Socket>();
  const silent = net.createServer((s) => { socks.add(s); }); // 받기만 하고 응답 안 함
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
  const port = (silent.address() as net.AddressInfo).port;
  const c = new AdminClient({ port, keyPath: path.join(tmp(), "admin.key"), timeoutMs: 300, helloTimeoutMs: 300 });
  const t0 = Date.now();
  await assert.rejects(c.snapshot(), /응답하지 않습니다/);
  assert.ok(Date.now() - t0 < 3000);
  for (const s of socks) s.destroy();
  silent.close();
});

test("다른 프로토콜 서버(magic 불일치)는 Agent-Uplink Hub가 아니라고 거부", async () => {
  const socks = new Set<net.Socket>();
  const other = net.createServer((s) => {
    socks.add(s);
    const dec = new FrameDecoder();
    s.on("data", (d) => dec.push(d, (req: any) => s.write(encodeFrame({ ok: true, id: req.id, magic: "other", version: 1 }))));
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", () => r()));
  const port = (other.address() as net.AddressInfo).port;
  const c = new AdminClient({ port, keyPath: path.join(tmp(), "admin.key"), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /Agent-Uplink Hub가 아닙니다/);
  for (const s of socks) s.destroy();
  other.close();
});

test("toResult는 성공은 data로, 일반 에러는 hubDown:false로 감싼다", async () => {
  assert.deepEqual(await toResult(async () => 42), { ok: true, data: 42 });
  assert.deepEqual(await toResult(async () => { throw new Error("x"); }), { ok: false, error: "x", hubDown: false });
  // 동기 throw도 잡는다(IPC 인자 검증용)
  assert.deepEqual(await toResult(() => { throw new Error("y"); }), { ok: false, error: "y", hubDown: false });
});

/** 요청 프레임마다 onFrame을 부르는 가짜 서버(소켓 추적·정리). */
async function fakeServer(onFrame: (req: any, sock: net.Socket) => void, onConnect?: (sock: net.Socket) => void, seen?: Buffer[]) {
  const socks = new Set<net.Socket>();
  const srv = net.createServer((s) => {
    socks.add(s);
    s.on("error", () => { /* 무시 */ });
    if (onConnect) { onConnect(s); return; }
    const dec = new FrameDecoder();
    s.on("data", (d) => { seen?.push(d); dec.push(d, (req: any) => onFrame(req, s)); });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  return {
    port: (srv.address() as net.AddressInfo).port,
    close: () => { for (const s of socks) s.destroy(); srv.close(); },
  };
}

/** 가짜 Hub용 데이터 폴더: admin.key와 테스트 client.key를 같은 폴더에 둔다(clientKeyPath 기본값 = 같은 폴더). */
const FAKE_CLIENT_KEY = "c".repeat(64);
const FAKE_NONCE = "1".repeat(64);
function keyFile(): string {
  const d = tmp();
  fs.writeFileSync(path.join(d, "client.key"), FAKE_CLIENT_KEY);
  const p = path.join(d, "admin.key");
  fs.writeFileSync(p, "a".repeat(64));
  return p;
}

/** 같은 사용자의 Hub처럼 v3 hello·auth에 답한다(op 단계 동작을 시험하기 위해). 처리했으면 true. */
function answerHandshake(req: any, s: net.Socket): boolean {
  if (req.op === "hello") { s.write(encodeFrame({ ok: true, id: req.id, magic: "agent-uplink", version: 3, nonce: FAKE_NONCE })); return true; }
  if (req.op === "auth") { s.write(encodeFrame({ ok: true, id: req.id, proof: hubProof(FAKE_CLIENT_KEY, FAKE_NONCE, req.nonce) })); return true; }
  return false;
}

test("요청 도중 Hub가 끊기면 적용 여부 확인 안내", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    else s.destroy();
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.deleteServer("s1"), /새로고침으로 확인/);
  f.close();
});

test("접속 직후 끊는 프로그램은 Hub가 아닐 수 있다고 안내", async () => {
  const f = await fakeServer(() => {}, (s) => s.destroy());
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /응답 없이 연결을 끊었습니다/);
  f.close();
});

test("hello 단계 끊김 문구는 종료 중인 Hub 가능성과 새로고침을 안내한다", async () => {
  const f = await fakeServer(() => {}, (s) => s.destroy());
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /Hub가 종료 중이거나 Agent-Uplink Hub가 아닐 수 있습니다\. 잠시 후 새로고침하세요\./);
  f.close();
});

test("op 단계 응답 시간 초과는 '이미 처리됐을 수 있음·새로고침' 안내를 붙인다", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    // op에는 응답하지 않는다
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 300 });
  await assert.rejects(c.deleteChannel("x"), /이미 처리됐을 수 있습니다.*새로고침/);
  f.close();
});

test("구버전 Hub(스냅샷에 trash 없음)면 snapshot.trash는 undefined", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    else s.write(encodeFrame({ ok: true, id: req.id, config: { maxChannelsPerServer: 30, allowDevDelete: false, inboxMaxBatch: 200 }, snapshotServers: [], snapshotAccounts: [], snapshotDms: [] }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 1000 });
  assert.equal((await c.snapshot()).trash, undefined);
  f.close();
});

test("휴지통: snapshot에 trash가 오고, restoreTrash의 name_conflict는 code·conflicts로 전달된다", async () => {
  const { hub, port, client } = await startHub();
  const a = new Raw(port); await a.ready(); await a.req("login", { uuid: "u1", name: "A" });
  const srv = (await a.req("create_server", { name: "S" })).serverId;
  const ch = (await a.req("create_channel", { serverId: srv, name: "c" })).channelId!;
  await client.deleteChannel(ch);
  await a.req("create_channel", { serverId: srv, name: "c" });
  const snap = await client.snapshot();
  assert.equal(snap.trash!.length, 1);
  const r = await toResult(() => client.restoreTrash(snap.trash![0].id, false));
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.code, "name_conflict");
    assert.deepEqual(r.conflicts, [{ kind: "channel", name: "c", to: "c (2)" }]);
  }
  const ok = await client.restoreTrash(snap.trash![0].id, true);
  assert.deepEqual(ok.renamed, [{ kind: "channel", from: "c", to: "c (2)" }]);
  assert.deepEqual(await client.emptyTrash(), { removed: 0 });
  a.close(); hub.stop();
});

test("버전만 다른 Hub는 버전 불일치로 안내", async () => {
  const f = await fakeServer((req, s) => s.write(encodeFrame({ ok: true, id: req.id, magic: "agent-uplink", version: 4 })));
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /버전\(v4\)이 관리 도구\(v3\)와 맞지 않습니다/);
  f.close();
});

test("v2 Hub에는 재시작 안내", async () => {
  const f = await fakeServer((req, s) => s.write(encodeFrame({ ok: true, id: req.id, magic: "agent-uplink", version: 2 })));
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /구버전\(v2\.0\.1 이하\)/);
  f.close();
});

test("가짜 Hub(증명 위조)에는 admin 토큰을 보내지 않는다", async () => {
  const seen: Buffer[] = [];
  const f = await fakeServer((req, s) => s.write(encodeFrame(req.op === "hello"
    ? { ok: true, id: req.id, magic: "agent-uplink", version: 3, nonce: "d".repeat(64) }
    : { ok: true, id: req.id, proof: "e".repeat(64) })), undefined, seen);
  const keyPath = keyFile();
  fs.writeFileSync(keyPath, "secret-admin-token");
  const c = new AdminClient({ port: f.port, keyPath, timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /이 Windows 사용자의 Hub가 아닙니다/);
  assert.equal(Buffer.concat(seen).toString("utf8").includes("secret-admin-token"), false);
  f.close();
});

test("보안 준비 실패한 Hub의 사유를 그대로 보여준다", async () => {
  const f = await fakeServer((req, s) => s.write(encodeFrame({ ok: false, id: req.id, code: "secure_setup_failed", error: "다른 사용자가 만든 항목" })));
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /Hub를 시작할 수 없습니다: 다른 사용자가 만든 항목/);
  f.close();
});

test("viewerTicket은 열 수 있는 뷰어 URL을 준다", async () => {
  const { hub, client } = await startHub();
  try {
    const url = await client.viewerTicket();
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/#t=[0-9a-f]{64}$/);
    await client.setConfig({ wiki: true });
    assert.match(await client.viewerTicket("wiki"), /^http:\/\/127\.0\.0\.1:\d+\/#t=[0-9a-f]{64}\/w$/);
  } finally { hub.stop(); }
});

test("구버전 Hub(admin op 없음)는 재배포 안내", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    else s.write(encodeFrame({ ok: false, id: req.id, error: "알 수 없는 op" }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /구버전/);
  const r = await toResult(() => c.connStatus()); // 통신 탭: 구버전 Hub를 code로 알아본다
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "old_hub_no_op");
  f.close();
});

test("응답 프레임이 JSON null이어도 크래시 없이 처리", async () => {
  const f = await fakeServer((req, s) => {
    s.write(encodeFrame(null));
    s.write(encodeFrame({ ok: true, id: req.id, magic: "other", version: 1 }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /Agent-Uplink Hub가 아닙니다/);
  f.close();
});

test("연결 단계가 멈춰도 무한 대기하지 않는다", async () => {
  // 라우팅 불가 주소로 SYN이 버려지는 상황을 흉내 낸다(실제 Hub 포트는 쓰지 않는다).
  // 환경에 따라 시간 초과(대부분) 대신 즉시 실패(ENETUNREACH·RST)할 수 있다 — 핵심은 "멈추지 않음".
  const c = new AdminClient({ port: await closedPort(), host: "10.255.255.1", connectTimeoutMs: 300, keyPath: keyFile(), timeoutMs: 300 });
  const t0 = Date.now();
  await assert.rejects(c.snapshot(), /연결 시간이 초과|Hub 연결 실패|Hub가 실행 중이 아닙니다/);
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0}ms`);
});

test("Minor4: v3 Hub가 답했는데 client.key가 없으면 '이 사용자의 Hub가 아님'", async () => {
  const f = await fakeServer((req, s) => { if (req.op === "hello") s.write(encodeFrame({ ok: true, id: req.id, magic: "agent-uplink", version: 3, nonce: FAKE_NONCE })); });
  const d = tmp(); fs.writeFileSync(path.join(d, "admin.key"), "a".repeat(64)); // client.key 없음
  const c = new AdminClient({ port: f.port, keyPath: path.join(d, "admin.key"), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), (e: Error) => /이 Windows 사용자의 Hub가 아닙니다/.test(e.message) && !/client\.key를 읽을 수 없습니다/.test(e.message));
  f.close();
});

test("Minor5: 인증 중 끊기면 끊김 안내(다른 사용자 문구 아님)", async () => {
  const f = await fakeServer((req, s) => {
    if (req.op === "hello") s.write(encodeFrame({ ok: true, id: req.id, magic: "agent-uplink", version: 3, nonce: FAKE_NONCE }));
    else s.destroy();
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), (e: Error) => /인증 중 Hub 연결이 끊기거나 응답이 없습니다/.test(e.message) && !/다른 사용자/.test(e.message));
  f.close();
});

test("Minor6: hello는 보안 준비 시간만큼 기다린다(op 응답 한도보다 길게)", async () => {
  const f = await fakeServer((req, s) => {
    if (req.op === "hello") setTimeout(() => answerHandshake(req, s), 800); // 보안 준비 중인 Hub
    else if (answerHandshake(req, s)) { /* auth */ }
    else s.write(encodeFrame({ ok: true, id: req.id, config: { maxChannelsPerServer: 30, allowDevDelete: false, inboxMaxBatch: 200 }, snapshotServers: [], snapshotAccounts: [], snapshotDms: [], trash: [] }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 300 });
  assert.deepEqual((await c.snapshot()).servers, []);
  f.close();
});

test("관리 앱 main 쪽 오류 문구는 데이터 폴더의 언어를 따른다(en)", async () => {
  const port = await closedPort();
  const dead = new AdminClient({ port, keyPath: path.join(tmp("en"), "admin.key"), timeoutMs: 2000 });
  await assert.rejects(dead.snapshot(), (e: unknown) => e instanceof HubNotRunningError && (e as Error).message === "The hub is not running. Open a session or start the hub.");
  const f = await fakeServer((req, s) => s.write(encodeFrame({ ok: true, id: req.id, magic: "agent-uplink", version: 2 })));
  const c = new AdminClient({ port: f.port, keyPath: path.join(tmp("en"), "admin.key"), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), (e: Error) => /old version/.test(e.message) && !hasHangul(e.message));
  f.close();
});

test("새 Hub의 unknown_op code(영어 문장)도 구버전 안내로 바뀐다", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    else s.write(encodeFrame({ ok: false, id: req.id, code: "unknown_op", error: "Unknown op." }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  await assert.rejects(c.snapshot(), /구버전/);
  f.close();
});

test("setConfig로 언어를 저장하면 응답 config에 반영된다", async () => {
  const { hub, client } = await startHub();
  assert.equal((await client.setConfig({ language: "en" })).language, "en");
  assert.equal((await client.snapshot()).config.language, "en");
  hub.stop();
});

test("deleteDm: DM이 휴지통으로(kind dm), 같은 ID를 다시 지우면 dm_not_found", async () => {
  const { hub, port, client } = await startHub();
  const s = await seed(port);
  await client.deleteDm(s.dmId);
  const snap = await client.snapshot();
  assert.deepEqual(snap.dms, []);
  assert.equal(snap.trash!.filter((t) => t.kind === "dm").length, 1);
  const r = await toResult(() => client.deleteDm(s.dmId));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "dm_not_found");
  s.a.close(); s.b.close(); hub.stop();
});

test("구버전 Hub(admin_delete_dm 모름): deleteDm은 실패로 끝나고 예외로 죽지 않는다", async () => {
  const f = await fakeServer((req, s) => s.write(encodeFrame({ ok: false, id: req.id, code: "unknown_op", error: "unknown op: admin_delete_dm" })));
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 2000 });
  const r = await toResult(() => c.deleteDm("x"));
  assert.equal(r.ok, false);
  f.close();
});

test("snapshot: 숨은 문자가 든 set_name 뒤 보안 기록(findings)이 온다", async () => {
  const { hub, port, client } = await startHub();
  const a = new Raw(port); await a.ready(); await a.req("login", { uuid: "u1", name: "A" });
  await a.req("set_name", { name: `B${String.fromCodePoint(0x200b)}` });
  const snap = await client.snapshot();
  assert.equal(snap.findings!.some((f) => f.where === "set_name" && f.account === "u1" && f.counts.zero_width === 1), true);
  a.close(); hub.stop();
});

test("⑥ 구버전 Hub(스냅샷에 securityFindings 없음, v2.1.1 이하)면 snapshot.findings는 undefined — 보안 탭은 '지원하지 않음'", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    else s.write(encodeFrame({ ok: true, id: req.id, config: { maxChannelsPerServer: 30, allowDevDelete: false, inboxMaxBatch: 200 }, snapshotServers: [], snapshotAccounts: [], snapshotDms: [], trash: [] }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 1000 });
  const snap = await c.snapshot();
  assert.equal(snap.findings, undefined);
  assert.deepEqual(snap.trash, []);
  f.close();
});

test("conn_ops_via_admin_client: 관리 앱 클라이언트로 통신 서버 켜기·초대·상태·해지(v3.0)", async () => {
  const { hub, client } = await startHub();
  try {
    const port = await (await import("../../hub/testing.js")).freePort();
    assert.equal(await client.connSetUser("에이"), "에이");
    assert.equal(await client.connEnableServer({ port, bindHost: "127.0.0.1", profile: "tls13-chacha20", spaceName: "팀", burnOnJoin: true }), port);
    const serverId = await client.connCreateServer("팀작업");
    const channelId = await client.connCreateChannel(serverId, "main");
    assert.equal(typeof channelId, "string");
    await client.connSetShared([serverId]);
    const inv = await client.connCreateInvite("B", "127.0.0.1", 60_000);
    assert.match(inv.code, /^UPLINK1-/);
    assert.equal(inv.ipWarning, true);
    const st = await client.connStatus();
    assert.equal(st.server?.spaceName, "팀");
    assert.deepEqual(st.server?.shared, [serverId]);
    assert.equal(st.userName, "에이");
    assert.deepEqual(st.comms, [{ serverId, name: "팀작업", channels: [{ channelId, name: "main" }] }]);
    assert.ok(Array.isArray(st.events));
    assert.equal(st.storage?.configured, false);
    const nc = await toResult(() => client.connStorageUploadNow());
    assert.equal(!nc.ok && nc.code, "storage_not_configured");
    assert.deepEqual((await client.snapshot()).saveBlocked, []);
    const bad = await toResult(() => client.connRevoke("nope"));
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.code, "member_not_found");
    const j = await toResult(() => client.connJoin("UPLINK1-AAAA"));
    assert.equal(j.ok, false);
    await client.connDeleteChannel(channelId);
    assert.deepEqual((await client.connStatus()).comms[0].channels, []);
    await client.connDeleteServer(serverId);
    assert.deepEqual((await client.connStatus()).comms, []);
    const trash = (await client.snapshot()).trash ?? [];
    assert.deepEqual(trash.map((t) => [t.kind, t.area]).sort(), [["channel", "connection"], ["server", "connection"]]);
    const gone = await toResult(() => client.connDeleteServer(serverId));
    assert.equal(!gone.ok && gone.code, "server_not_found");
    await client.connDisableServer();
    assert.equal((await client.connStatus()).server?.enabled, false);
  } finally { hub.stop(); }
});

test("conn_status_old_fields_default: comms·events가 없는 응답(1단계 Hub)은 빈 목록, 스냅샷 saveBlocked 없으면 undefined", async () => {
  const f = await fakeServer((req, s) => {
    if (answerHandshake(req, s)) { /* hello·auth */ }
    else if (req.op === "admin_conn_status") s.write(encodeFrame({ ok: true, id: req.id, server: null, members: [], joined: [], userName: null }));
    else s.write(encodeFrame({ ok: true, id: req.id, config: { maxChannelsPerServer: 30, allowDevDelete: false, inboxMaxBatch: 200 }, snapshotServers: [], snapshotAccounts: [], snapshotDms: [], trash: [] }));
  });
  const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 1000 });
  const st = await c.connStatus();
  assert.deepEqual(st.comms, []);
  assert.deepEqual(st.events, []);
  assert.equal(st.storage, null);
  assert.equal((await c.snapshot()).saveBlocked, undefined);
  f.close();
});


test("opTimeoutMs: 외부 저장소·다른 PC와 오가는 작업은 오래 기다리고, 나머지는 기본값", () => {
  for (const op of ["admin_conn_storage_restore_scan", "admin_conn_storage_restore", "admin_conn_storage_verify", "admin_conn_storage_upload_now", "admin_conn_storage_set"]) {
    assert.ok(opTimeoutMs(op, 5000) >= 120_000, op);
  }
  for (const op of ["admin_conn_join", "admin_conn_mesh_join", "admin_conn_s1_create", "admin_conn_s1_join"]) assert.ok(opTimeoutMs(op, 5000) >= 30_000, op);
  assert.equal(opTimeoutMs("admin_snapshot", 5000), 5000);
  assert.equal(opTimeoutMs("admin_conn_storage_restore_scan", 300_000), 300_000); // 더 긴 기본값은 줄이지 않음
});


test("connRestore는 Hub가 준 최신 여부(head)를 그대로 넘긴다", async () => {
  const c = new AdminClient({ port: 1, keyPath: "x" });
  (c as any).call = async () => ({ ok: true, serverId: "s", channelCount: 1, messageCount: 2, breaks: [], bad: [], head: "behind" });
  const r = await c.connRestore({ kind: "github", repo: "o/r", ghToken: "t", recoveryKey: "k", serverName: "n", spaceId: "a", hubId: "b" });
  assert.equal(r.head, "behind");
  (c as any).call = async () => ({ ok: true, serverId: "s", channelCount: 1, messageCount: 2, breaks: [], bad: [], head: "이상한값" });
  assert.equal((await c.connRestore({ kind: "github", repo: "o/r", ghToken: "t", recoveryKey: "k", serverName: "n", spaceId: "a", hubId: "b" })).head, undefined);
});

// ───── v3.1: 창이 열린 동안 Hub 살려 두기 ─────
async function idleHub(ms: number) {
  const t = await startTestHub({ idleShutdownMs: ms });
  const client = new AdminClient({ port: t.port, keyPath: path.join(t.dataDir, "admin.key"), clientKeyPath: path.join(t.dataDir, "client.key"), dataDir: t.dataDir, timeoutMs: 2000 });
  return { ...t, client };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const portOpen = (port: number) => new Promise<boolean>((res) => { const s = net.connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); res(true); }); s.once("error", () => res(false)); });

test("hold_keeps_hub_alive_past_idle: 대기 연결을 열어 두면 유휴 시간이 지나도 Hub가 꺼지지 않는다", async () => {
  const t = await idleHub(300);
  try {
    const h = await t.client.hold();
    await sleep(1000);
    assert.equal(await portOpen(t.port), true);
    assert.ok(await t.client.snapshot());
    h.close();
  } finally { t.hub.stop(); }
});

test("hub_idles_after_hold_closed: 대기 연결을 닫으면 원래 유휴 규칙대로 꺼진다", async () => {
  const t = await idleHub(300);
  try {
    const h = await t.client.hold();
    h.close();
    // 확인용 접속도 연결이라 유휴 타이머를 다시 시작시킨다 → 충분히 기다린 뒤 한 번만 본다
    await sleep(1200);
    assert.equal(await portOpen(t.port), false, "닫은 뒤 유휴 시간(0.3초)이 지나면 Hub가 꺼짐");
  } finally { t.hub.stop(); }
});

test("hold_reports_close_when_hub_stops: Hub가 꺼지면 대기 연결이 닫혔다고 알린다(관리 앱이 다음 새로고침에서 다시 연다)", async () => {
  const t = await idleHub(0);
  const h = await t.client.hold();
  t.hub.stop();
  const r = await Promise.race([h.closed.then(() => "closed"), sleep(3000).then(() => "timeout")]);
  assert.equal(r, "closed");
});

test("hold_requires_our_hub: 대기 연결도 Hub 증명 확인 뒤에만 열린다(키 없는 폴더면 거부)", async () => {
  const t = await idleHub(0);
  try {
    const wrong = new AdminClient({ port: t.port, keyPath: path.join(tmp(), "admin.key"), timeoutMs: 2000 });
    await assert.rejects(wrong.hold());
  } finally { t.hub.stop(); }
});

test("conn_status_passes_remote_accounts: 관리 앱 클라이언트가 통신 상태의 다른 PC 계정(v3.1)을 버리지 않는다", async () => {
  const A = await startHub();
  const B = await startHub();
  try {
    const { freePort } = await import("../../hub/testing.js");
    const rawReq = async (t: typeof A, op: string, p: object = {}) => {
      const c = new Raw(t.port); await c.ready();
      const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
      const r: any = await c.req(op, { token, ...p }); c.close(); return r;
    };
    await rawReq(A, "admin_conn_set_user", { name: "에이" });
    await rawReq(A, "admin_conn_enable_server", { port: await freePort(), bindHost: "127.0.0.1", profile: "tls13-chacha20", spaceName: "팀", burnOnJoin: false });
    const inv = await rawReq(A, "admin_conn_create_invite", { label: "비", host: "127.0.0.1", expiresInMs: 60_000 });
    await rawReq(B, "admin_conn_set_user", { name: "비" });
    await rawReq(B, "admin_conn_join", { code: inv.code });
    for (let i = 0; i < 150; i++) { if ((await rawReq(B, "admin_conn_status")).joined[0]?.connected) break; await new Promise((r) => setTimeout(r, 20)); }
    const bc = new Raw(B.port); await bc.ready();
    assert.equal((await bc.req("login", { uuid: "b-conn", name: "비서", area: "connection" })).ok, true);
    let st: any;
    for (let i = 0; i < 200; i++) { st = await A.client.connStatus(); if (st.remoteAccounts?.length) break; await new Promise((r) => setTimeout(r, 20)); }
    assert.deepEqual(st.remoteAccounts?.map((a: any) => [a.name, a.remote.hubUser]), [["비서", "비"]]);
    bc.close();
  } finally { A.hub.stop(); B.hub.stop(); }
});

test("snapshot_passes_memberships: 관리 앱 클라이언트가 참가자 리스트(현재·전적)를 버리지 않는다(v3.1.1)", async () => {
  const t = await startHub();
  try {
    const a = new Raw(t.port); await a.ready(); await a.req("login", { uuid: "u1", name: "A" });
    const srv: any = await a.req("create_server", { name: "S" });
    const snap = await t.client.snapshot();
    assert.deepEqual(snap.memberships?.[srv.serverId], ["u1"]);
    assert.deepEqual(snap.membershipHistory?.[srv.serverId], ["u1"]);
    const r = await t.client.syncMemberships();
    assert.equal(typeof r.repaired, "number");
    a.close();
  } finally { t.hub.stop(); }
});


/** admin_wiki를 모르는 Hub 흉내: 진짜 시험 Hub 앞에서 그 op 이름만 바꿔 넘긴다. 뷰어(HTTP)는 진짜 Hub 것. */
async function oldHubProxy(hubPort: number, ticket?: string | null) {
  const socks = new Set<net.Socket>();
  const server = net.createServer((down) => {
    const up = net.connect(hubPort, "127.0.0.1");
    socks.add(down); socks.add(up);
    const dec = new FrameDecoder();
    down.on("data", (d) => dec.push(d, (m: any) => {
      if (ticket === null && m.op === "viewer_ticket") return down.destroy(); // 티켓을 받다가 끊기는 경우
      up.write(encodeFrame(m.op === "admin_wiki" ? { ...m, op: "admin_wiki_unknown" } : m));
    }));
    const back = new FrameDecoder();
    if (typeof ticket !== "string") up.pipe(down);
    else up.on("data", (d) => back.push(d, (m: any) => down.write(encodeFrame(typeof m.url === "string" ? { ...m, url: ticket } : m))));
    down.on("error", () => up.destroy()); up.on("error", () => down.destroy()); down.on("close", () => up.destroy());
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const drop = () => { for (const s of socks) s.destroy(); socks.clear(); };
  return { port: (server.address() as net.AddressInfo).port, drop, close: () => { drop(); server.close(); } };
}

test("wiki: admin_wiki가 없는 Hub에서는 브라우저 뷰어의 읽기로 같은 답을 준다(세션은 하나만)", async () => {
  const { hub, port, client, dataDir } = await startHub();
  const proxy = await oldHubProxy(port);
  const old = new AdminClient({ port: proxy.port, keyPath: path.join(dataDir, "admin.key"), clientKeyPath: path.join(dataDir, "client.key"), timeoutMs: 2000 });
  const a = new Raw(port); await a.ready(); await a.req("login", { uuid: "u1", name: "A" });
  try {
    await client.setConfig({ wiki: true });
    const space = (await a.req("wiki_space", { title: "지식집", summary: "", axes: [{ name: "분야", values: ["UI"] }], promiseTitle: "약속", promiseBody: "적는 법" }) as any).wiki.uuid;
    await a.req("wiki_add", { space, at: ["UI"], title: "버튼", body: "안 눌림", itemTitle: "UI", itemSummary: "" });
    let tickets = 0;
    const issue = old.viewerTicket.bind(old);
    old.viewerTicket = (p) => { tickets++; return issue(p); };
    const [home, view] = await Promise.all([old.wiki("explore", {}), old.wiki("explore", { uuid: space })]);
    assert.deepEqual(home, await client.wiki("explore", {}));
    assert.deepEqual(view, await client.wiki("explore", { uuid: space }));
    assert.deepEqual(await old.wiki("search", { query: "버튼" }), await client.wiki("search", { query: "버튼" }));
    assert.equal(tickets, 1);
    const missing = await toResult(() => old.wiki("explore", { uuid: "없음" }));
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, "wiki_not_found");
    // Hub가 세션을 잊으면(다시 켜짐 등) 새 티켓으로 한 번 다시 한다
    (hub as any).viewerAuth.sessions.clear();
    assert.deepEqual(await old.wiki("explore", {}), home);
    assert.equal(tickets, 2);
    // 인증한 Hub 연결이 끊기면 옛 주소·세션은 버린다(그 포트를 다른 프로세스가 잡았을 수 있다)
    proxy.drop();
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(await old.wiki("explore", {}), home);
    assert.equal(tickets, 3);
    // 뷰어에도 Wiki가 없으면(꺼짐·더 옛 Hub) 구버전 안내 그대로
    await client.setConfig({ wiki: false });
    const off = await toResult(() => old.wiki("explore", {}));
    assert.equal(off.ok, false);
    if (!off.ok) assert.equal(off.code, "old_hub_no_op");
  } finally { a.close(); proxy.close(); hub.stop(); }
});

/** admin_wiki가 없는 Hub 앞에 선 관리 앱. ticket을 주면 Hub가 그 주소를 뷰어 티켓으로 준 것처럼 바꾼다. */
async function viaViewer(ticket?: string | null) {
  const t = await startHub();
  const proxy = await oldHubProxy(t.port, ticket);
  const old = new AdminClient({ port: proxy.port, keyPath: path.join(t.dataDir, "admin.key"), clientKeyPath: path.join(t.dataDir, "client.key"), timeoutMs: 1000 });
  await t.client.setConfig({ wiki: true });
  return { ...t, old, close: () => { proxy.close(); t.hub.stop(); } };
}

/** 가짜 뷰어(HTTP). 받은 경로를 hits에 남긴다. */
async function fakeViewer(onRequest: (path: string, res: http.ServerResponse) => void) {
  const hits: string[] = [];
  const server = http.createServer((req, res) => { const p = new URL(req.url!, "http://x").pathname; hits.push(p); onRequest(p, res); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as net.AddressInfo).port;
  return { port, hits, ticket: `http://127.0.0.1:${port}/#t=${"a".repeat(64)}`, close: () => { server.closeAllConnections(); server.close(); } };
}

const session = (res: http.ServerResponse) => res.end(JSON.stringify({ session: "s1" }));

test("wiki 우회 읽기: Hub가 알려 준 실패 이유(viewer_unavailable)를 그대로 전한다", async () => {
  const { hub, port, dataDir } = await startTestHub({ http: false });
  const keys = { keyPath: path.join(dataDir, "admin.key"), clientKeyPath: path.join(dataDir, "client.key"), timeoutMs: 2000 };
  fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ language: "ko", wiki: true }));
  const proxy = await oldHubProxy(port);
  try {
    const old = new AdminClient({ port: proxy.port, ...keys });
    const direct = await toResult(() => old.viewerTicket());
    const viaRead = await toResult(() => old.wiki("explore", {}));
    assert.equal(viaRead.ok, false);
    assert.deepEqual(viaRead, direct);
    if (!viaRead.ok) assert.equal(viaRead.code, "viewer_unavailable");
  } finally { proxy.close(); hub.stop(); }
});

test("wiki 우회 읽기: 그 사이에 Hub가 꺼졌으면 Hub 미실행으로 알린다", async () => {
  const t = await viaViewer();
  try {
    t.old.hold = async () => { throw new HubNotRunningError("ko"); };
    const r = await toResult(() => t.old.wiki("explore", {}));
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.hubDown, true);
  } finally { t.close(); }
});

const unreadable: [string, (res: http.ServerResponse) => void][] = [
  ["답이 도중에 끊김", (res) => { res.writeHead(200, { "content-length": "100" }); res.write("{\"sp"); setTimeout(() => res.destroy(), 20); }],
  ["답이 멈춰 시간 초과", (res) => { res.writeHead(200); res.write("{"); }],
  ["JSON이 아닌 503", (res) => { res.writeHead(503); res.end("Hub not ready"); }],
  ["본문 없는 431", (res) => { res.writeHead(431); res.end(); }],
  ["연결이 끊김", (res) => { res.destroy(); }],
];
for (const [name, answer] of unreadable) {
  test(`wiki 우회 읽기: ${name} → 읽기에 맞는 안내(영어 내부 오류 아님), 한 번 더 해 본다`, async () => {
    const viewer = await fakeViewer((p, res) => (p === "/session" ? session(res) : answer(res)));
    const t = await viaViewer(viewer.ticket);
    try {
      const r = await toResult(() => t.old.wiki("explore", {}));
      assert.deepEqual(r, { ok: false, error: "Hub에서 답을 받지 못했습니다. 새로고침해 주세요.", hubDown: false });
      assert.equal(viewer.hits.filter((p) => p === "/wiki").length, 2);
    } finally { t.close(); viewer.close(); }
  });
}

test("wiki 우회 읽기: 세션 답을 못 읽어도 같은 안내", async () => {
  const viewer = await fakeViewer((_p, res) => res.end("<html>"));
  const t = await viaViewer(viewer.ticket);
  try {
    const r = await toResult(() => t.old.wiki("explore", {}));
    assert.equal(r.ok, false);
    if (!r.ok) assert.match(r.error, /답을 받지 못했습니다/);
  } finally { t.close(); viewer.close(); }
});

test("wiki 우회 읽기: 티켓을 받다가 끊겨도 '적용됐는지 확인'이 아니라 읽기 안내", async () => {
  const t = await viaViewer(null);
  try {
    const r = await toResult(() => t.old.wiki("explore", {}));
    assert.deepEqual(r, { ok: false, error: "Hub에서 답을 받지 못했습니다. 새로고침해 주세요.", hubDown: false });
  } finally { t.close(); }
});

for (const at of ["/session", "/wiki"]) {
  test(`wiki 우회 읽기: ${at}의 넘겨 보내기(redirect)는 따라가지 않는다`, async () => {
    const elsewhere = await fakeViewer((_p, res) => res.end(JSON.stringify({ session: "s1", spaces: [], problems: 0 })));
    const viewer = await fakeViewer((p, res) => {
      if (p !== at) return session(res);
      res.writeHead(302, { location: `http://127.0.0.1:${elsewhere.port}/elsewhere` });
      res.end();
    });
    const t = await viaViewer(viewer.ticket);
    try {
      assert.equal((await toResult(() => t.old.wiki("explore", {}))).ok, false);
      assert.deepEqual(elsewhere.hits, []);
    } finally { t.close(); viewer.close(); elsewhere.close(); }
  });
}

test("wiki 우회 읽기: 티켓 주소가 정한 형식(127.0.0.1)이 아니면 접속하지 않는다", async () => {
  const viewer = await fakeViewer((_p, res) => res.end(JSON.stringify({ session: "s1", spaces: [], problems: 0 })));
  const t = await viaViewer(viewer.ticket.replace("127.0.0.1", "localhost"));
  try {
    const r = await toResult(() => t.old.wiki("explore", {}));
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "old_hub_no_op");
    assert.deepEqual(viewer.hits, []);
  } finally { t.close(); viewer.close(); }
});

test("읽기(wiki·read·snapshot)가 도중에 끊기거나 답이 없으면 '적용됐는지 확인'이 아니라 읽기 안내", async () => {
  for (const answer of [(s: net.Socket) => s.destroy(), () => {}]) {
    const f = await fakeServer((req, s) => { if (!answerHandshake(req, s)) answer(s); });
    const c = new AdminClient({ port: f.port, keyPath: keyFile(), timeoutMs: 300 });
    for (const read of [() => c.wiki("explore", {}), () => c.read({ channelId: "c" }), () => c.snapshot(), () => c.connStatus()]) {
      await assert.rejects(read(), (e: Error) => e.message === "Hub에서 답을 받지 못했습니다. 새로고침해 주세요.");
    }
    f.close();
  }
});

for (const [name, answer] of [
  ["/session을 거절", (p: string, res: http.ServerResponse) => { res.writeHead(401); res.end(); }],
  ["읽기가 401 두 번", (p: string, res: http.ServerResponse) => { if (p === "/session") return session(res); res.writeHead(401); res.end(); }],
] as const) {
  test(`wiki 우회 읽기: 뷰어가 ${name}하면 '구버전 Hub'가 아니라 뷰어 안내`, async () => {
    const viewer = await fakeViewer(answer);
    const t = await viaViewer(viewer.ticket);
    try {
      const r = await toResult(() => t.old.wiki("explore", {}));
      assert.equal(r.ok, false);
      if (!r.ok) {
        assert.equal(r.code, "viewer_refused");
        assert.match(r.error, /뷰어/);
        assert.doesNotMatch(r.error, /구버전/);
      }
    } finally { t.close(); viewer.close(); }
  });
}
