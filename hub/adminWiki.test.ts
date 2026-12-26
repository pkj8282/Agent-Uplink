// 새 UI의 Wiki 화면: 관리 열쇠로 읽기 명령 셋만(admin_wiki). 브라우저 뷰어의 /wiki와 같은 답.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startTestHub, TestClient, tempDir } from "./testing.js";

async function setup() {
  const t = await startTestHub({ dataDir: tempDir("uplink-awiki-") });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const admin = new TestClient(t.port); await admin.ready();
  const a = new TestClient(t.port); await a.ready(); await a.req("login", { uuid: "a", name: "A" });
  const adm = (op: string, p: object = {}) => admin.req(op, { token, ...p }) as Promise<any>;
  const wiki = (on: boolean) => adm("admin_set_config", { patch: { wiki: on } });
  return { t, a, admin, adm, wiki, done: () => { a.close(); admin.close(); t.hub.stop(); } };
}

test("admin_wiki: 관리 열쇠가 없거나 틀리면 거절", async () => {
  const s = await setup();
  try {
    await s.wiki(true);
    for (const token of [undefined, "x".repeat(64)]) {
      const r = await s.admin.req("admin_wiki", { token, read: "explore" }) as any;
      assert.equal(r.ok, false); assert.equal(r.code, "admin_auth_failed");
    }
  } finally { s.done(); }
});

test("admin_wiki: 둘러보기·찾기·글 읽기. 읽기 아닌 명령은 받지 않고, 꺼져 있으면 거절", async () => {
  const s = await setup();
  try {
    assert.equal((await s.adm("admin_wiki", { read: "explore" })).code, "wiki_disabled");
    await s.wiki(true);
    const space = (await s.a.req("wiki_space", { title: "지식집", summary: "", axes: [{ name: "분야", values: ["UI"] }], promiseTitle: "약속", promiseBody: "적는 법" }) as any).wiki.uuid;
    assert.equal((await s.a.req("wiki_add", { space, at: ["UI"], title: "버튼", body: "안 눌림", itemTitle: "UI", itemSummary: "" }) as any).ok, true);

    const home = await s.adm("admin_wiki", { read: "explore" });
    assert.deepEqual(home.wiki.spaces.map((x: any) => x.title), ["지식집"]);
    const view = await s.adm("admin_wiki", { read: "explore", args: { uuid: space } });
    assert.equal(view.wiki.promise[0].body, "적는 법");
    const found = await s.adm("admin_wiki", { read: "search", args: { query: "버튼" } });
    const item = await s.adm("admin_wiki", { read: "explore", args: { uuid: found.wiki.hits[0].in.uuid } });
    const read = await s.adm("admin_wiki", { read: "read", args: { ids: [item.wiki.contents[0].uuid] } });
    assert.equal(read.wiki.parts[0].body, "안 눌림");

    for (const bad of ["add", "edit", "delete", "space", undefined]) {
      const r = await s.adm("admin_wiki", { read: bad, args: {} });
      assert.equal(r.ok, false, String(bad)); assert.equal(r.code, "wiki_where_invalid");
    }
    assert.equal((await s.adm("admin_wiki", { read: "explore", args: [] })).code, "wiki_where_invalid");
    assert.equal((await s.adm("admin_wiki", { read: "explore", args: { uuid: "없음" } })).code, "wiki_not_found");
  } finally { s.done(); }
});
