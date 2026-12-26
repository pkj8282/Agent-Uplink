// 삭제·복원·고아 정리: 스토어들을 휴지통 저널(meta.state)로 묶는다. 모든 단계는 멱등이라
// 크래시 후 recoverPending()이 같은 함수를 다시 실행해 마무리한다.
import fs from "node:fs";
import path from "node:path";
import { ChannelStore } from "./channels.js";
import { ServerStore } from "./servers.js";
import type { MembershipStore } from "./memberships.js";
import { DmStore } from "./dm.js";
import { isHumanId } from "./human.js";
import { AccountStore } from "./accounts.js";
import type { ReadState } from "./readState.js";
import { WikiError, type WikiBox, type WikiStore } from "./wiki/store.js";
import { TrashStore, TrashMeta, isTrashId, isUuidLogName, parseAccountRecord } from "./trash.js";
import { uniqueName } from "./names.js";
import { Message, NameConflict, RestoreReport } from "../shared/protocol.js";
import { hubMsg, type HubKey } from "./messages.js";
import type { Lang } from "../shared/i18n.js";

export type TrashErrorCode = "trash_missing" | "trash_not_restorable" | "trash_bad_id" | "channel_limit" | "trash_busy" | "name_conflict" | "dm_member_missing" | "dm_exists"
  | "wiki_cell_taken" | "wiki_space_missing" | "wiki_item_missing" | "wiki_file_broken" | "message_channel_missing";
export type RestoreResult =
  | { ok: true; report: RestoreReport }
  | { ok: false; code: TrashErrorCode; key: HubKey; params?: object; conflicts?: NameConflict[] };

// 언어 중립: 판단용 code와 문구 키만 돌려준다(문구는 Hub가 현재 언어로 만든다).
const fail = (code: TrashErrorCode, key: HubKey, params?: object, conflicts?: NameConflict[]): RestoreResult =>
  ({ ok: false, code, key, ...(params ? { params } : {}), ...(conflicts ? { conflicts } : {}) });

export interface TrashDeps {
  dataDir: string;
  servers: ServerStore;
  dm: DmStore;
  accounts: AccountStore;
  channels: ChannelStore;
  readState: ReadState;
  trash: TrashStore;
  maxChannelsPerServer: () => number;
  wiki: WikiStore;
  /** 사용자 DM의 휴지통 이름에 쓸 사람 이름(DM 1단계). */
  humanName?: () => string;
  /** 콘솔 안내 언어. */
  lang: () => Lang;
  /** 통신 서버·채널(v3.0). 없으면 통신 항목은 다음 시작 때 마무리한다. */
  comms?: () => CommsTrashDeps | null;
  /** 서버 참가자 종합 리스트(v3.1.1). 계정·로컬 서버를 지우면 빼고, 되살리면 다시 넣는다. */
  memberships?: MembershipStore;
}

export interface CommsTrashDeps {
  store(create: boolean): ServerStore | null;
  logPath(id: string): string;
  changed(): void;
}

type By = "admin" | "mcp";

export class TrashOps {
  constructor(private readonly d: TrashDeps) {}

  /** 같은 대상을 다루다 중간에 실패한(state=deleting) 항목. 다시 삭제하면 새 항목 대신 그것을 이어서 끝낸다. */
  /** DM 참가자 자리가 살아 있는가: 계정이 있거나 사람(늘 있음). */
  private memberOk(u: string): boolean {
    return isHumanId(u) || !!this.d.accounts.get(u);
  }

  private pendingDelete(match: (m: TrashMeta) => boolean): TrashMeta | null {
    for (const it of this.d.trash.list()) {
      const m = this.d.trash.readMeta(it.id);
      if (m && m.state === "deleting" && match(m)) return m;
    }
    return null;
  }

  /** 통신 쪽 부품(없으면 던짐 — 크래시 재실행은 다음 시작 때 마무리). */
  private commsDeps(): CommsTrashDeps {
    const c = this.d.comms?.();
    if (!c) throw new Error("comms_unavailable");
    return c;
  }

