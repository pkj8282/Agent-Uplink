// 사이드 바 목록·참여자·하단 바에 보일 내용(설계 2-4). 로컬과 다중 연결을 섞지 않는다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatName, connectedPcs, deletePeople, navGroups, peopleGroups, tabTitle } from "./lists.js";
import { deleteLines } from "./deleteFlow.js";
import { setLang } from "../renderer/lang.js";
import type { ConnStatus, Snapshot } from "../types.js";
import { defaultFrame, openScreen, setPaneScreen, setSplit, activeTab } from "./model.js";

setLang("ko");

const snap: Snapshot = {
  config: { maxChannelsPerServer: 10, allowDevDelete: false, inboxMaxBatch: 20 },
  servers: [{ id: "s1", name: "게임", channels: [{ id: "c1", name: "개발" }, { id: "c2", name: "버그" }] }],
  accounts: [
    { uuid: "u1", name: "지휘", online: false }, { uuid: "u2", name: "구현", online: true }, { uuid: "u3", name: "검증", online: true },
    { uuid: "k1", name: "연결1", online: true, area: "connection" },
  ],
  dms: [{ channelId: "d1", members: ["u1", "u2"], label: "" }, { channelId: "d2", members: ["u1", "k1"], label: "" }],
  memberships: { s1: ["u1", "u3"] },
};
const conn = {
  server: null, members: [], userName: null, comms: [], events: [], storage: null, mesh: null,
  joined: [{ spaceId: "p", spaceName: "모임", hostUser: "h", connected: true, servers: [{ serverId: "r1", name: "공동", channels: [{ channelId: "rc", name: "일반" }] }] }],
  spaces1: [],
  remoteAccounts: [{ uuid: "x", name: "먼 계정", online: false, remote: { spaceName: "모임", hubUser: "친구" } }],
} as ConnStatus;

test("목록: 로컬(로비·서버별 채널·DM)과 다중 연결을 따로 묶는다", () => {
  const g = navGroups(snap, conn);
  assert.deepEqual(g.map((x) => x.area), ["local", "dm", "multi"]);
  assert.deepEqual(g[0].sections.map((s) => [s.title, s.items.map((i) => [i.key, i.label])]), [
    ["", [["l:lobby", "로비"]]],
    ["게임", [["l:c1", "개발"], ["l:c2", "버그"]]],
  ]);
  // 로컬 DM은 따로 한 영역: 나와 AI(비어도 보임 — 걸 수 있는 AI가 있으니) / AI끼리(보기 전용)
  assert.deepEqual(g[1].sections.map((s) => [s.title, s.dm, s.items.map((i) => [i.key, i.label])]), [
    ["나와 AI", "mine", []], ["AI끼리 (보기 전용)", "ai", [["l:d1", "지휘 ↔ 구현"]]],
  ]);
  assert.deepEqual(g[2].sections.map((s) => [s.title, s.items.map((i) => [i.key, i.label])]), [
    ["공동", [["m:comms:rc", "일반"]]],
    ["DM", [["m:dm:d2", "지휘 ↔ 연결1"]]],
  ]);
});

test("이어진 PC가 없으면 다중 연결 묶음을 보이지 않는다(안 쓰는 사람에게 흔적 없음)", () => {
  const local = { ...snap, accounts: snap.accounts.slice(0, 3), dms: snap.dms.slice(0, 1) };
  assert.deepEqual(navGroups(local, null).map((x) => x.area), ["local", "dm"]);
  assert.deepEqual(navGroups({ ...local, accounts: [], dms: [] }, null).map((x) => x.area), ["local"]); // AI도 DM도 없으면 DM 영역도 없다
});

test("이름이 같은 다른 서버의 채널은 한 묶음으로 섞이지 않는다", () => {
  const two = { ...snap, servers: [...snap.servers, { id: "s2", name: "게임", channels: [{ id: "c9", name: "개발" }] }] };
  assert.equal(navGroups(two, null)[0].sections.filter((s) => s.title === "게임").length, 2);
});

