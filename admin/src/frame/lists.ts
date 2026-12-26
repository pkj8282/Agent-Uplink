// 사이드 바·하단 바·탭 이름에 보일 내용(DOM 없음 → Node에서 시험). 로컬과 다중 연결은 늘 다른 묶음으로 둔다.
import type { ConnStatus, Snapshot, SnapshotAccount, SnapshotDm } from "../types.js";
import type { AdminKey } from "../messages.js";
import { HUMAN_MEMBER, displayName, isUserDm, memberNames, multiChannels, multiPeers, splitAccounts } from "../renderer/view.js";
import { tr } from "../renderer/lang.js";
import type { ScreenId, TabState } from "./model.js";

/** shared/protocol.ts의 LOBBY_CHANNEL_ID(관리 앱은 독립 빌드라 값만 적는다). */
const LOBBY = "lobby";

export type Area = "local" | "multi";
/** 사이드 바의 영역: 로컬 · DM(로컬 DM) · 다중 연결. 셋 다 같은 머리글·구분선 규칙(주인 의견 12-22). */
export type NavArea = Area | "dm";
/** key: 로컬은 "l:<채널 id>", 다중 연결은 "m:<방식>:<채널 id>" — 같은 채널 id가 양쪽에 있어도 구별된다. */
/**
 * 사람이 새 UI에서 지울 수 있는 것(지우기 1단계, 결정 E1). 다른 PC의 것과 로비는 없다.
 * channelIds: 함께 사라지는 대화(마지막 글 시각을 볼 때), people: 그것을 쓰는 AI.
 */
export interface DeleteTarget {
  kind: "server" | "channel" | "dm" | "comms-server" | "comms-channel" | "account";
  id: string; name: string; serverName?: string; channelIds: string[]; userDm?: boolean;
}
/** 지울 수 없는 까닭(메뉴에 흐리게 보인다). */
export type KeepReason = "lobby" | "remote";
/** unread·request: 사람이 안 읽은 AI 글 수와 긴급 요청 여부(사용자 DM에만, 3단계). del·keep: 지우기 메뉴(지우기 1단계). */
/** copyId: 우클릭 "ID 복사"로 줄 id(평소엔 안 보이고, 같은 이름을 구별할 때 쓴다). */
export interface ChatItem { key: string; label: string; unread?: number; request?: boolean; del?: DeleteTarget; keep?: KeepReason; copyId?: string }
/** dm: "mine" = 나와 AI(쓰기), "ai" = AI끼리(보기 전용, 접기) — 사용자 DM 2단계(D3). */
export interface NavSection { title: string; kind: "lobby" | "server" | "dm"; items: ChatItem[]; dm?: "mine" | "ai"; /** 서버 이름 옆 지우기 버튼(지우기 1단계). */ del?: DeleteTarget; /** 서버 id(우클릭 "ID 복사"). */ copyId?: string }
export interface NavGroup { area: NavArea; sections: NavSection[] }
export interface Person { name: string; /** null = 알 수 없음. */ online: boolean | null; /** 이 PC의 AI 계정이면 id — DM 버튼(사용자 DM 2단계). */ uuid?: string }
export interface PeopleGroup { area: Area; people: Person[] }

export const SCREEN_KEY: Record<ScreenId, AdminKey> = { chat: "fr_chat", wiki: "kind_wiki", manage: "fr_manage", trash: "nav_trash", settings: "fr_settings" };

function dmSection(prefix: string, dms: SnapshotDm[], accounts: SnapshotAccount[]): NavSection[] {
  if (dms.length === 0) return [];
  return [{ title: tr("kind_dm"), kind: "dm", items: dms.map((d) => {
    const label = displayName(memberNames(d, accounts));
    return { key: `${prefix}${d.channelId}`, label, copyId: d.channelId, del: { kind: "dm" as const, id: d.channelId, name: label, channelIds: [d.channelId] } };
  }) }];
}