  /** 항목이 쓰는 ServerStore: 통신 항목이면 Connection Communications 쪽. */
  private storeOf(meta: { area?: "connection" }): ServerStore {
    if (meta.area !== "connection") return this.d.servers;
    const s = this.commsDeps().store(true);
    if (!s) throw new Error("comms_unavailable");
    return s;
  }

  private logPathOf(meta: { area?: "connection" }, id: string): string {
    return meta.area === "connection" ? this.commsDeps().logPath(id) : this.d.channels.pathOf("server", id);
  }

  /** 통신 채널을 휴지통으로(관리 앱 전용, v3.0). */
  deleteCommsChannel(channelId: string, by: By): boolean {
    const pending = this.pendingDelete((m) => m.area === "connection" && (m.kind === "channel" || m.kind === "server") && !!m.channels?.some((c) => c.id === channelId));
    if (pending) {
      this.finishDelete(pending);
      return true;
    }
    const found = this.d.comms?.()?.store(false)?.findChannel(channelId);
    if (!found) return false;
    const meta = this.d.trash.create("channel", {
      deletedBy: by, name: found.channel.name, serverId: found.server.id, serverName: found.server.name,
      channels: [{ id: found.channel.id, name: found.channel.name }], area: "connection",
    });
    this.finishDelete(meta);
    return true;
  }

  /** 통신 서버를 휴지통으로(관리 앱 전용, v3.0). */
  deleteCommsServer(serverId: string, by: By): boolean {
    const pending = this.pendingDelete((m) => m.area === "connection" && m.kind === "server" && m.serverId === serverId);
    if (pending) {
      this.finishDelete(pending);
      return true;
    }
    const srv = this.d.comms?.()?.store(false)?.getServer(serverId);
    if (!srv) return false;
    const meta = this.d.trash.create("server", {
      deletedBy: by, name: srv.name, serverId: srv.id, serverName: srv.name,
      channels: srv.channels.map((c) => ({ id: c.id, name: c.name })), area: "connection",
    });
    this.finishDelete(meta);
    return true;
  }

  deleteChannel(channelId: string, by: By): boolean {
    const pending = this.pendingDelete((m) => m.area !== "connection" && (m.kind === "channel" || m.kind === "server") && !!m.channels?.some((c) => c.id === channelId));
    if (pending) {
      this.finishDelete(pending);
      return true;
    }
    const found = this.d.servers.findChannel(channelId);
    if (!found) return false;
    const meta = this.d.trash.create("channel", {
      deletedBy: by, name: found.channel.name,
      serverId: found.server.id, serverName: found.server.name,
      channels: [{ id: found.channel.id, name: found.channel.name }],
    });
    this.finishDelete(meta);
    return true;
  }

  deleteServer(serverId: string, by: By): boolean {
    const pending = this.pendingDelete((m) => m.area !== "connection" && m.kind === "server" && m.serverId === serverId);
    if (pending) {
      this.finishDelete(pending);
      return true;
    }
    const srv = this.d.servers.getServer(serverId);
    if (!srv) return false;
    const meta = this.d.trash.create("server", {
      deletedBy: by, name: srv.name, serverId: srv.id, serverName: srv.name,
      channels: srv.channels.map((c) => ({ id: c.id, name: c.name })),
      memberships: this.d.memberships?.membersOf(srv.id) ?? [],
      membershipHistory: this.d.memberships?.historyOf(srv.id) ?? [],
    });
    this.finishDelete(meta);
    return true;
  }

