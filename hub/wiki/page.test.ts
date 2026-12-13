import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { httpGet, openViewerSession, startTestHub, TestClient } from "../testing.js";
import { renderViewerHtml } from "../viewer.js";
import { hasHangul } from "../testing.js";

async function hub(on: boolean) {
  const t = await startTestHub({ http: true });
  const token = fs.readFileSync(path.join(t.dataDir, "admin.key"), "utf8").trim();
  const c = new TestClient(t.port); await c.ready();
  if (on) await c.req("admin_set_config", { token, patch: { wiki: true } });
  await c.req("login", { uuid: "a", name: "a" });
  const s = await openViewerSession(t.port);
  const http = (t.hub as any).httpAddress.port as number;
  const get = async (op: string, q: unknown, session = s) => { const r = await httpGet(http, `/wiki?s=${session}&op=${op}&q=${encodeURIComponent(typeof q === "string" ? q : JSON.stringify(q))}`); return { status: r.status, body: r.body ? JSON.parse(r.body[0] === "{" ? r.body : "null") : null }; };
  return { t, c, http, get, stop: () => { c.close(); t.hub.stop(); } };
}

test("꺼져 있으면 탭도 주소도 없다", async () => {
  const h = await hub(false);
  try {
    assert.doesNotMatch((await httpGet(h.http, "/")).body, /tab-wiki/);
    assert.equal((await h.get("explore", {})).status, 404);
  } finally { h.stop(); }
});

test("켜져 있으면 읽기만 된다: 세션이 없으면 401, 쓰기·지우기는 거절", async () => {
  const h = await hub(true);
  try {
    assert.match((await httpGet(h.http, "/")).body, /id="tab-wiki"/);
    const evil = "<script>alert(1)</script><img src=x onerror=alert(1)>";
    const s = (await h.c.req("wiki_space", { title: evil, axes: [{ name: "a", values: ["b"] }], promiseTitle: evil, promiseBody: evil }) as any).wiki.uuid;
    const r = await h.get("explore", { uuid: s });
    assert.equal(r.status, 200);
    assert.equal(r.body.promise[0].body, evil, "글자 그대로 자료로만 나간다");
    assert.equal((await h.get("explore", {}, "x".repeat(64))).status, 401);
    for (const op of ["add", "edit", "delete", "space", "", "__proto__"]) assert.equal((await h.get(op, { uuid: s })).status, 400, op);
    assert.equal((await h.get("explore", { uuid: s })).status, 200, "그대로 남아 있다");
    for (const q of ["{", "[]", "5", "null"]) assert.equal((await h.get("explore", q)).status, 400, q);
    const no = await h.get("explore", { uuid: "없음" });
    assert.deepEqual([no.status, no.body.code], [400, "wiki_not_found"]);
  } finally { h.stop(); }
});

test("페이지: 스크립트 문법이 맞고, 글을 HTML로 넣는 길이 없고, 영어 화면에 한글이 없다", () => {
  for (const lang of ["ko", "en"] as const) {
    const html = renderViewerHtml(lang, true);
    assert.doesNotMatch(html, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
    assert.doesNotThrow(() => new vm.Script(script), lang);
  }
  assert.equal(hasHangul(renderViewerHtml("en", true).replace(/^\s*\/\/.*$|\/\/ .*$/gm, "")), false);
});
