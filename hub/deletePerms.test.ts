// 지우기 2단계: AI 삭제 권한을 대상별로(주인 결정 E7 — 계정마다 따로 두지 않음). 스위치를 바꾸지 않으면 지금 동작 그대로.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { startTestHub, TestClient as Client, tempDir } from "./testing.js";

const A = "aaaaaaaa-0000-4000-8000-0000000000a1";

test("새 설치: 서버·채널·Wiki 요소는 꺼짐, Wiki 글은 켬 — 지금 기본값과 같다", () => {
  const c = loadConfig(tempDir("uplink-dp-new-"));
  assert.deepEqual(c.deletePerms, { server: false, channel: false, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false });
  assert.equal(c.allowDevDelete, false);
});

test("옛 설정 옮기기: allowDevDelete 값이 세 대상으로, Wiki 글은 켬", () => {
  for (const old of [true, false]) {
    const dir = tempDir("uplink-dp-mig-");
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ allowDevDelete: old }));
    const c = loadConfig(dir);
    assert.deepEqual(c.deletePerms, { server: old, channel: old, wikiItem: old, wikiEntry: true, message: false, dm: false, account: false });
    assert.equal(c.allowDevDelete, old);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")).deletePerms, c.deletePerms, "파일에도 적힌다");
  }
});

async function setup() {
  const t = await startTestHub();
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: A, name: "A" });
  const admin = new Client(t.port); await admin.ready();
  const adm = (op: string, p: object = {}) => admin.req(op, { token, ...p }) as Promise<any>;
  return { ...t, a, adm, done: () => { a.close(); admin.close(); t.hub.stop(); } };
}

test("옛 관리 앱 체크박스(allowDevDelete)는 세 대상을 함께, 새 화면은 대상별로 — allowDevDelete는 '셋 다 켬'으로 보인다", async () => {
  const s = await setup();
  assert.equal((await s.adm("admin_set_config", { patch: { allowDevDelete: true } })).ok, true);
  let c = (await s.adm("admin_snapshot")).config;
  assert.deepEqual([c.allowDevDelete, c.deletePerms], [true, { server: true, channel: true, wikiItem: true, wikiEntry: true, message: false, dm: false, account: false }]);
  assert.equal((await s.adm("admin_set_config", { patch: { deletePerms: { server: false } } })).ok, true);
  c = (await s.adm("admin_snapshot")).config;
  assert.deepEqual([c.allowDevDelete, c.deletePerms.server, c.deletePerms.channel], [false, false, true]);
  const sv = (await s.a.req("create_server", { name: "작업" })).serverId!;
  const ch = (await s.a.req("create_channel", { serverId: sv, name: "회의" })).channelId!;
  assert.equal((await s.a.req("delete_server", { serverId: sv })).code, "dev_delete_disabled", "서버 삭제는 꺼짐");
  assert.equal((await s.a.req("delete_channel", { channelId: ch })).ok, true, "채널 삭제는 켜짐");
  s.done();
});

test("잘못된 값은 거절하고 아무것도 바꾸지 않는다(계정별 권한 같은 모르는 칸도)", async () => {
  const s = await setup();
  for (const bad of [{ server: "yes" }, { perAccount: true }, [true], null, { [A]: true }, { account: "yes" }]) {
    assert.equal((await s.adm("admin_set_config", { patch: { deletePerms: bad } })).code, "config_delete_perms_invalid", JSON.stringify(bad));
  }
  assert.deepEqual((await s.adm("admin_snapshot")).config.deletePerms, { server: false, channel: false, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false });
  s.done();
});

test("어긋나면 엄한 쪽: 파일의 allowDevDelete=false인데 세 대상이 다 켜져 있으면 셋을 끈다(손으로 고친 설정·옛 Hub로 내려갔다 온 경우)", () => {
  const dir = tempDir("uplink-dp-drift-");
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ allowDevDelete: false, deletePerms: { server: true, channel: true, wikiItem: true, wikiEntry: true, message: false, dm: false, account: false } }));
  const c = loadConfig(dir);
  assert.deepEqual(c.deletePerms, { server: false, channel: false, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false });
  assert.equal(c.allowDevDelete, false);
  // 섞인 값(새 화면에서 하나만 켬)은 그대로 — allowDevDelete=false가 정상인 상태
  const dir2 = tempDir("uplink-dp-mixed-");
  fs.writeFileSync(path.join(dir2, "config.json"), JSON.stringify({ allowDevDelete: false, deletePerms: { server: false, channel: true, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false } }));
  assert.deepEqual(loadConfig(dir2).deletePerms, { server: false, channel: true, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false });
});