  /** DM 하나를 휴지통으로(v2.1.2, 관리 앱). DM 색인에 없는 값(서버 채널 ID·lobby·형식 밖)은 false. */
  deleteDm(channelId: unknown, by: By, actor?: { uuid: string; name: string }): boolean {
    if (typeof channelId !== "string") return false;
    const pending = this.pendingDelete((m) => m.kind === "dm" && m.dm?.channelId === channelId);
    if (pending) {
      this.finishDelete(pending);
      return true;
    }
    const rec = this.d.dm.get(channelId);
    if (!rec) return false;
    const [a, b] = rec.members;
    const nameOf = (u: string) => (isHumanId(u) ? this.d.humanName?.() ?? u : this.d.accounts.get(u)?.name ?? u.slice(0, 8));
    const meta = this.d.trash.create("dm", {
      deletedBy: by, ...(actor ? { deletedByAccount: actor } : {}), name: `${nameOf(a)} ↔ ${nameOf(b)}`,
      dm: { channelId: rec.channelId, members: [a, b], label: rec.label },
    });
    this.finishDelete(meta);
    return true;
  }

  /** Wiki의 글·요소·아공간을 휴지통으로(v3.3). */
  deleteWiki(uuid: string, by: By): boolean {
    const pending = this.pendingDelete((m) => m.kind === "wiki" && m.wiki?.uuid === uuid);
    if (pending?.files.includes("wiki.json")) {
      this.finishDelete(pending);
      return true;
    }
    const box = this.d.wiki.pack(uuid);
    if (!box) return false;
    const nodes = box.level === "content" ? [] : box.level === "item" ? [uuid] : [uuid, ...box.items.map((i) => i.uuid)];
    const meta = this.d.trash.create("wiki", { deletedBy: by, name: box.level === "content" ? box.content.title : box.node.title, wiki: { uuid, nodes, ...(box.level === "content" ? { owner: box.node } : {}) } });
    this.d.trash.writeFile(meta.id, "wiki.json", JSON.stringify(box)); // 내용을 먼저 확보한 뒤에만 원래 파일을 지운다
    meta.files.push("wiki.json");
    this.d.trash.writeMeta(meta);
    try {
      this.finishDelete(meta);
    } catch (e) {
      // 일부만 지워졌으면 되돌리고 없던 일로 한다 — 그대로 두면 다음 시작 때 이어 지우면서 그 사이 쓴 글까지 지운다.
      // 되돌리기도 실패하면 항목을 남긴다(finishDelete가 이어 할 때 지금 내용을 다시 담는다).
      this.d.wiki.unpack(box);
      this.d.trash.remove(meta.id);
      throw e;
    }
    return true;
  }

  /** 사람 글 하나를 휴지통으로(채팅 3단계). 내용을 먼저 담은 뒤에만 로그에서 지운다. 지운 글을 돌려준다(없으면 null). */
  deleteMessage(channelId: string, seq: number, by: By, actor?: { uuid: string; name: string }): Message | null {
    const pending = this.pendingDelete((m) => m.kind === "message" && m.message?.channelId === channelId && m.message.seq === seq);
    if (pending?.files.includes("message.json")) {
      const kept = this.readMessage(pending);
      this.finishDelete(pending);
      return kept;
    }
    const ch = this.d.channels.getChannel(channelId);
    const msg = ch ? this.d.channels.find(channelId, seq) : undefined;
    if (!ch || !msg) return null;
    const preview = [...msg.text.replace(/\s+/g, " ").trim()].slice(0, 60).join("");
    const meta = this.d.trash.create("message", { deletedBy: by, ...(actor ? { deletedByAccount: actor } : {}), name: preview, serverName: ch.label, message: { channelId, seq } });
    this.d.trash.writeFile(meta.id, "message.json", JSON.stringify(msg));
    meta.files.push("message.json");
    this.d.trash.writeMeta(meta);
    this.finishDelete(meta);
    return msg;
  }

  private readMessage(meta: TrashMeta): Message | null {
    try {
      const m = JSON.parse(this.d.trash.readFile(meta.id, "message.json") ?? "null") as Message | null;
      return m && Number.isSafeInteger(m.seq) && typeof m.text === "string" && typeof m.from === "string" ? m : null;
    } catch {
      return null;
    }
  }