test("이름의 줄바꿈·숨은 문자는 한 줄로 정리해 보인다", () => {
  const odd = { ...snap, servers: [{ id: "s1", name: "가\n나", channels: [{ id: "c1", name: "a\u202eb" }] }] };
  const s = navGroups(odd, null)[0].sections[1];
  assert.equal(/[\n\u202e]/.test(s.title + s.items[0].label), false);
});

test("참여자: 서버 채널은 참가한 계정만, 접속 중이 먼저(이 PC의 AI에는 DM 버튼용 id)", () => {
  assert.deepEqual(peopleGroups("l:c1", snap, conn), [{ area: "local", people: [{ name: "검증", online: true, uuid: "u3" }, { name: "지휘", online: false, uuid: "u1" }] }]);
});

test("참여자: DM은 그 계정들, 로비는 로컬 계정 전부", () => {
  assert.deepEqual(peopleGroups("l:d1", snap, conn)[0].people.map((p) => p.name), ["구현", "지휘"]);
  assert.deepEqual(peopleGroups("l:lobby", snap, conn)[0].people.map((p) => p.name).sort(), ["검증", "구현", "지휘"].sort());
});

test("참여자: 참가 목록을 모르는 옛 Hub면 로컬 계정 전부", () => {
  assert.equal(peopleGroups("l:c1", { ...snap, memberships: undefined }, null)[0].people.length, 3);
});

test("다른 PC 대화: 이 PC의 연결 계정과 다른 PC만 보인다", () => {
  const g = peopleGroups("m:comms:rc", snap, conn);
  assert.deepEqual(g.map((x) => x.area), ["multi"]);
  assert.deepEqual(g[0].people.map((p) => p.name), ["연결1", "먼 계정"]);
});

test("대화를 고르지 않았으면 전체 접속 상태(로컬과 다중 연결 따로)", () => {
  assert.deepEqual(peopleGroups(null, snap, conn).map((x) => [x.area, x.people.length]), [["local", 3], ["multi", 2]]);
});

test("사라진 대화: 이름은 null, 참여자는 전체 접속 상태로", () => {
  assert.equal(chatName("l:gone", snap, conn), null);
  assert.deepEqual(peopleGroups("l:gone", snap, conn), peopleGroups(null, snap, conn));
});

test("대화 이름: 채널은 서버와 함께", () => {
  assert.equal(chatName("l:c1", snap, conn), "게임 · 개발");
  assert.equal(chatName("l:lobby", snap, conn), "로비");
  assert.equal(chatName("m:dm:d2", snap, conn), "지휘 ↔ 연결1");
});

test("연결된 PC 수: 들어온 PC·내가 들어간 PC·서버 연결(같은 연결의 양방향은 한 번)", () => {
  const c = {
    ...conn,
    members: [{ memberId: "a", userName: "", joinedAt: 0, revoked: false, online: true }, { memberId: "b", userName: "", joinedAt: 0, revoked: true, online: true }, { memberId: "c", userName: "", joinedAt: 0, revoked: false, online: false }],
    mesh: { self: "me", shared: [], excluded: [], servers: [], gov: null, links: [
      { spaceId: "z", spaceName: "", dir: "in", fingerprint: "", connected: true }, { spaceId: "z", spaceName: "", dir: "out", fingerprint: "", connected: true }, { spaceId: "y", spaceName: "", dir: "in", fingerprint: "", connected: false }] },
  } as ConnStatus;
  assert.equal(connectedPcs(c), 3);
  assert.equal(connectedPcs(null), 0);
});

test("탭 이름: 칸의 화면과 고른 대화로 만든다", () => {
  const one = openScreen(defaultFrame(), "chat", "l:c1");
  assert.equal(tabTitle(activeTab(one), snap, conn), "게임 · 개발");
  assert.equal(tabTitle(activeTab(setPaneScreen(setSplit(one, "row"), 1, "wiki")), snap, conn), "게임 · 개발 | Wiki");
  assert.equal(tabTitle(activeTab(defaultFrame()), null, null), "채팅");
});

