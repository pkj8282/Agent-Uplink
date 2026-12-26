// 최적화: 스냅샷의 휴지통 목록은 항목마다 파일을 읽어 비싸다 — withTrash:false면 빼고 trashOmitted를 단다. 기본은 넣는다(옛 관리 앱·옛 동작 그대로).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient as Client } from "./testing.js";

test("admin_snapshot: 기본은 휴지통 목록을 넣고, withTrash:false면 빼고 trashOmitted", async () => {
  const t = await startTestHub();
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const a = new Client(t.port); await a.ready(); await a.req("login", { uuid: "aaaaaaaa-0000-4000-8000-0000000000a1", name: "A" });
  const sv = (await a.req("create_server", { name: "S" })).serverId!;
  const ch = (await a.req("create_channel", { serverId: sv, name: "c" })).channelId!;
  const admin = new Client(t.port); await admin.ready();
  await admin.req("admin_delete_channel", { token, channelId: ch });
  const full: any = await admin.req("admin_snapshot", { token });
  assert.equal(full.trash.length, 1); assert.equal(full.trashOmitted, undefined);
  const lite: any = await admin.req("admin_snapshot", { token, withTrash: false });
  assert.equal(lite.trash, undefined); assert.equal(lite.trashOmitted, true);
  assert.deepEqual(lite.snapshotServers, full.snapshotServers, "나머지는 같다");
  a.close(); admin.close(); t.hub.stop();
});