export function navGroups(s: Snapshot, conn: ConnStatus | null): NavGroup[] {
  const split = splitAccounts(s.accounts, s.dms);
  const local: NavSection[] = [
    { title: "", kind: "lobby", items: [{ key: `l:${LOBBY}`, label: tr("fr_lobby"), keep: "lobby", copyId: LOBBY }] },
    ...s.servers.map((v): NavSection => ({
      title: displayName(v.name), kind: "server", copyId: v.id,
      del: { kind: "server", id: v.id, name: displayName(v.name), channelIds: v.channels.map((c) => c.id) },
      items: v.channels.map((c) => ({ key: `l:${c.id}`, label: displayName(c.name), copyId: c.id, del: { kind: "channel" as const, id: c.id, name: displayName(c.name), serverName: displayName(v.name), channelIds: [c.id] } })),
    })),
  ];
  // 로컬 DM은 따로 한 영역: 나와 AI(위, 쓰기) / AI끼리(아래, 보기 전용) — D3
  const aiName = (d: SnapshotDm) => {
    const u = d.members.find((m) => m !== HUMAN_MEMBER) ?? "";
    return s.accounts.find((a) => a.uuid === u)?.name ?? tr("unknown_member", { id: u.slice(0, 8) });
  };
  const mine = split.local.dms.filter(isUserDm).map((d): ChatItem => {
    const u = s.userDmUnread?.[d.channelId];
    const label = displayName(aiName(d));
    return { key: `l:${d.channelId}`, label, copyId: d.channelId, del: { kind: "dm", id: d.channelId, name: label, channelIds: [d.channelId], userDm: true }, ...(u?.count ? { unread: u.count, request: u.request } : {}) };
  }).sort((a, b) => a.label.localeCompare(b.label));
  const between = split.local.dms.filter((d) => !isUserDm(d));
  const dm: NavSection[] = [];
  if (split.local.accounts.length > 0 || mine.length > 0) dm.push({ title: tr("fr_dm_mine"), kind: "dm", dm: "mine", items: mine });
  if (between.length > 0) dm.push({ ...dmSection("l:", between, s.accounts)[0], title: tr("fr_dm_ai"), dm: "ai" });
  const multi: NavSection[] = [];
  let last = "";
  for (const r of multiChannels(conn)) {
    const id = `${r.kind}\n${r.serverName}`; // multiChannels는 방식·서버 이름 순으로 정렬돼 있다
    if (id !== last) { multi.push({ title: displayName(r.serverName), kind: "server", items: [], ...(r.serverId ? { copyId: r.serverId } : {}) }); last = id; }
    const sec = multi[multi.length - 1];
    // 지울 수 있는 것은 내 통신 서버·채널뿐(다른 PC의 것은 그 PC에서)
    if (r.deletable && r.serverId && !sec.del) {
      const srv = conn?.comms.find((x) => x.serverId === r.serverId);
      sec.del = { kind: "comms-server", id: r.serverId, name: displayName(r.serverName), channelIds: srv ? srv.channels.map((c) => c.channelId) : [r.channelId] };
    }
    sec.items.push({ key: `m:${r.kind}:${r.channelId}`, label: displayName(r.channelName), copyId: r.channelId,
      ...(r.deletable ? { del: { kind: "comms-channel" as const, id: r.channelId, name: displayName(r.channelName), serverName: displayName(r.serverName), channelIds: [r.channelId] } } : { keep: "remote" as const }) });
  }
  multi.push(...dmSection("m:dm:", split.multi.dms, s.accounts));
  return [{ area: "local", sections: local }, ...(dm.length > 0 ? [{ area: "dm" as const, sections: dm }] : []), ...(multi.length > 0 ? [{ area: "multi" as const, sections: multi }] : [])];
}

/** 고른 대화의 이름. 채널은 서버 이름과 함께. 지워졌거나 모르는 대화면 null. */
export function chatName(key: string | null, s: Snapshot | null, conn: ConnStatus | null): string | null {
  if (!key || !s) return null;
  for (const g of navGroups(s, conn)) for (const sec of g.sections) for (const i of sec.items) {
    if (i.key === key) return sec.kind === "server" ? `${sec.title} · ${i.label}` : sec.dm === "mine" ? `${tr("dm_me")} ↔ ${i.label}` : i.label;
  }
  return null;
}