  deleteAccount(uuid: string, by: By, actor?: { uuid: string; name: string }): boolean {
    const pending = this.pendingDelete((m) => m.kind === "account" && m.account?.uuid === uuid);
    if (pending) {
      this.finishDelete(pending);
      return true;
    }
    const a = this.d.accounts.get(uuid);
    if (!a) return false;
    const dms = this.d.dm.byMember(uuid).map((r) => ({
      channelId: r.channelId,
      peer: r.members[0] === uuid ? r.members[1] : r.members[0],
      label: r.label,
    }));
    const meta = this.d.trash.create("account", { deletedBy: by, ...(actor ? { deletedByAccount: actor } : {}), name: a.name, account: { uuid }, dms,
      memberships: this.d.memberships?.serversOf(uuid) ?? [],
      membershipHistory: Object.entries(this.d.memberships?.history() ?? {}).filter(([, l]) => l.includes(uuid)).map(([s]) => s),
    });
    this.finishDelete(meta);
    return true;
  }

  /** 시작 시: 진행 중이던 삭제·복원을 마무리한다(다른 복원·재조정보다 먼저 호출). */
  recoverPending(): void {
    for (const it of this.d.trash.list()) {
      const m = this.d.trash.readMeta(it.id);
      if (!m) continue;
      // 한 항목의 실패(파일 잠김 등)가 Hub 시작 전체를 막지 않게 한다 — 그 항목은 다음 시작이나 재시도 때 마무리.
      try {
        if (m.state === "deleting") this.finishDelete(m);
        else if (m.state === "restoring") this.finishRestore(m);
      } catch (e) {
        process.stderr.write(`${hubMsg(this.d.lang(), "log_trash_defer", { id: m.id, detail: (e as Error).message })}\n`);
      }
    }
  }

  /** 인덱스에 없는 uuid 형식 로그를 orphan 항목으로 옮긴다. 손상된 인덱스 쪽은 opts로 건너뛴다. */
  sweepOrphans(opts: { servers: boolean; dm: boolean }): number {
    const known = {
      servers: new Set(this.d.servers.allChannels().map((c) => c.channelId)),
      dm: new Set(this.d.dm.all().map((r) => r.channelId)),
    };
    let n = 0;
    for (const sub of ["servers", "dm"] as const) {
      if (!opts[sub]) continue;
      let files: string[] = [];
      try {
        files = fs.readdirSync(path.join(this.d.dataDir, sub));
      } catch {
        continue;
      }
      for (const f of files) {
        if (!isUuidLogName(f) || known[sub].has(f.slice(0, -".jsonl".length))) continue;
        const name = `${sub}/${f}`;
        try {
          const meta = this.pendingDelete((m) => m.kind === "orphan" && m.name === name)
            ?? this.d.trash.create("orphan", { deletedBy: "recovery", name });
          this.finishDelete(meta);
          n++;
        } catch (e) {
          process.stderr.write(`${hubMsg(this.d.lang(), "log_orphan_defer", { name, detail: (e as Error).message })}\n`);
        }
      }
    }
    return n;
  }

  private moveLogIn(meta: TrashMeta, kind: "server" | "dm", id: string): void {
    const name = `${id}.jsonl`;
    const from = kind === "server" ? this.logPathOf(meta, id) : this.d.channels.pathOf(kind, id);
    if (this.d.trash.moveIn(meta.id, from, name) && !meta.files.includes(name)) {
      meta.files.push(name);
    }
  }

  /** 끊겼다 이어서 지울 때: 그 사이 쓴 글이 있을 수 있으니 지금 내용을 다시 담는다. 이미 지워진 요소는 전에 담은 것을 지킨다. */
  private repackWiki(meta: TrashMeta): void {
    const now = this.d.wiki.pack(meta.wiki!.uuid);
    if (!now) return; // 다 지워졌다
    if (now.level === "space") {
      const old = JSON.parse(this.d.trash.readFile(meta.id, "wiki.json") ?? "null") as WikiBox | null;
      const have = new Set(now.items.map((i) => i.uuid));
      if (old?.level === "space") now.items.push(...old.items.filter((i) => !have.has(i.uuid)));
      meta.wiki!.nodes = [now.node.uuid, ...now.items.map((i) => i.uuid)];
    }
    this.d.trash.writeFile(meta.id, "wiki.json", JSON.stringify(now));
    this.d.trash.writeMeta(meta);
  }