test("사용자 DM(사람 ↔ AI): '나와 AI'에 AI 이름으로, 대화 이름은 '나 ↔ AI', 참여자는 그 AI(DM 2단계)", () => {
  const withUser = { ...snap, dms: [...snap.dms, { channelId: "d3", members: ["u3", "@user"], label: "검증-Alex" }, { channelId: "d4", members: ["u2", "@user"], label: "" }] };
  const dm = navGroups(withUser, null).find((x) => x.area === "dm")!;
  assert.deepEqual(dm.sections.map((s) => [s.dm, s.items.map((i) => [i.key, i.label])]), [
    ["mine", [["l:d4", "구현"], ["l:d3", "검증"]].sort((a, b) => a[1].localeCompare(b[1]))], ["ai", [["l:d1", "지휘 ↔ 구현"]]],
  ]);
  assert.equal(chatName("l:d3", withUser, null), "나 ↔ 검증");
  assert.deepEqual(peopleGroups("l:d3", withUser, null)[0].people.map((p) => p.name), ["검증"]);
});

test("사용자 DM 안 읽은 수(3단계): '나와 AI' 항목에만 붙고, 0이면 붙지 않는다", () => {
  const withUser = { ...snap, dms: [...snap.dms, { channelId: "d3", members: ["u3", "@user"], label: "" }, { channelId: "d4", members: ["u2", "@user"], label: "" }],
    userDmUnread: { d3: { count: 4, request: true }, d4: { count: 0, request: false }, d1: { count: 9, request: false } } };
  const dm = navGroups(withUser, null).find((x) => x.area === "dm")!;
  const mine = dm.sections.find((x) => x.dm === "mine")!.items;
  const pick = (i?: { key: string; label: string; unread?: number; request?: boolean }) => i && { key: i.key, label: i.label, ...(i.unread !== undefined ? { unread: i.unread, request: i.request } : {}) };
  assert.deepEqual(pick(mine.find((i) => i.key === "l:d3")), { key: "l:d3", label: "검증", unread: 4, request: true });
  assert.deepEqual(pick(mine.find((i) => i.key === "l:d4")), { key: "l:d4", label: "구현" });
  assert.equal(dm.sections.find((x) => x.dm === "ai")!.items.some((i) => "unread" in i), false, "AI끼리 DM에는 없다(D4)");
});

test("지우기 대상(지우기 1단계, E1): 로비는 못 지움, 로컬 서버·채널·DM은 지움, 다른 PC 채널은 못 지움", () => {
  const g = navGroups(snap, conn);
  const local = g.find((x) => x.area === "local")!;
  assert.deepEqual(local.sections[0].items[0].keep, "lobby");
  assert.equal(local.sections[0].items[0].del, undefined);
  assert.deepEqual(local.sections[1].del, { kind: "server", id: "s1", name: "게임", channelIds: ["c1", "c2"] });
  assert.deepEqual(local.sections[1].items[0].del, { kind: "channel", id: "c1", name: "개발", serverName: "게임", channelIds: ["c1"] });
  const ai = g.find((x) => x.area === "dm")!.sections.find((x) => x.dm === "ai")!;
  assert.deepEqual(ai.items[0].del, { kind: "dm", id: "d1", name: "지휘 ↔ 구현", channelIds: ["d1"] });
  const multi = g.find((x) => x.area === "multi")!;
  assert.equal(multi.sections[0].del, undefined, "들어간 남의 통신 서버는 버튼 없음");
  assert.equal(multi.sections[0].items[0].keep, "remote");
});