const RANK = (p: Person) => (p.online === true ? 0 : p.online === null ? 1 : 2);
const sortPeople = (l: Person[]): Person[] => [...l].sort((a, b) => RANK(a) - RANK(b) || a.name.localeCompare(b.name));
const toPerson = (a: SnapshotAccount): Person => ({ name: displayName(a.name), online: a.online ?? null });

function groups(accounts: SnapshotAccount[], peers: Person[]): PeopleGroup[] {
  const { local, multi } = splitAccounts(accounts, []);
  const others = [...multi.accounts.map(toPerson), ...peers];
  const out: PeopleGroup[] = [];
  if (local.accounts.length > 0) out.push({ area: "local", people: sortPeople(local.accounts.map((a) => ({ ...toPerson(a), uuid: a.uuid }))) });
  if (others.length > 0) out.push({ area: "multi", people: sortPeople(others) });
  return out;
}

/** 사이드 바의 참여자. 대화를 고르지 않았거나 사라진 대화면 전체 접속 상태. */
export function peopleGroups(key: string | null, s: Snapshot, conn: ConnStatus | null): PeopleGroup[] {
  const peers = multiPeers(conn).map((p): Person => ({ name: displayName(p.name), online: p.online }));
  if (!key || chatName(key, s, conn) === null) return groups(s.accounts, peers);
  const local = s.accounts.filter((a) => a.area !== "connection");
  const dm = s.dms.find((d) => key === `l:${d.channelId}` || key === `m:dm:${d.channelId}`);
  if (dm) return groups(s.accounts.filter((a) => dm.members.includes(a.uuid)), []);
  if (key.startsWith("m:")) return groups(s.accounts.filter((a) => a.area === "connection"), peers);
  const server = s.servers.find((v) => v.channels.some((c) => key === `l:${c.id}`));
  const members = server && s.memberships ? s.memberships[server.id] ?? [] : null; // 옛 Hub는 참가 목록이 없다
  return groups(members ? local.filter((a) => members.includes(a.uuid)) : local, []);
}

/** 지우려는 것을 쓰는 AI(확인 창, 결정 E4): 서버·채널은 그 서버 참가자, DM은 그 AI들, 내 통신 것은 이 PC의 연결 계정. */
export function deletePeople(t: DeleteTarget, s: Snapshot): Person[] {
  const acc = (ids: string[]) => sortPeople(s.accounts.filter((a) => ids.includes(a.uuid)).map(toPerson));
  switch (t.kind) {
    case "server":
      return acc(s.memberships?.[t.id] ?? []);
    case "channel": {
      const srv = s.servers.find((v) => v.channels.some((c) => c.id === t.id));
      return acc(srv ? s.memberships?.[srv.id] ?? [] : []);
    }
    case "dm":
      return acc(s.dms.find((d) => d.channelId === t.id)?.members ?? []);
    case "account": // 그 계정과 DM하던 AI
      return acc(s.dms.filter((d) => d.members.includes(t.id)).flatMap((d) => d.members).filter((u) => u !== t.id));
    default:
      return sortPeople(s.accounts.filter((a) => a.area === "connection").map(toPerson));
  }
}

/** 지금 이어진 다른 PC 수. 방식 1(공간)은 저장소를 거쳐 접속 상태를 알 수 없어 세지 않는다. 한 PC와 두 방식으로 이어지면 둘로 센다. */
export function connectedPcs(c: ConnStatus | null): number {
  if (!c) return 0;
  const mesh = new Set((c.mesh?.links ?? []).filter((l) => l.connected).map((l) => l.spaceId));
  return c.members.filter((m) => m.online && !m.revoked).length + c.joined.filter((j) => j.connected).length + mesh.size;
}

export function tabTitle(t: TabState, s: Snapshot | null, conn: ConnStatus | null): string {
  return t.panes.map((p) => (p.screen === "chat" ? chatName(p.chat, s, conn) : null) ?? tr(SCREEN_KEY[p.screen])).join(" | ");
}