  private finishDelete(meta: TrashMeta): void {
    const { trash, channels, dm, accounts, readState } = this.d;
    switch (meta.kind) {
      case "channel":
      case "server": {
        const servers = this.storeOf(meta);
        for (const ch of meta.channels ?? []) {
          channels.unregister(ch.id); // 먼저 라우팅을 끊어 이후 append가 로그를 다시 만들지 않게 한다
          this.moveLogIn(meta, "server", ch.id);
          servers.removeChannel(ch.id);
        }
        if (meta.kind === "server" && meta.serverId) {
          servers.removeServer(meta.serverId);
          if (meta.area !== "connection") this.d.memberships?.removeServer(meta.serverId); // 참가자 리스트의 그 서버 줄(멱등)
        }
        break;
      }
      case "account": {
        const uuid = meta.account!.uuid;
        this.d.memberships?.removeAccount(uuid); // 참가자 리스트의 모든 서버에서(멱등)
        const a = accounts.get(uuid);
        if (a && !meta.files.includes("account.json")) {
          trash.writeFile(meta.id, "account.json", JSON.stringify({
            uuid: a.uuid, name: a.name, createdAt: a.createdAt, description: a.description ?? "", read: readState.record(uuid) ?? undefined,
          }, null, 2));
          meta.files.push("account.json");
          trash.writeMeta(meta); // 계정 원본을 먼저 확보(복원 근거)
        }
        for (const d of meta.dms ?? []) {
          channels.unregister(d.channelId);
          this.moveLogIn(meta, "dm", d.channelId);
          dm.remove(d.channelId);
          accounts.removeDm(d.peer, uuid);
        }
        readState.remove(uuid);
        accounts.remove(uuid);
        break;
      }
      case "dm": {
        const { channelId, members } = meta.dm!;
        channels.unregister(channelId); // 먼저 라우팅을 끊어 이후 append가 로그를 다시 만들지 않게 한다
        this.moveLogIn(meta, "dm", channelId);
        dm.remove(channelId);
        accounts.removeDm(members[0], members[1]);
        accounts.removeDm(members[1], members[0]);
        break;
      }
      case "wiki":
        if (!meta.files.includes("wiki.json")) {
          trash.remove(meta.id); // 내용을 담기 전에 꺼졌다 — 원래 파일이 그대로이므로 빈 항목만 치운다
          return;
        }
        this.repackWiki(meta);
        this.d.wiki.drop(meta.wiki!.uuid);
        break;
      case "message":
        if (!meta.files.includes("message.json")) {
          trash.remove(meta.id); // 내용을 담기 전에 꺼졌다 — 글이 로그에 그대로 있으므로 빈 항목만 치운다
          return;
        }
        channels.prune(meta.message!.channelId, (m) => m.seq !== meta.message!.seq); // 멱등(이미 지웠으면 0)
        break;
      case "orphan": {
        const [sub, file] = meta.name.split("/");
        if ((sub === "servers" || sub === "dm") && file) {
          if (trash.moveIn(meta.id, path.join(this.d.dataDir, sub, file), file) && !meta.files.includes(file)) {
            meta.files.push(file);
          }
        }
        break;
      }
    }
    meta.state = "done";
    trash.writeMeta(meta);
    if (meta.area === "connection") this.commsDeps().changed();
  }