test("내 통신 서버·채널(공유한 것)은 지울 수 있다", () => {
  const mine = { ...conn, server: { enabled: true, port: 1, profile: "tls13-chacha20", spaceName: "팀", burnOnJoin: false, shared: ["cs"], listening: true },
    comms: [{ serverId: "cs", name: "팀작업", channels: [{ channelId: "cc1", name: "main" }, { channelId: "cc2", name: "둘째" }] }] } as unknown as ConnStatus;
  const sec = navGroups(snap, mine).find((x) => x.area === "multi")!.sections.find((x) => x.title === "팀작업")!;
  assert.deepEqual(sec.del, { kind: "comms-server", id: "cs", name: "팀작업", channelIds: ["cc1", "cc2"] });
  assert.deepEqual(sec.items.find((i) => i.key === "m:comms:cc1")!.del, { kind: "comms-channel", id: "cc1", name: "main", serverName: "팀작업", channelIds: ["cc1"] });
});

test("지우기 확인 창: 쓰는 AI(참가자, 접속 중 수), 마지막 글, 되살릴 수 있음, AI 알림(E4·E6)", () => {
  const t = { kind: "server" as const, id: "s1", name: "게임", channelIds: ["c1", "c2"] };
  assert.deepEqual(deletePeople(t, snap).map((p) => p.name).sort(), ["검증", "지휘"]);
  const lines = deleteLines(t, snap, 0);
  assert.equal(lines[0], "서버 '게임'과(와) 그 채널 2개를 삭제합니다.");
  assert.match(lines[1], /휴지통으로 이동합니다/);
  assert.match(lines[2], /이것을 쓰는 AI 2명: 검증, 지휘 — 지금 1명이 접속 중입니다/);
  assert.equal(lines[3], "", "마지막 글이 없으면 빈 줄(건너뜀)");
  assert.match(lines[4], /다음 도구 결과 끝에 알림/);
  const dm = deleteLines({ kind: "dm", id: "d3", name: "검증", channelIds: ["d3"], userDm: true }, { ...snap, dms: [{ channelId: "d3", members: ["u3", "@user"], label: "" }] }, 0);
  assert.match(dm[0], /검증와\(과\)의 DM을 휴지통으로 옮깁니다/);
  assert.match(dm[1], /이것을 쓰는 AI 1명: 검증/);
  const none = deleteLines({ kind: "channel", id: "zz", name: "x", serverName: "없음", channelIds: ["zz"] }, snap, 0);
  assert.equal(none[2], "이것을 쓰는 AI가 없습니다.");
  assert.equal(none[4], "", "쓰는 AI가 없으면 알림 줄도 없음");
});

test("계정 지우기(지우기 2단계): 쓰는 AI는 그 계정과 DM하던 AI, 문구는 옛 앱과 같은 계정 삭제 문구", () => {
  const t = { kind: "account" as const, id: "u2", name: "구현", channelIds: ["d1"] };
  assert.deepEqual(deletePeople(t, snap).map((p) => p.name), ["지휘"]);
  const lines = deleteLines(t, snap, 0);
  assert.match(lines[0], /구현/);
  assert.match(lines.join("|"), /이것을 쓰는 AI 1명: 지휘/);
});

test("ID 복사(우클릭): 로비·채널·DM·서버·다른 PC 서버와 채널 모두 id가 있다", () => {
  const g = navGroups(snap, conn);
  const local = g.find((x) => x.area === "local")!;
  assert.equal(local.sections[0].items[0].copyId, "lobby");
  assert.deepEqual([local.sections[1].copyId, local.sections[1].items.map((i) => i.copyId)], ["s1", ["c1", "c2"]]);
  assert.equal(g.find((x) => x.area === "dm")!.sections.find((x) => x.dm === "ai")!.items[0].copyId, "d1");
  const multi = g.find((x) => x.area === "multi")!;
  assert.deepEqual([multi.sections[0].copyId, multi.sections[0].items[0].copyId, multi.sections[0].items[0].keep], ["r1", "rc", "remote"], "들어간 남의 서버: 지우기는 없어도 id는 복사");
});