  /**
   * 휴지통 항목을 복원한다. 무결성(파일 전부 존재)·상태·이름 충돌·채널 한계를 먼저 검사하고(변경 없음),
   * 통과하면 plan(최종 이름)을 저널에 기록한 뒤 finishRestore로 실행한다.
   */
  restore(id: unknown, confirmRename: boolean): RestoreResult {
    if (!isTrashId(id)) return fail("trash_bad_id", "trash_bad_id");
    const meta = this.d.trash.readMeta(id);
    if (!meta) return fail("trash_missing", "trash_missing");
    // 이전 복원이 중간에 실패해 restoring으로 남았으면 기록된 plan대로 이어서 끝낸다(일부 파일은 이미 옮겨져 있음).
    if (meta.state === "restoring") return { ok: true, report: this.finishRestore(meta) };
    if (!this.d.trash.isIntact(meta)) return fail("trash_missing", "trash_missing_or_damaged");
    if (meta.state !== "done") return fail("trash_busy", "trash_finishing");
    if (meta.kind === "orphan") return fail("trash_not_restorable", "trash_not_restorable");

    const renamed: RestoreReport["renamed"] = [];
    if (meta.kind === "channel" || meta.kind === "server") {
      let store: ServerStore;
      try {
        store = this.storeOf(meta);
      } catch {
        return fail("trash_busy", "trash_finishing"); // 통신 부품이 아직 없음(시작 중)
      }
      const existing = store.getServer(meta.serverId!);
      const conflicts: NameConflict[] = [];
      let serverName = existing?.name ?? meta.serverName!;
      if (!existing) {
        const others = store.listServers().map((s) => s.name);
        serverName = uniqueName(meta.serverName!, others);
        if (serverName !== meta.serverName) conflicts.push({ kind: "server", name: meta.serverName!, to: serverName });
      }
      const taken = (existing?.channels ?? []).map((c) => c.name);
      const channelNames: Record<string, string> = {};
      for (const ch of meta.channels ?? []) {
        if (existing?.channels.some((c) => c.id === ch.id)) return fail("trash_busy", "trash_channel_exists");
        const to = uniqueName(ch.name, taken);
        taken.push(to);
        channelNames[ch.id] = to;
        if (to !== ch.name) conflicts.push({ kind: "channel", name: ch.name, to });
      }
      const total = (existing?.channels.length ?? 0) + (meta.channels?.length ?? 0);
      if (total > this.d.maxChannelsPerServer()) {
        return fail("channel_limit", "restore_channel_limit", { max: this.d.maxChannelsPerServer() });
      }
      if (conflicts.length && !confirmRename) return fail("name_conflict", "name_conflict", undefined, conflicts);
      for (const c of conflicts) renamed.push({ kind: c.kind, from: c.name, to: c.to });
      meta.plan = { serverName, channelNames };
    }
    if (meta.kind === "dm") {
      const { channelId, members } = meta.dm!;
      if (!this.memberOk(members[0]) || !this.memberOk(members[1])) return fail("dm_member_missing", "dm_member_missing");
      const other = this.d.dm.findByPair(members[0], members[1]);
      if (other && other.channelId !== channelId) return fail("dm_exists", "dm_exists");
    }
    if (meta.kind === "message") {
      if (!this.d.channels.getChannel(meta.message!.channelId)) return fail("message_channel_missing", "message_channel_missing");
      if (!this.readMessage(meta)) return fail("trash_missing", "trash_missing_or_damaged");
    }
    if (meta.kind === "wiki") {
      // 자리 검사와 되돌리기가 한 번에 된다(자리가 없으면 아무것도 바뀌지 않는다)
      try {
        return { ok: true, report: this.finishRestore(meta) };
      } catch (e) {
        if (e instanceof WikiError) return fail(e.code as TrashErrorCode, e.code as HubKey, e.params);
        throw e;
      }
    }
    meta.state = "restoring";
    this.d.trash.writeMeta(meta);
    const report = this.finishRestore(meta);
    report.renamed = renamed;
    return { ok: true, report };
  }

  /** 복원 실행(멱등 — 시작 복구가 restoring 항목에 다시 호출한다). */
  private finishRestore(meta: TrashMeta): RestoreReport {
    const { trash, channels, dm, accounts, readState } = this.d;
    const report: RestoreReport = { renamed: [], dmsRestored: 0, dmsLeft: 0, itemRemoved: false };
    if (meta.kind === "message") {
      const m = this.readMessage(meta);
      const { channelId, seq } = meta.message!;
      // 이미 그 자리에 있으면(되살리다 꺼진 뒤 다시) 넣지 않고 항목만 치운다
      if (m && channels.getChannel(channelId) && !channels.find(channelId, seq)) {
        const { channelId: _drop, ...rest } = m;
        channels.insert(channelId, { ...rest, seq });
      }
      trash.remove(meta.id);
      report.itemRemoved = true;
      report.restoredMessage = { channelId, seq };
      return report;
    }
    if (meta.kind === "wiki") {
      let box: unknown = null;
      try { box = JSON.parse(trash.readFile(meta.id, "wiki.json") ?? "null"); } catch { /* unpack이 거절한다 */ }
      this.d.wiki.unpack(box);
      trash.remove(meta.id);
      report.itemRemoved = true;
      return report;
    }
    if (meta.kind === "channel" || meta.kind === "server") {
      const servers = this.storeOf(meta);
      const conn = meta.area === "connection";
      const plan = meta.plan ?? {};
      let srv = servers.getServer(meta.serverId!);
      if (!srv) {
        srv = servers.restoreServer(meta.serverId!, plan.serverName ?? meta.serverName!);
        report.recreatedServer = { id: srv.id, name: srv.name };
      }
      for (const ch of meta.channels ?? []) {
        const name = plan.channelNames?.[ch.id] ?? ch.name;
        const file = `${ch.id}.jsonl`;
        const logFile = this.logPathOf(meta, ch.id);
        if (meta.files.includes(file)) trash.moveOut(meta.id, file, logFile);
        servers.addChannelWithId(srv.id, { id: ch.id, name });
        if (conn) channels.register({ id: ch.id, kind: "server", label: `${srv.name}/${name}`, members: null, area: "connection" }, logFile);
        else channels.register({ id: ch.id, kind: "server", label: `${srv.name}/${name}`, members: null, serverId: srv.id });
      }
      // 서버를 되살리면 지울 때 뺀 참가자를 다시 넣는다(그 사이 지워진 계정은 빼고)
      if (meta.kind === "server" && !conn && meta.memberships && this.d.memberships) {
        this.d.memberships.restoreServer(srv.id, meta.memberships.filter((u) => !!accounts.get(u)), (meta.membershipHistory ?? []).filter((u) => !!accounts.get(u)));
      }
      // 참가 정보가 없는 항목(3.1.0 시절에 지운 서버, 서버째 다시 만들어진 채널 복원)으로 참가자 0명이 되면 되살린 기록의 글쓴이로 채운다
      if (!conn && !meta.memberships && this.d.memberships && this.d.memberships.membersOf(srv.id).length === 0) {
        const posters = new Set<string>();
        for (const ch of meta.channels ?? []) {
          try {
            for (const line of fs.readFileSync(this.logPathOf(meta, ch.id), "utf8").split("\n")) {
              if (!line) continue;
              try { const from = (JSON.parse(line) as { from?: unknown }).from; if (typeof from === "string" && accounts.get(from)) posters.add(from); } catch { /* 손상 줄 */ }
            }
          } catch { /* 로그 없음 */ }
        }
        if (posters.size) this.d.memberships.restoreServer(srv.id, [...posters], [...posters]);
      }
      trash.remove(meta.id);
      report.itemRemoved = true;
      if (conn) this.commsDeps().changed();
      return report;
    }
    if (meta.kind === "dm") {
      const { channelId, members, label } = meta.dm!;
      // 크래시 재실행 중 멤버가 사라졌으면 붙이지 않는다(setDm이 유령 계정을 만들지 않게) — 항목은 done으로 남겨 다시 시도.
      if (!this.memberOk(members[0]) || !this.memberOk(members[1])) {
        meta.state = "done";
        trash.writeMeta(meta);
        return report;
      }
      const file = `${channelId}.jsonl`;
      if (meta.files.includes(file)) trash.moveOut(meta.id, file, channels.pathOf("dm", channelId));
      dm.restore({ channelId, members: [members[0], members[1]], label });
      channels.register({ id: channelId, kind: "dm", label, members: [members[0], members[1]] });
      if (!isHumanId(members[0])) accounts.setDm(members[0], members[1], channelId); // 사람 쪽은 역색인 없음(유령 계정 방지)
      if (!isHumanId(members[1])) accounts.setDm(members[1], members[0], channelId);
      trash.remove(meta.id);
      report.itemRemoved = true;
      return report;
    }
    if (meta.kind === "account") {
      const uuid = meta.account!.uuid;
      // 계정이 없으면(처음 복원이든, 일부 복원 뒤 다시 삭제됐든) 원래 정보로 다시 만든다 —
      // 그러지 않으면 아래 setDm이 이름 없는 유령 계정을 만든다.
      if (!accounts.get(uuid)) {
        const rec = parseAccountRecord(trash.readFile(meta.id, "account.json"));
        const ok = rec && rec.uuid === uuid ? rec : null;
        // 안 읽은 곳부터 이어서(v3.2). 계정보다 먼저 적는다 — 사이에 꺼지면 계정이 없는 쪽으로 남아 다시 한다.
        if (ok?.read) readState.set(uuid, Object.entries(ok.read.channels));
        accounts.restore(ok ?? { uuid, name: meta.name, createdAt: meta.deletedAt });
      } else if (!meta.accountRestored) {
        // 지워진 사이 그 세션이 다시 들어와 새 계정이 된 경우: 더 앞선(덜 읽은) 위치로 되돌린다 — 겹쳐 받는 것은 괜찮고 잃는 것은 안 된다.
        const rec = parseAccountRecord(trash.readFile(meta.id, "account.json"));
        if (rec?.read && rec.uuid === uuid) {
          readState.set(uuid, Object.entries(rec.read.channels).filter(([c, m]) => {
            const cur = readState.mark(uuid, c);
            return cur === undefined || (typeof cur === "number" && typeof m === "number" && m < cur);
          }));
        }
      }
      // 계정을 되살리면 지울 때 빠진 서버에 다시 넣는다 — 그 사이 지워진 서버(리스트에 줄이 없음)는 빼고
      if (meta.memberships && this.d.memberships) {
        const ms = this.d.memberships;
        ms.restoreAccount(uuid, meta.memberships.filter((id) => ms.hasServer(id)), (meta.membershipHistory ?? []).filter((id) => ms.hasServer(id)));
      }
      const left: NonNullable<TrashMeta["dms"]> = [];
      for (const d of meta.dms ?? []) {
        const file = `${d.channelId}.jsonl`;
        const already = dm.get(d.channelId); // 크래시 재실행: 이미 붙인 DM
        const canAttach = already || (this.memberOk(d.peer) && !dm.findByPair(uuid, d.peer));
        if (!canAttach) {
          left.push(d);
          continue;
        }
        if (meta.files.includes(file)) trash.moveOut(meta.id, file, channels.pathOf("dm", d.channelId));
        if (!already) dm.restore({ channelId: d.channelId, members: [uuid, d.peer], label: d.label });
        channels.register({ id: d.channelId, kind: "dm", label: d.label, members: [uuid, d.peer] });
        accounts.setDm(uuid, d.peer, d.channelId);
        if (!isHumanId(d.peer)) accounts.setDm(d.peer, uuid, d.channelId);
        report.dmsRestored++;
      }
      report.dmsLeft = left.length;
      if (left.length === 0) {
        trash.remove(meta.id);
        report.itemRemoved = true;
        return report;
      }
      // account.json은 남겨 둔다: 계정이 다시 삭제된 뒤 남은 DM을 복원할 때 원래 이름으로 되살리기 위해.
      meta.accountRestored = true;
      meta.dms = left;
      meta.files = [...left.map((d) => `${d.channelId}.jsonl`), "account.json"].filter((f) => trash.has(meta.id, f));
      meta.state = "done";
      trash.writeMeta(meta);
      return report;
    }
    meta.state = "done";
    trash.writeMeta(meta);
    return report;
  }
}
