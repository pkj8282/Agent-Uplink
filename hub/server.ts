import net from "node:net";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { encodeFrame, FrameDecoder, FrameTooLargeError } from "../shared/framing.js";
import { renderViewerHtml, isAllowedHost } from "./viewer.js";
import { ViewerAuth } from "./viewerAuth.js";
import { loadConfig, saveConfig, Config, LEGACY_DELETE_TARGETS, legacyAllow, type DeletePerms } from "./config.js";
import { verifyAdminToken } from "./adminKey.js";
import { LockManager, gateFor, type LockReply } from "./lock.js";
import { RegistryLockStore } from "./lockStore.js";
import { windowsHello } from "./hello.js";
import { matchTotp, base32Decode, isTotpSecret, newTotpSecret } from "./totp.js";
import { secureDataDir, SecureDeps } from "./secure.js";
import { newNonce, isNonce, clientProof, hubProof, proofEquals } from "../shared/auth.js";
import { ChannelStore } from "./channels.js";
import { AccountStore } from "./accounts.js";
import { ReadState } from "./readState.js";
import { WikiError, WikiStore } from "./wiki/store.js";
import { WikiOps } from "./wiki/ops.js";
import type { WikiReply } from "../shared/wiki.js";
import { LEGACY_DIR, legacyUnread, retireLegacy } from "./legacyInbox.js";
import { DmStore } from "./dm.js";
import { HUMAN_ID, isHumanId } from "./human.js";
import { HumanReadStore } from "./humanRead.js";
import { NoticeStore, type NoticeWhat } from "./notices.js";
import { ServerStore } from "./servers.js";
import { MembershipStore } from "./memberships.js";
import { nameKey, validateName } from "./names.js";
import { isSafeAccountId, isUuid } from "./ids.js";
import { TrashStore, type TrashMeta } from "./trash.js";
import { oneLine } from "../shared/controlChars.js";
import { TrashOps } from "./trashOps.js";
import { rebuildDmIndex } from "./recovery.js";
import { hubMsg, type HubKey } from "./messages.js";
import { effectiveLang, type Lang } from "../shared/i18n.js";
import { currentLang } from "../shared/langConfig.js";
import { SecurityLog } from "./securityLog.js";
import { StorageError } from "./connection/storage/backend.js";
import { parseRepo } from "./connection/storage/github.js";
import { parseSupabaseUrl } from "./connection/storage/supabase.js";
import { ConnectionManager } from "./connection/manager.js";
import type { CaseChoice, GovCommand } from "./connection/mesh/governance.js";
import type { StorageConfig } from "./connection/storage/uploader.js";
import { isProfileId } from "../shared/cryptoProfile.js";
import {
  MAGIC,
  PROTOCOL_VERSION,
  LOBBY_CHANNEL_ID,
  HUMAN_WIRE_ID,
  MAX_TEXT_LENGTH,
  MAX_READ_LIMIT,
  MAX_STORED_TEXT_LENGTH,
  NAME_MAX,
  Channel,
  InboxItem,
  Message,
  MessageRef,
  Request,
  Response,
} from "../shared/protocol.js";

export interface HubLimits {
  maxConnections: number;
  authTimeoutMs: number;
  maxSse: number;
}
// 로컬 대량 연결로 Hub를 점유하지 못하게(정상 사용은 세션 수 + 관리 앱 정도).
export const DEFAULT_LIMITS: HubLimits = { maxConnections: 64, authTimeoutMs: 10_000, maxSse: 16 };

/** 통신 연결이 살아 있는지(v3.0) — 통신 서버가 리스닝 중이거나 참여 공간 하나라도 연결됨. */
export interface ConnStatusSource {
  hasLiveConnection(): boolean;
}

export interface HubOptions {
  tcpPort: number;
  httpPort: number;
  dataDir: string;
  idleShutdownMs: number;
  limits?: Partial<HubLimits>;
  /** 통신 참여 재접속 간격(시험용, v3.0). */
  connBackoffMs?: number[];
  /** 시험 전용: 저장소 API 주소(가짜 GitHub). */
  storageApiBase?: string;
  /** 시험 전용: Supabase 주소로 http 가짜 서버를 허용. */
  supabaseInsecureForTest?: boolean;
  /** 시험 전용: 방식 1 공간 저장소(가짜). */
  space1BackendForTest?: (repo: string) => import("./connection/storage/backend.js").StorageBackend;
  /** 관리 잠금 상태를 읽고 쓰는 곳. 생략하면 HKLM(시험은 메모리 저장소를 준다). */
  lockStore?: import("./lockStore.js").LockStore;
  /** 시험 전용: Windows 확인 창 대신. */
  helloVerifier?: import("./hello.js").HelloVerifier;
}

interface Waiter {
  resolve: (items: InboxItem[]) => void;
  timer: NodeJS.Timeout;
}

/** 연결 1개의 로그인 상태. 집합으로 모아 online·독점 판정에 쓴다. */
interface ConnState {
  uuid: string | null;
  waiter: Waiter | null;
  sessionToken: string | null;
  hubNonce: string | null; // hello가 준 nonce(auth 1회에 소진)
  authed: boolean; // v3 핸드셰이크 통과
  closed: boolean; // auth 실패로 닫는 중 — 이후 요청 무시
  helloPending: boolean; // 보안 준비 전 응답을 기다리는 hello가 있음(연결당 하나만)
}

export { HUMAN_ID };

/** 사용자 DM(사람 ↔ AI 하나, 채팅 DM 1단계)인가. 참가자 자리에 사람(HUMAN_ID)이 있다. */
export function isUserDm(ch: Channel): boolean {
  return ch.kind === "dm" && !!ch.members?.some(isHumanId);
}

/** 사람이 글을 쓸 수 있는 대화: 로비, 이 PC의 서버 채널, 다른 PC와 이어진 채널(통신 r:·내 통신·망 거울 m.·공간 거울 s1:, 채팅 4단계), 사용자 DM(DM 1단계). AI끼리 DM은 아니다. */
export function humanCanWrite(ch: Channel): boolean {
  return ch.kind === "server" || isUserDm(ch);
}

/** 사람 글을 고치거나 지울 수 있는 대화: 이 PC 안에서만 오가는 대화(다른 PC에 고침을 반영할 길이 없다). */
export function humanCanEdit(ch: Channel): boolean {
  return humanCanWrite(ch) && ch.area !== "connection" && !ch.id.startsWith("r:") && !ch.id.startsWith("m.") && !(ch.serverId ?? "").startsWith("s1:");
}

// Hub가 받는 요청 프레임 상한(정상 요청은 수 KB, 메시지 본문 상한 64K자 ≈ 최대 192KB).
export const MAX_REQUEST_FRAME = 1024 * 1024;

/** AI 지우기 한도(item 12, 주인 확정 F6): 계정마다 1분에. */
const DELETE_PER_MINUTE = 10;

export class Hub {
  protected opts: HubOptions;
  protected config!: Config;
  protected limits: HubLimits;
  protected channels!: ChannelStore;
  protected accounts!: AccountStore;
  /** 유니코드 스테가노그래피 감독 기록(v2.1.2) — 스토어보다 먼저 만든다. */
  protected security!: SecurityLog;
  /** 계정별 읽은 위치(v3.2) — 글은 채널 기록에만 있다. */
  protected readState!: ReadState;
  /** Wiki(v3.3) — 꺼져 있어도 휴지통 복원을 위해 만들어 둔다(파일은 쓸 때만 생긴다). */
  protected wiki!: WikiStore;
  private wikiOps!: WikiOps;
  protected dm!: DmStore;
  private humanRead!: HumanReadStore;
  private readonly deleteLog = new Map<string, number[]>();
  /** AI가 지운 때(최근 100개) — 관리 앱 아래 줄 "AI가 지운 것 n"(item 12). 시작 때 휴지통에서 한 번 채우고, 그 뒤로는 새 항목마다. */
  private aiDeletes: number[] = [];
  private notices!: NoticeStore;
  protected servers!: ServerStore;
  /** 서버 참가자 종합 리스트(v3.1.1) — 계정·서버와 따로 된 저장소. */
  protected memberships!: MembershipStore;
  protected trash!: TrashStore;
  protected trashOps!: TrashOps;
  private adminKey: string | null = null;
  private clientKey: string | null = null;
  private isReady = false;
  /** 보안 준비(secure()) 완료. 실패하면 reject — hello가 사유를 돌려준다. */
  readonly ready: Promise<void>;
  private markReady!: () => void;
  private markFailed!: (e: Error) => void;
  private tcp: net.Server;
  private http: http.Server;
  private sseClients = new Set<http.ServerResponse>();
  private viewerAuth = new ViewerAuth();
  /** 관리 잠금(admin.key 2차 인증). 기본 꺼짐. */
  private readonly lock: LockManager;
  private httpListening = false;
  private connections = new Set<net.Socket>();
  private waiters = new Map<string, Set<Waiter>>(); // uuid → 대기자들
  private idleTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connStates = new Set<ConnState>();
  private stateBySock = new Map<net.Socket, ConnState>(); // 삽입 순 = 오래된 순
  /** 통신 연결 상태(v3.0) — 새 연결 계정 로그인 조건. 통신 관리자가 붙기 전에는 항상 연결 없음. */
  protected connStatus: ConnStatusSource = { hasLiveConnection: () => false };
  /** 통신 관리자(v3.0). 데이터 적재 때 만든다 — 통신 설정이 없으면 아무 일도 하지 않는다. */
  conn!: ConnectionManager;

  setConnStatusSource(src: ConnStatusSource): void {
    this.connStatus = src;
  }

  constructor(opts: HubOptions) {
    this.ready = new Promise<void>((res, rej) => { this.markReady = res; this.markFailed = rej; });
    this.ready.catch(() => { /* 실패는 hello 응답과 index.ts가 다룬다 */ });
    this.opts = opts;
    this.limits = { ...DEFAULT_LIMITS, ...opts.limits };
    this.lock = new LockManager(opts.lockStore ?? new RegistryLockStore(), opts.helloVerifier ?? windowsHello);
    this.tcp = net.createServer((sock) => this.onConnection(sock));
    this.http = http.createServer((req, res) => this.onHttp(req, res));
  }

  /** 표시 언어. 데이터 적재 전(보안 준비 중)에는 파일에서 읽는다 — 값은 ko/en 선택에만 쓰인다. */
  protected lang(): Lang {
    return this.config ? effectiveLang(this.config.language) : currentLang(this.opts.dataDir);
  }

  /** 현재 언어의 문구. params는 키별 함수 인자. */
  protected msg(key: HubKey, params?: object): string {
    return hubMsg(this.lang(), key, params);
  }

  /** 이름 요청의 감독(validateName에 넘긴다). */
  private nameGuard(where: string, account: unknown): (s: string) => string {
    return (s) => this.security.guard(s, { source: "request", where, field: "name", ...(typeof account === "string" ? { account } : {}) });
  }

  /** 오류 응답: 판단용 code와 표시용 문구. */
  protected err(code: string, key: HubKey, params?: object): { ok: false; code: string; error: string } {
    return { ok: false, code, error: this.msg(key, params) };
  }

  /** 데이터 폴더를 잠그고 키를 준비한 뒤 데이터를 적재한다. 끝나야 hello에 답한다. 실패하면 던지고 hello는 secure_setup_failed. */
  async secure(deps?: SecureDeps): Promise<void> {
    try {
      const k = await secureDataDir(this.opts.dataDir, deps, this.lang());
      this.clientKey = k.clientKey;
      this.adminKey = k.adminKey;
      // 데이터 폴더를 읽고 쓰는 일은 권한 잠금·소유자 검사가 끝난 뒤에만 한다(남의 폴더를 건드리지 않게).
      this.loadData();
      this.isReady = true;
      this.markReady();
      // 통신(v3.0): 설정이 있을 때만 리스너·참여 연결을 연다. 실패해도 로컬 Hub는 계속 동작한다.
      try {
        await this.conn.start();
      } catch (e) {
        process.stderr.write(`${this.msg("log_conn_start_failed", { detail: (e as Error).message })}\n`);
      }
    } catch (e) {
      this.markFailed(e as Error);
      throw e;
    }
  }

  private loadData(): void {
    this.config = loadConfig(this.opts.dataDir);
    this.security = new SecurityLog({ dir: this.opts.dataDir });
    const guard = this.security.guard;
    this.channels = new ChannelStore({ dir: this.opts.dataDir, guard });
    this.accounts = new AccountStore({ dir: this.opts.dataDir, guard });
    this.readState = new ReadState({
      dir: this.opts.dataDir,
      onCorrupt: (uuid) => process.stderr.write(`${this.msg("log_readstate_reset", { file: path.join(this.opts.dataDir, "readstate", `${uuid}.json`) })}\n`),
    });
    this.dm = new DmStore({ dir: this.opts.dataDir, guard });
    this.humanRead = new HumanReadStore(this.opts.dataDir);
    this.notices = new NoticeStore(this.opts.dataDir);
    this.servers = new ServerStore({ dir: this.opts.dataDir, guard });
    this.memberships = new MembershipStore({ dataDir: this.opts.dataDir });
    // 손상 원본을 백업하지 못해 이번 실행 동안 저장을 멈춘 색인은 알린다 — 이 실행에서 만든 DM·서버는 재시작 뒤 남지 않는다(v2.1.3).
    for (const [store, sub] of [[this.dm, "dm"], [this.servers, "servers"]] as const) {
      if (store.saveBlocked) {
        process.stderr.write(`${this.msg("log_index_save_blocked", { file: path.join(this.opts.dataDir, sub, "index.json") })}\n`);
      }
    }
    if (this.memberships.saveBlocked) process.stderr.write(`${this.msg("log_index_save_blocked", { file: path.join(this.opts.dataDir, "memberships.json") })}\n`);
    // 통신 관리자는 휴지통보다 먼저 만든다 — 통신 항목의 크래시 재실행(recoverPending)이 통신 저장소를 쓴다. 생성자는 파일을 건드리지 않는다.
    this.conn = new ConnectionManager({
      dataDir: this.opts.dataDir,
      accounts: this.accounts,
      channels: this.channels,
      guard: this.security.guard,
      deliver: (ch, msg) => this.notify(ch, msg),
      markAllRead: (channelId) => this.markAllRead(channelId),
      ...(this.opts.connBackoffMs ? { backoffMs: this.opts.connBackoffMs } : {}),
      ...(this.opts.storageApiBase ? { storageApiBase: this.opts.storageApiBase } : {}),
      ...(this.opts.supabaseInsecureForTest ? { supabaseInsecureForTest: true } : {}),
      ...(this.opts.space1BackendForTest ? { space1BackendForTest: this.opts.space1BackendForTest } : {}),
      localServer: (id) => {
        const s = this.servers.getServer(id);
        return s ? { name: s.name, channels: s.channels.map((c) => ({ channelId: c.id, name: c.name })) } : null;
      },
    });
    this.trash = new TrashStore({ dir: this.opts.dataDir });
    this.aiDeletes = this.trash.list().filter((t) => t.deletedBy === "mcp").map((t) => t.deletedAt).sort((a, b) => a - b).slice(-100);
    this.trash.onCreate = (m) => { if (m.deletedBy === "mcp") this.aiDeletes = [...this.aiDeletes, m.deletedAt].slice(-100); };
    this.wiki = new WikiStore({ dataDir: this.opts.dataDir, guard });
    this.wikiOps = new WikiOps({
      store: this.wiki,
      guard: (s, field, account, keepLineBreaks) => guard(s, { source: "request", where: "wiki", field, account, keepLineBreaks }),
      remove: (uuid) => this.trashOps.deleteWiki(uuid, "mcp"),
    });
    this.trashOps = new TrashOps({
      dataDir: this.opts.dataDir, servers: this.servers, dm: this.dm, accounts: this.accounts,
      channels: this.channels, readState: this.readState, trash: this.trash,
      maxChannelsPerServer: () => this.config.maxChannelsPerServer,
      lang: () => this.lang(),
      comms: () => this.conn.trashDeps(),
      memberships: this.memberships,
      wiki: this.wiki,
      humanName: () => this.humanName(),
    });
    // 크래시로 중단된 삭제·복원을 먼저 마무리한다 — 이후 DM 재조정이 삭제 중이던 계정을 되살리지 않도록.
    this.trashOps.recoverPending();
    if (this.dm.corrupt) rebuildDmIndex(this.accounts, this.dm, this.channels);
    // 1단계 검증용 lobby 채널(전체 공개)
    this.channels.register({ id: LOBBY_CHANNEL_ID, kind: "server", label: "main/lobby", members: null });
    // 재시작 시 기존 DM 채널을 복원(라우팅)하고, dm/index.json을 권위로 삼아
    // 양쪽 계정의 역색인을 재조정한다(크래시로 한쪽이 누락됐어도 복구).
    for (const rec of this.dm.all()) {
      const [a, b] = rec.members;
      this.channels.register({ id: rec.channelId, kind: "dm", label: rec.label, members: [a, b] });
      // 사람 쪽은 계정이 아니라 역색인을 두지 않는다(setDm이 유령 계정을 만든다)
      if (!isHumanId(a)) this.accounts.setDm(a, b, rec.channelId);
      if (!isHumanId(b)) this.accounts.setDm(b, a, rec.channelId);
    }
    this.refreshUserDmLabels(); // 꺼져 있는 동안 이름이 바뀌었으면
    // 사람이 읽은 위치가 없는 사용자 DM(3단계 전에 만든 것·기록 손상)은 지금 끝부터 센다 — 옛 글이 한꺼번에 안 읽은 글이 되지 않게
    for (const rec of this.dm.all()) if (rec.members.some(isHumanId) && this.humanRead.get(rec.channelId) === undefined) this.humanRead.advance(rec.channelId, this.channels.lastSeq(rec.channelId));
    // 서버 채널 복원(전체 공개)
    for (const c of this.servers.allChannels()) {
      this.channels.register({ id: c.channelId, kind: "server", label: `${c.serverName}/${c.channelName}`, members: null, serverId: c.serverId });
    }
    // 참가자 리스트가 없거나 손상됐으면(3.1.0에서 올라옴) 채널 기록에 글을 쓴 계정을 그 서버 참가자로 한 번 채운다(사용자 결정 A).
    if (this.memberships.fresh) this.seedMemberships();
    // 이전 버전 삭제·크래시로 남은 로그를 휴지통으로(손상된 서버 인덱스면 서버 쪽은 건너뜀 — 손으로 되살릴 여지)
    this.trashOps.sweepOrphans({ servers: !this.servers.sweepBlocked, dm: true });
    this.migrateLegacyInbox();
    this.settlePositions();
    this.channels.onRegister = (ch) => this.channelAppeared(ch);
    this.security.finishStartupScan();
    this.setConnStatusSource(this.conn);
  }

  /** 통신 관리 op(v3.0, 관리 토큰 확인 뒤에만 호출). MCP 세션은 쓸 수 없다. */
  private async connAdmin(q: { op: string } & Record<string, unknown>): Promise<Omit<Response, "id"> & Record<string, unknown>> {
    const c = this.conn;
    const fail = (code: string, key: HubKey, params?: object) => this.err(code, key, params);
    const thrown = (e: unknown) => {
      const code = (e as Error).message;
      if (code === "name_invalid") return fail("name_invalid", "name_invalid", { kind: "account", max: NAME_MAX });
      if (code === "server_not_enabled" || code === "server_not_found") return fail(code, code === "server_not_enabled" ? "server_not_enabled" : "server_not_found", { id: q.serverId });
      if (code === "server_not_configured") return fail("server_not_enabled", "server_not_enabled");
      if (e instanceof StorageError) return fail(e.code, "storage_failed", { code: e.code });
      if (code === "storage_not_configured") return fail(code, "storage_not_configured");
      if (/^(invite_|space1_|space_not_found|recovery_key_invalid|restore_empty)/.test(code)) return fail(code, "conn_op_failed", { code });
      return fail("conn_op_failed", "conn_op_failed", { code: (e as NodeJS.ErrnoException).code ?? code });
    };
    try {
      switch (q.op) {
        case "admin_conn_status":
          return { ok: true, ...c.status() };
        case "admin_conn_set_user":
          return { ok: true, name: c.setUserName(String(q.name ?? "")) };
        case "admin_conn_enable_server": {
          const port = q.port;
          if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) return fail("port_invalid", "port_invalid");
          if (!isProfileId(q.profile)) return fail("profile_invalid", "profile_invalid");
          const bindHost = typeof q.bindHost === "string" && q.bindHost.length > 0 && q.bindHost.length <= 255 ? q.bindHost : undefined;
          const actual = await c.enableServer({ port, profile: q.profile, spaceName: String(q.spaceName ?? ""), burnOnJoin: q.burnOnJoin === true /* 설계: 파기는 사용자가 켰을 때만 */, ...(bindHost ? { bindHost } : {}) });
          return { ok: true, port: actual };
        }
        case "admin_conn_disable_server":
          await c.disableServer();
          return { ok: true };
        case "admin_conn_create_server":
          return { ok: true, serverId: c.createCommsServer(String(q.name ?? "")) };
        case "admin_conn_create_channel":
          return { ok: true, channelId: c.createCommsChannel(String(q.serverId ?? ""), String(q.name ?? "")) };
        case "admin_conn_set_shared": {
          const ids = q.serverIds;
          if (!Array.isArray(ids) || ids.length > 100 || !ids.every((x) => typeof x === "string")) return fail("shared_invalid", "shared_invalid");
          c.setShared(ids as string[]);
          return { ok: true };
        }
        case "admin_conn_create_invite": {
          const host = q.host;
          if (typeof host !== "string" || host.trim().length === 0 || host.length > 253) return fail("host_invalid", "host_invalid");
          const ms = q.expiresInMs;
          if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1 || ms > 30 * 24 * 3600_000) return fail("expires_invalid", "expires_invalid");
          const label = typeof q.label === "string" ? q.label : "";
          return { ok: true, ...c.createInvite(label, host.trim(), ms) };
        }
        case "admin_conn_join": {
          const r = await c.join(String(q.code ?? ""));
          return r.ok ? { ok: true, spaceId: r.spaceId } : fail(r.code, "conn_op_failed", { code: r.code });
        }
        case "admin_conn_storage_set": {
          const s = this.parseStorageInput(q, true);
          if (!s) return fail("storage_config_invalid", "storage_config_invalid");
          const r = await c.storageSet(s.cfg, s.token);
          return { ok: true, recoveryKey: r.recoveryKey };
        }
        // 다른 PC 백업 복원(v3.0 7단계): 토큰·복구 키는 이 요청 동안만 쓰고 저장하지 않는다.
        case "admin_conn_storage_restore_scan": {
          const s = this.parseStorageInput(q, false);
          if (!s || typeof q.recoveryKey !== "string" || q.recoveryKey.length > 200) return fail("storage_config_invalid", "storage_config_invalid");
          return { ok: true, candidates: await c.restoreScan(s.cfg, s.token, q.recoveryKey) };
        }
        case "admin_conn_storage_restore": {
          const s = this.parseStorageInput(q, false);
          const idOk = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
          if (!s || typeof q.recoveryKey !== "string" || q.recoveryKey.length > 200 || !idOk(q.spaceId) || !idOk(q.hubId)) return fail("storage_config_invalid", "storage_config_invalid");
          return { ok: true, ...(await c.restore(s.cfg, s.token, q.recoveryKey, { spaceId: q.spaceId as string, hubId: q.hubId as string }, String(q.serverName ?? ""))) };
        }
        case "admin_conn_storage_prune_set": {
          const days = q.days ?? 30;
          if (typeof q.enabled !== "boolean" || typeof days !== "number" || !Number.isInteger(days) || days < 7 || days > 365) return fail("storage_config_invalid", "storage_config_invalid");
          c.uploader.setPrune({ enabled: q.enabled, days });
          return { ok: true, storage: c.uploader.status() };
        }
        case "admin_conn_storage_status":
          return { ok: true, storage: c.uploader.status() };
        // 응답의 messages는 개수(숫자) — 프로토콜 Response.messages(메시지 배열)와 이름만 같아 타입을 넓힌다.
        case "admin_conn_storage_upload_now":
          return { ok: true, ...(await c.uploader.uploadNow()) } as unknown as Omit<Response, "id">;
        case "admin_conn_storage_verify":
          return { ok: true, ...(await c.uploader.verify()) } as unknown as Omit<Response, "id">;
        case "admin_conn_storage_clear":
          c.uploader.clear();
          return { ok: true };
        case "admin_conn_delete_channel": {
          const before = this.beforeDelete([String(q.channelId ?? "")]);
          if (!this.trashOps.deleteCommsChannel(String(q.channelId ?? ""), "admin")) return fail("channel_not_found", "channel_not_found", { id: q.channelId });
          this.noticeChange("deleted", "channel", before);
          return { ok: true };
        }
        case "admin_conn_delete_server": {
          const srv = c.trashDeps().store(false)?.getServer(String(q.serverId ?? ""));
          const before = srv ? this.beforeDelete(srv.channels.map((x) => x.id), undefined, srv.name) : null;
          if (!this.trashOps.deleteCommsServer(String(q.serverId ?? ""), "admin")) return fail("server_not_found", "server_not_found", { id: q.serverId });
          this.noticeChange("deleted", "server", before);
          return { ok: true };
        }
        // ───── 방식 1 공간(v3.0 4단계, GitHub만) ─────
        case "admin_conn_s1_create": {
          const repo = q.repo;
          const tok = q.ghToken;
          const interval = q.intervalSec ?? 30;
          const branch = q.branch;
          const ok = typeof repo === "string" && parseRepo(repo) !== null && typeof tok === "string" && tok.length > 0 && tok.length <= 500 && !/\s/.test(tok)
            && typeof q.localServerId === "string" && typeof interval === "number" && Number.isInteger(interval) && interval >= 10 && interval <= 600
            && (branch === undefined || (typeof branch === "string" && /^[\w./-]{1,255}$/.test(branch)));
          if (!ok) return fail("space1_config_invalid", "conn_op_failed", { code: "space1_config_invalid" });
          const id = await c.space1Create({ spaceName: String(q.spaceName ?? ""), localServerId: q.localServerId as string, repo: repo as string, ...(branch ? { branch: branch as string } : {}), token: tok as string, intervalSec: interval as number });
          return { ok: true, spaceId: id };
        }
        case "admin_conn_s1_invite": {
          const ms = q.expiresInMs;
          if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1 || ms > 30 * 24 * 3600_000) return fail("expires_invalid", "expires_invalid");
          return { ok: true, code: c.space1Invite(String(q.spaceId ?? ""), String(q.label ?? ""), ms) };
        }
        case "admin_conn_s1_join": {
          const tok = q.ghToken;
          if (typeof q.code !== "string" || q.code.length > 8192 || typeof tok !== "string" || tok.length === 0 || tok.length > 500 || /\s/.test(tok)) return fail("space1_config_invalid", "conn_op_failed", { code: "space1_config_invalid" });
          return { ok: true, spaceId: await c.space1Join(q.code, tok) };
        }
        case "admin_conn_s1_revoke":
          return (await c.space1Revoke(String(q.spaceId ?? ""), String(q.hubId ?? ""))) ? { ok: true } : fail("member_not_found", "member_not_found");
        case "admin_conn_s1_status":
          return { ok: true, spaces: c.space1Status() };
        case "admin_conn_s1_sync_now":
          return { ok: true, space: await c.space1SyncNow(String(q.spaceId ?? "")) };
        case "admin_conn_s1_leave":
          c.space1Leave(String(q.spaceId ?? ""));
          return { ok: true };
        case "admin_conn_revoke":
          return c.revoke(String(q.memberId ?? "")) ? { ok: true } : fail("member_not_found", "member_not_found");
        // ── 방식 3(서버끼리 망) ──
        case "admin_conn_mesh_invite": {
          const host = q.host;
          if (typeof host !== "string" || host.trim().length === 0 || host.length > 253) return fail("host_invalid", "host_invalid");
          const ms = q.expiresInMs;
          if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1 || ms > 30 * 24 * 3600_000) return fail("expires_invalid", "expires_invalid");
          return { ok: true, ...c.meshInvite(typeof q.label === "string" ? q.label : "", host.trim(), ms) };
        }
        case "admin_conn_mesh_join": {
          const r = await c.meshJoin(String(q.code ?? ""));
          return r.ok ? { ok: true, spaceId: r.spaceId } : fail(r.code, "conn_op_failed", { code: r.code });
        }
        case "admin_conn_mesh_remove":
          return c.meshRemove(String(q.spaceId ?? "")) ? { ok: true } : fail("link_not_found", "conn_op_failed", { code: "link_not_found" });
        case "admin_conn_mesh_set_shared": {
          const ids = q.serverIds;
          if (!Array.isArray(ids) || ids.length > 100 || !ids.every((x) => typeof x === "string")) return fail("shared_invalid", "shared_invalid");
          c.meshSetShared(ids as string[]);
          return { ok: true };
        }
        case "admin_conn_mesh_set_case":
          c.meshSetCase(q.choice as CaseChoice);
          return { ok: true };
        case "admin_conn_mesh_coordinator":
          c.meshCoordinator(q.on === true);
          return { ok: true };
        case "admin_conn_mesh_accept":
          c.meshAccept(typeof q.spaceId === "string" ? q.spaceId : null);
          return { ok: true };
        case "admin_conn_mesh_server_accept":
          return c.meshAcceptServer(String(q.origin ?? "")) ? { ok: true } : fail("link_not_found", "conn_op_failed", { code: "link_not_found" });
        case "admin_conn_mesh_server_reject":
          return c.meshRejectServer(String(q.origin ?? "")) ? { ok: true } : fail("link_not_found", "conn_op_failed", { code: "link_not_found" });
        case "admin_conn_mesh_verify_create":
          return { ok: true, code: c.meshVerifyCreate(typeof q.label === "string" ? q.label : "") };
        case "admin_conn_mesh_verify_register": {
          const r = c.meshVerifyRegister(String(q.code ?? ""));
          return r.ok ? { ok: true } : fail(r.code, "conn_op_failed", { code: r.code });
        }
        case "admin_conn_mesh_verify_delete":
          return c.meshVerifyDelete(q.kind === "held" ? "held" : "managed", String(q.cid ?? "")) ? { ok: true } : fail("link_not_found", "conn_op_failed", { code: "link_not_found" });
        case "admin_conn_mesh_command":
          c.meshCommand(q.cmd as GovCommand);
          return { ok: true };
        case "admin_conn_mesh_status":
          return { ok: true, mesh: c.meshStatus() };
        default:
          return fail("unknown_op", "unknown_op");
      }
    } catch (e) {
      return thrown(e);
    }
  }

  /** 저장소 연결 입력(GitHub: repo·ghToken·branch / Supabase: url·key·bucket). withInterval=false면 주기는 검사하지 않음(복원). 틀리면 null. */
  private parseStorageInput(q: Record<string, unknown>, withInterval: boolean): { cfg: StorageConfig; token: string } | null {
    const interval = q.intervalMin ?? 5;
    const intervalOk = !withInterval || (typeof interval === "number" && Number.isInteger(interval) && interval >= 1 && interval <= 60);
    if (!intervalOk) return null;
    const intervalMin = withInterval ? (interval as number) : 5;
    if (q.kind === "supabase") {
      // Supabase: 프로젝트 주소(https://<ref>.supabase.co), secret key, 버킷(기본 agent-uplink). 키는 응답·기록에 되돌려 쓰지 않는다.
      const key = q.key;
      const bucket = q.bucket ?? "agent-uplink";
      const url = typeof q.url === "string" ? (this.opts.supabaseInsecureForTest ? q.url.trim().replace(/\/+$/, "") : parseSupabaseUrl(q.url)) : null;
      const ok = !!url && typeof key === "string" && key.length > 0 && key.length <= 1000 && !/\s/.test(key)
        && typeof bucket === "string" && /^[a-z0-9][a-z0-9._-]{0,62}$/.test(bucket);
      return ok ? { cfg: { kind: "supabase", url: url!, bucket: bucket as string, intervalMin }, token: key as string } : null;
    }
    // 관리 토큰 칸(token)과 겹치지 않게 저장소 토큰은 ghToken. 토큰은 응답·기록에 되돌려 쓰지 않는다.
    const tok = q.ghToken;
    const branch = q.branch;
    const ok = q.kind === "github" && typeof q.repo === "string" && parseRepo(q.repo) !== null
      && typeof tok === "string" && tok.length > 0 && tok.length <= 500 && !/\s/.test(tok)
      && (branch === undefined || (typeof branch === "string" && /^[\w./-]{1,255}$/.test(branch)));
    return ok ? { cfg: { kind: "github", repo: q.repo as string, ...(branch ? { branch: branch as string } : {}), intervalMin }, token: tok as string } : null;
  }

  /** 시험용: 채널이 등록돼 있는가. */
  hasChannelForTest(id: string): boolean {
    return !!this.channels?.getChannel(id);
  }

  startTcp(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onErr = (e: Error) => reject(e);
      this.tcp.once("error", onErr);
      this.tcp.listen(this.opts.tcpPort, "127.0.0.1", () => {
        this.tcp.off("error", onErr);
        resolve();
      });
    });
  }

  get tcpAddress(): { port: number } {
    const a = this.tcp.address();
    return a && typeof a === "object" ? { port: a.port } : { port: this.opts.tcpPort };
  }

  startHttp(): Promise<void> {
    return new Promise((resolve) => {
      this.http.once("error", () => resolve()); // 뷰어 포트 실패는 치명적이지 않다
      this.http.listen(this.opts.httpPort, "127.0.0.1", () => { this.httpListening = true; resolve(); });
    });
  }

  get httpAddress(): { port: number } {
    const a = this.http.address();
    return a && typeof a === "object" ? { port: a.port } : { port: this.opts.httpPort };
  }

  private onHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    // DNS rebinding 방어: 공격자 도메인이 127.0.0.1로 재바인딩돼도 Host가 다르므로 거부한다.
    if (!isAllowedHost(req.headers.host, this.httpAddress.port)) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }
    if (!this.isReady) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "1" });
      res.end(this.msg("http_not_ready"));
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/favicon.ico") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.pathname === "/") {
      // 뷰어 껍데기(데이터 없음). 페이지 스크립트가 #t= 티켓을 /session으로 바꾸고, 세션이 없으면 여는 법을 안내한다.
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(renderViewerHtml(this.lang(), this.config.wiki));
      return;
    }
    if (url.pathname === "/session") {
      const session = this.viewerAuth.redeem(url.searchParams.get("t"));
      if (!session) {
        this.viewerUnauthorized(res);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ session }));
      return;
    }
    if (url.pathname !== "/events" && url.pathname !== "/accounts" && !(url.pathname === "/wiki" && this.config.wiki)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    if (!this.viewerAuth.hasSession(url.searchParams.get("s"))) {
      this.viewerUnauthorized(res);
      return;
    }
    if (url.pathname === "/wiki") {
      this.wikiHttp(url, res);
      return;
    }
    if (url.pathname === "/events") {
      if (this.sseClients.size >= this.limits.maxSse) {
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(this.msg("http_too_many_viewers"));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      // 실시간 메시지(pushSse)와 같은 모양으로 보낸다 — 라벨이 없으면 뷰어가 채널 ID로 대신 표시해 lobby가 두 이름으로 갈린다.
      const lobbyLabel = this.channels.getChannel(LOBBY_CHANNEL_ID)?.label ?? LOBBY_CHANNEL_ID;
      const history = this.channels
        .recent(LOBBY_CHANNEL_ID, 200)
        .map((m) => ({ ts: m.ts, channelId: m.channelId, fromUuid: m.from, fromName: m.fromName, text: m.text, channelLabel: lobbyLabel }));
      res.write(`event: init\ndata: ${JSON.stringify(history)}\n\n`);
      this.sseClients.add(res);
      this.cancelIdle();
      const drop = () => {
        this.sseClients.delete(res);
        this.maybeIdle(); // 이미 다른 경로(pushSse)가 지웠어도 유휴 여부는 다시 판단한다
      };
      req.on("close", drop);
      res.on("error", drop);
    } else {
      const list = this.accounts.list().map((a) => ({
        uuid: a.uuid,
        name: a.name,
        description: a.description ?? "",
        online: this.isOnline(a.uuid),
      }));
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(JSON.stringify(list));
    }
  }

  /** 사람이 보는 Wiki(브라우저 뷰어·새 UI)의 읽기: 명령 셋만, 고치기·지우기는 없다. */
  private wikiRead(op: unknown, q: unknown, session: object): WikiReply {
    if (!["explore", "search", "read"].includes(op as string) || !q || typeof q !== "object" || Array.isArray(q)) throw new WikiError("wiki_where_invalid");
    return this.wikiOps.run(`wiki_${op as string}`, q as Record<string, unknown>, { uuid: "viewer", name: "viewer", session, allowDelete: false });
  }

  private wikiHttp(url: URL, res: http.ServerResponse): void {
    const op = url.searchParams.get("op") ?? "";
    let body: object, status = 200;
    try {
      const q: unknown = JSON.parse(url.searchParams.get("q") ?? "{}");
      body = this.wikiRead(op, q, res);
    } catch (e) {
      status = 400;
      body = e instanceof WikiError ? this.err(e.code, e.code as HubKey, e.params) : this.err("io_error", "io_error", { detail: (e as Error).message });
    }
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  }

  private viewerUnauthorized(res: http.ServerResponse): void {
    res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("");
  }

  private pushSse(label: string, m: { ts: number; channelId: string; from: string; fromName: string; text: string }): void {
    const { from, ...rest } = m;
    const data = `data: ${JSON.stringify({ ...rest, fromUuid: from, channelLabel: label })}\n\n`;
    for (const res of this.sseClients) {
      if (res.writableEnded || res.destroyed) {
        this.sseClients.delete(res);
        continue;
      }
      try {
        res.write(data);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  stop(): void {
    this.stopped = true;
    void this.conn?.stop();
    this.cancelIdle();
    this.tcp.close();
    this.http.close();
    for (const res of this.sseClients) res.end();
    this.sseClients.clear();
    // close()는 그 순간 쉬는 연결만 닫는다 — 방금 끝낸 SSE 연결은 keep-alive로 남아, 뷰어의 재접속·주기 요청이
    // 그 연결을 재사용하면 닫힌 Hub가 계속 응답하고 프로세스도 끝나지 않는다. 남은 연결을 모두 닫는다.
    this.http.closeAllConnections();
    for (const s of this.connections) s.destroy();
    this.connections.clear();
  }

  private onConnection(sock: net.Socket): void {
    if (this.connections.size >= this.limits.maxConnections) {
      // 상한이 찼으면 가장 오래된 무인증 연결을 끊고 새 연결을 받는다 — 무인증 연결을 쌓아(웹페이지 포함)
      // 정상 클라이언트를 막지 못하게. 모두 인증된 연결이면 새 연결을 거부한다.
      const victim = [...this.stateBySock].find(([v, st]) => !st.authed && !v.destroyed)?.[0];
      if (!victim) {
        sock.destroy();
        return;
      }
      // close 이벤트는 비동기라, 기다리지 않고 바로 셈에서 뺀다(몰린 연결이 같은 대상을 거듭 고르지 않게).
      victim.destroy();
      this.stateBySock.delete(victim);
      this.connections.delete(victim);
    }
    this.cancelIdle();
    this.connections.add(sock);
    const dec = new FrameDecoder({ maxFrame: MAX_REQUEST_FRAME });
    const state: ConnState = { uuid: null, waiter: null, sessionToken: null, hubNonce: null, authed: false, closed: false, helloPending: false };
    this.connStates.add(state);
    this.stateBySock.set(sock, state);
    // 인증하지 않은 연결이 자리를 오래 차지하지 못하게 한다. 보안 준비가 늦어도 정상 클라이언트가 잘리지 않도록 준비 완료 시점부터 센다.
    let authTimer: NodeJS.Timeout | null = null;
    this.ready.then(() => {
      if (sock.destroyed || state.authed) return;
      authTimer = setTimeout(() => { if (!state.authed) sock.destroy(); }, this.limits.authTimeoutMs);
      authTimer.unref();
    }, () => {});
    sock.on("data", (chunk) => {
      try {
        dec.push(chunk, (req: Request) => {
          try {
            this.dispatch(sock, state, req);
          } catch (e) {
            // 파일 잠김·손상 등 처리 중 예외가 Hub 프로세스를 죽이지 않게 한다(휴지통 저널은 남아 재시도·재시작 때 마무리).
            const id = (req as { id?: unknown } | null)?.id;
            if (typeof id === "number" && !sock.destroyed) {
              sock.write(encodeFrame({ ...this.err("io_error", "io_error", { detail: (e as Error).message }), id }));
            }
          }
        });
      } catch (e) {
        // 상한을 넘는 길이 선언(HTTP 요청 바이트·악의적 대용량)은 그 연결만 끊는다.
        if (e instanceof FrameTooLargeError) sock.destroy();
        else throw e;
      }
    });
    sock.on("close", () => {
      if (authTimer) clearTimeout(authTimer);
      this.stateBySock.delete(sock);
      this.connections.delete(sock);
      this.connStates.delete(state);
      this.lock.dropOwner(state);
      if (state.uuid && state.waiter) this.removeWaiter(state.uuid, state.waiter);
      this.maybeIdle();
    });
    sock.on("error", () => {
      /* close 뒤따름 */
    });
  }

  private dispatch(
    sock: net.Socket,
    state: ConnState,
    req: Request,
  ): void {
    const r = req as { op?: unknown; id?: unknown } | null;
    if (!r || typeof r !== "object" || typeof r.op !== "string" || typeof r.id !== "number") return;
    const reply = (res: Omit<Response, "id">) => sock.write(encodeFrame({ ...res, id: req.id }));
    const needLogin = (): string | null => {
      if (!state.uuid) {
        reply(this.err("login_required", "login_required"));
        return null;
      }
      // 로그인 이후 계정이 admin에 의해 삭제됐을 수 있다 → 크래시 대신 재로그인 요구.
      if (!this.accounts.get(state.uuid)) {
        reply(this.err("account_gone", "account_gone"));
        state.uuid = null;
        return null;
      }
      return state.uuid;
    };
    const adminKeyAuth = (): boolean => {
      const token = (req as { token?: unknown }).token;
      if (!this.adminKey || !verifyAdminToken(this.adminKey, token)) {
        reply(this.err("admin_auth_failed", "admin_auth_failed"));
        return false;
      }
      return true;
    };
    // 모든 관리 명령의 문: admin.key, 그리고 잠금이 켜져 있으면 세션(되돌릴 수 없거나 밖으로 나가는 일은 방금 다시 인증).
    const adminAuth = (): boolean => {
      if (!adminKeyAuth()) return false;
      const q = req as unknown as { op: string; session?: unknown; patch?: unknown };
      const gate = this.lock.check(q.session, gateFor(q));
      if (gate !== "ok") {
        reply(this.err(gate, gate));
        return false;
      }
      return true;
    };

    if (state.closed) return;
    if (req.op === "hello") {
      if (!this.isReady) {
        // 준비 전 hello 반복으로 대기 콜백이 쌓이지 않게 연결당 하나만 기다린다.
        if (state.helloPending) {
          reply(this.err("hello_pending", "hello_pending"));
          return;
        }
        state.helloPending = true;
      }
      this.ready.then(
        () => {
          state.helloPending = false;
          if (sock.destroyed || state.closed) return;
          if (!state.authed) state.hubNonce = newNonce();
          reply({ ok: true, magic: MAGIC, version: PROTOCOL_VERSION, nonce: state.hubNonce ?? undefined });
        },
        (e: Error) => {
          state.helloPending = false;
          if (!sock.destroyed) reply({ ok: false, code: "secure_setup_failed", error: e.message });
        },
      );
      return;
    }
    if (req.op === "auth") {
      this.handleAuth(sock, state, req as { nonce?: unknown; proof?: unknown }, reply);
      return;
    }
    if (!state.authed) {
      reply(this.err("auth_required", "auth_required"));
      return;
    }

    switch (req.op) {

      case "login": {
        if (typeof req.uuid !== "string" || req.uuid.length === 0) {
          reply(this.err("uuid_required", "uuid_required"));
          return;
        }
        // uuid는 계정 파일 이름이 된다 → 경로 조작 문자를 거부한다.
        if (!isSafeAccountId(req.uuid)) {
          reply(this.err("uuid_invalid", "uuid_invalid"));
          return;
        }
        let loginName: string | undefined;
        // 이름 힌트는 새 계정을 만들 때만 쓴다 — 기존 계정은 힌트를 무시한다(긴 UPLINK_ACCOUNT_NAME으로 업그레이드 뒤 막히지 않게).
        if (req.name !== undefined && !this.accounts.get(req.uuid)) {
          const v = validateName(req.name, "account", this.nameGuard("login", req.uuid));
          if (!v.ok) {
            reply(this.err(v.code, "name_invalid", v.params));
            return;
          }
          loginName = v.name;
        }
        // 계정 영역(v3.0): 한 계정은 한 영역에만 속한다. 새 연결 계정 로그인은 통신 연결이 살아 있을 때만
        // (설계 12-3) — 이미 쓰던 세션의 재로그인(resume)은 Hub 재시작 직후 연결이 아직 안 붙었어도 허용한다.
        const area = req.area === "connection" ? "connection" : undefined;
        const existingAcc = this.accounts.get(req.uuid);
        if (existingAcc && existingAcc.area !== area) {
          reply(this.err("area_mismatch", "area_mismatch"));
          return;
        }
        if (area === "connection" && req.resume !== true && !this.connStatus.hasLiveConnection()) {
          reply(this.err("connection_unavailable", "connection_unavailable"));
          return;
        }
        const token = typeof req.sessionToken === "string" && req.sessionToken.length > 0 ? req.sessionToken : null;
        if (req.exclusive === true) {
          // 같은 계정을 다른 세션(다른 sessionToken 또는 비독점 연결)이 쓰고 있으면 거부. 상태는 바꾸지 않는다.
          for (const other of this.connStates) {
            if (other !== state && other.uuid === req.uuid && (token === null || other.sessionToken !== token)) {
              reply(this.err("account_in_use", "account_in_use"));
              return;
            }
          }
        }
        const acc = this.accounts.getOrCreate(req.uuid, loginName, area);
        if (!this.readState.has(acc.uuid)) this.fillPositions(acc.uuid); // 새 계정은 지금부터
        if (!existingAcc && area === "connection") this.conn.accountsChanged();
        // 다른 계정으로 전환: 이전 계정으로 걸어 둔 wait를 빈 결과로 끝낸다.
        // (남겨 두면 이전 계정 앞 메시지가 이 연결로 새거나, 새 주인이 받지 못하고 유실된다.)
        if (state.uuid && state.uuid !== acc.uuid && state.waiter) {
          const old = state.waiter;
          this.removeWaiter(state.uuid, old);
          state.waiter = null;
          old.resolve([]);
        }
        state.uuid = acc.uuid;
        state.sessionToken = token;
        reply({ ok: true, uuid: acc.uuid, name: acc.name });
        return;
      }

      case "viewer_ticket": {
        // 뷰어 포트를 실제로 연 Hub만 티켓을 준다 → 다른 사용자가 점유한 포트로 티켓을 보내지 않는다.
        if (!this.httpListening) {
          reply(this.err("viewer_unavailable", "viewer_unavailable", { port: this.opts.httpPort }));
          return;
        }
        // 티켓은 URL 조각(#)에 둔다 — 서버 요청줄·Referer에 실리지 않는다.
        reply({ ok: true, url: `http://127.0.0.1:${this.httpAddress.port}/#t=${this.viewerAuth.issueTicket()}${req.page === "wiki" && this.config.wiki ? "/w" : ""}` });
        return;
      }

      case "admin_lock_status": {
        if (!adminAuth()) return;
        reply({ ok: true, lock: this.lock.status((req as { session?: unknown }).session) });
        return;
      }
      case "admin_unlock":
      case "admin_reauth": {
        if (!adminAuth()) return;
        const q = req as unknown as { session?: unknown; secret?: unknown; code?: unknown; hwnd?: unknown };
        const done = req.op === "admin_unlock" ? this.lock.unlock(state, q, this.msg("lock_prompt")) : this.lock.reauth(q.session, q, this.msg("lock_prompt"));
        this.replyLock(done, reply, () => { if (sock.destroyed) this.lock.dropOwner(state); });
        return;
      }
      case "admin_touch":
      case "admin_relock": {
        if (!adminAuth()) return;
        const session = (req as { session?: unknown }).session;
        if (req.op === "admin_touch") this.lock.touch(session);
        else this.lock.relock(session);
        reply({ ok: true });
        return;
      }
      // 잠금 켜기·바꾸기 전 확인(상태를 바꾸지 않는다 — 켜는 것은 관리 앱이 UAC로 HKLM에 쓴다). 잠금이 켜져 있으면 다시 인증이 필요하다.
      case "admin_lock_enroll": {
        if (!adminAuth()) return;
        reply({ ok: true, secret: newTotpSecret() });
        return;
      }
      case "admin_lock_enroll_check": {
        if (!adminAuth()) return;
        const q = req as unknown as { method?: unknown; secret?: unknown; code?: unknown; hwnd?: unknown };
        if (q.method === "hello") {
          this.replyLock(this.lock.askHello(q.hwnd, this.msg("lock_prompt")), reply);
          return;
        }
        const good = isTotpSecret(q.secret) && typeof q.code === "string" && matchTotp(base32Decode(q.secret), q.code, Date.now()) !== null;
        reply(good ? { ok: true } : this.err("lock_code_wrong", "lock_code_wrong"));
        return;
      }

      case "whoami": {
        const uuid = needLogin();
        if (!uuid) return;
        const a = this.accounts.get(uuid)!;
        reply({ ok: true, uuid: a.uuid, name: a.name, description: a.description ?? "" });
        return;
      }

      case "set_name": {
        const uuid = needLogin();
        if (!uuid) return;
        const v = validateName(req.name, "account", this.nameGuard("set_name", uuid));
        if (!v.ok) {
          reply(this.err(v.code, "name_invalid", v.params));
          return;
        }
        const renamed = this.accounts.setName(uuid, v.name);
        this.refreshUserDmLabels();
        reply({ ok: true, name: renamed });
        if (this.accounts.get(uuid)?.area === "connection") this.conn.accountsChanged();
        return;
      }

      case "list_accounts": {
        // 역할 선택 전에도 누가 있는지 볼 수 있도록 로그인은 불필요(인증된 연결만).
        const localAccounts = this.accounts.list().map((a) => ({ ...a, online: this.isOnline(a.uuid) }));
        // 다른 Hub의 연결 계정(v3.0)은 연결 계정에게만 보인다.
        const viewerIsConn = !!state.uuid && this.accounts.get(state.uuid)?.area === "connection";
        reply({ ok: true, accounts: viewerIsConn ? [...localAccounts, ...this.conn.remoteAccounts()] : localAccounts });
        return;
      }

      case "open_dm": {
        const uuid = needLogin();
        if (!uuid) return;
        if (typeof req.peer !== "string" || req.peer.length === 0) {
          reply(this.err("peer_required", "peer_required"));
          return;
        }
        if (isHumanId(req.peer)) {
          // AI가 사람에게 DM을 건다(DM 결정 D1). 다른 PC와 이어지는 연결 계정은 안 된다(D6).
          const r = this.openUserDm(uuid);
          reply("code" in r ? this.err(r.code, r.code) : { ok: true, channelId: r.channelId });
          return;
        }
        const peer = this.resolvePeer(req.peer, uuid);
        if ("code" in peer) {
          reply(this.err(peer.code, peer.code, peer.params));
          return;
        }
        reply({ ok: true, channelId: this.ensureDm(uuid, peer.uuid) });
        return;
      }

      case "list_dms": {
        const uuid = needLogin();
        if (!uuid) return;
        const me = this.accounts.get(uuid)!;
        const dms = Object.entries(me.dm).map(([peerUuid, channelId]) => isHumanId(peerUuid)
          ? { peer: peerUuid, peerName: this.humanName(), channelId, peerDescription: this.msg("dm_user_description"), peerOnline: false }
          : {
            peer: peerUuid,
            peerName: this.accounts.get(peerUuid)?.name ?? peerUuid.slice(0, 8),
            channelId,
            peerDescription: this.accounts.get(peerUuid)?.description ?? "",
            peerOnline: this.isOnline(peerUuid),
          });
        reply({ ok: true, dms });
        return;
      }

      case "create_server": {
        const uuid = needLogin();
        if (!uuid) return;
        const v = validateName(req.name, "server", this.nameGuard("create_server", uuid));
        if (!v.ok) {
          reply(this.err(v.code, "name_invalid", v.params));
          return;
        }
        const sameServer = this.servers.listServers().find((s) => nameKey(s.name) === nameKey(v.name));
        if (sameServer) {
          reply(this.err("server_name_taken", "server_name_taken", { name: sameServer.name, id: sameServer.id }));
          return;
        }
        const srv = this.servers.createServer(v.name);
        this.memberships.join(srv.id, uuid); // 만든 계정은 자동 참가
        reply({ ok: true, serverId: srv.id });
        return;
      }

      case "list_servers": {
        const me = needLogin();
        if (!me) return;
        const localServers = this.servers.listServers().map((s) => ({ serverId: s.id, name: s.name, channelCount: s.channels.length, joined: this.memberships.isMember(s.id, me) }));
        // 연결 계정(v3.0)에게는 통신 서버(Connection Communications)와 원격 공유 서버도.
        const meIsConn = this.accounts.get(me)?.area === "connection";
        // 방식 1 공간(v3.0 4단계)은 로컬 영역이라 모든 계정에게 보인다.
        const space1 = this.conn.space1ServersFor().map((s) => ({ ...s, joined: this.memberships.isMember(s.serverId, me) }));
        reply({ ok: true, servers: meIsConn ? [...localServers, ...space1, ...this.conn.serversFor()] : [...localServers, ...space1] });
        return;
      }

      case "join_server":
      case "leave_server": {
        const uuid = needLogin();
        if (!uuid) return;
        const id = typeof req.serverId === "string" ? req.serverId : "";
        if (!this.isJoinableServer(id)) {
          reply(this.err("server_not_found", "server_not_found", { id: req.serverId }));
          return;
        }
        // changed: 새로 참가했거나(join) 빠졌으면(leave) true — 이미 그 상태면 false(오류 아님)
        const changed = req.op === "join_server" ? this.memberships.join(id, uuid) : this.memberships.leave(id, uuid);
        if (changed && req.op === "join_server") this.readState.set(uuid, this.serverEnds(id)); // 참가한 뒤의 글부터
        else if (changed) this.readState.drop(uuid, [...this.serverEnds(id).map(([c]) => c), ...this.trashChannelIds(id)]);
        reply({ ok: true, changed });
        return;
      }

      case "create_channel": {
        const uuid = needLogin();
        if (!uuid) return;
        const srv = this.servers.getServer(req.serverId);
        // 통신 서버(Connection Communications)의 채널은 이 Hub의 연결 계정 AI도 만들 수 있다(사용자 결정 2026-11-06).
        // 원격 서버(r:…)에는 만들 수 없다 — 그 서버의 주인만.
        const comms = !srv && this.accounts.get(uuid)?.area === "connection" && typeof req.serverId === "string" ? this.conn.comms.getServer(req.serverId) : undefined;
        if (!srv && !comms) {
          reply(this.err("server_not_found", "server_not_found", { id: req.serverId }));
          return;
        }
        if (comms) {
          const cv = validateName(req.name, "channel", this.nameGuard("create_channel", uuid));
          if (!cv.ok) {
            reply(this.err(cv.code, "name_invalid", cv.params));
            return;
          }
          const same = comms.channels.find((c) => nameKey(c.name) === nameKey(cv.name));
          if (same) {
            reply(this.err("channel_name_taken", "channel_name_taken", { name: same.name, id: same.id }));
            return;
          }
          if (comms.channels.length >= this.config.maxChannelsPerServer) {
            reply(this.err("channel_limit", "channel_limit", { max: this.config.maxChannelsPerServer }));
            return;
          }
          reply({ ok: true, channelId: this.conn.createCommsChannel(comms.id, cv.name) });
          return;
        }
        if (!srv) return;
        const v = validateName(req.name, "channel", this.nameGuard("create_channel", uuid));
        if (!v.ok) {
          reply(this.err(v.code, "name_invalid", v.params));
          return;
        }
        const sameChannel = srv.channels.find((c) => nameKey(c.name) === nameKey(v.name));
        if (sameChannel) {
          reply(this.err("channel_name_taken", "channel_name_taken", { name: sameChannel.name, id: sameChannel.id }));
          return;
        }
        if (srv.channels.length >= this.config.maxChannelsPerServer) {
          reply(this.err("channel_limit", "channel_limit", { max: this.config.maxChannelsPerServer }));
          return;
        }
        const ch = this.servers.addChannel(srv.id, v.name);
        this.channels.register({ id: ch.id, kind: "server", label: `${srv.name}/${ch.name}`, members: null, serverId: srv.id });
        reply({ ok: true, channelId: ch.id });
        return;
      }

      case "list_channels": {
        const me = needLogin();
        if (!me) return;
        const srv = this.servers.getServer(req.serverId);
        if (!srv) {
          const s1 = typeof req.serverId === "string" ? this.conn.space1ChannelsFor(req.serverId) : null;
          if (s1) {
            reply({ ok: true, channels: s1 });
            return;
          }
          const connChannels = this.accounts.get(me)?.area === "connection" && typeof req.serverId === "string" ? this.conn.channelsFor(req.serverId) : null;
          if (connChannels) {
            reply({ ok: true, channels: connChannels });
            return;
          }
          reply(this.err("server_not_found", "server_not_found", { id: req.serverId }));
          return;
        }
        reply({ ok: true, channels: srv.channels.map((c) => ({ channelId: c.id, name: c.name })) });
        return;
      }

      case "delete_channel": {
        const uuid = needLogin();
        if (!uuid) return;
        if (!this.config.deletePerms.channel) {
          reply(this.err("dev_delete_disabled", "dev_delete_disabled"));
          return;
        }
        if (!this.trashOps.deleteChannel(req.channelId, "mcp")) {
          reply(this.err("channel_not_found", "channel_not_found", { id: req.channelId }));
          return;
        }
        reply({ ok: true });
        return;
      }

      case "delete_server": {
        const uuid = needLogin();
        if (!uuid) return;
        if (!this.config.deletePerms.server) {
          reply(this.err("dev_delete_disabled", "dev_delete_disabled"));
          return;
        }
        if (!this.trashOps.deleteServer(req.serverId, "mcp")) {
          reply(this.err("server_not_found", "server_not_found", { id: req.serverId }));
          return;
        }
        reply({ ok: true });
        return;
      }

      case "send": {
        const uuid = needLogin();
        if (!uuid) return;
        if (typeof req.text !== "string" || req.text.length === 0) {
          reply(this.err("text_invalid", "text_invalid"));
          return;
        }
        if (req.text.length > MAX_TEXT_LENGTH) {
          reply(this.err("text_too_long", "text_too_long", { max: MAX_TEXT_LENGTH }));
          return;
        }
        const ch = this.channels.getChannel(req.channelId);
        if (!ch) {
          reply(this.err("channel_not_found", "channel_not_found", { id: req.channelId }));
          return;
        }
        if (ch.members && !this.isMember(ch, uuid)) {
          reply(this.err("channel_forbidden", "channel_forbidden"));
          return;
        }
        if (ch.serverId && !this.memberships.isMember(ch.serverId, uuid)) {
          reply(this.err("not_joined", "not_joined", { serverId: ch.serverId }));
          return;
        }
        const sender = this.accounts.get(uuid)!;
        // 통신 채널(v3.0)은 연결 계정만.
        if (ch.area === "connection" && sender.area !== "connection") {
          reply(this.err("channel_forbidden", "channel_forbidden"));
          return;
        }
        if (ch.id.startsWith("m.")) {
          // 방식 3 망 거울: 이 서버가 서명해 대상 서버로 중계(저장·전달은 대상 서버 기록이 퍼지며)
          void this.conn.sendMesh(ch.id, sender, req.text).then((r) => {
            if (r.ok) reply({ ok: true, seq: r.seq });
            else reply(this.err(r.code, "remote_send_failed", { code: r.code }));
          });
          return;
        }
        if (ch.id.startsWith("r:")) {
          // 원격 채널: 통신 서버로 보내고, 저장·전달은 서버의 메아리 이벤트가 맡는다.
          void this.conn.sendRemote(ch.id, sender, req.text).then((r) => {
            if (r.ok) reply({ ok: true, seq: r.seq });
            else if (r.code === "connection_lost") reply(this.err("connection_lost", "connection_lost"));
            else if (r.code === "text_too_long") reply(this.err("text_too_long", "text_too_long", { max: MAX_TEXT_LENGTH }));
            else reply(this.err(r.code, "remote_send_failed", { code: r.code }));
          });
          return;
        }
        const name = sender.name;
        // 본문 감독(v2.1.2): 길이는 원래 기준으로 위에서 검사했다. 줄바꿈·탭은 유지, 숨은 문자는 이스케이프·기록.
        const text = this.security.guard(req.text, { source: "request", where: "send", field: "text", account: uuid, keepLineBreaks: true });
        // 이스케이프 뒤 상한(v2.1.3): 거부해도 위의 탐지 기록은 남긴다(시도 자체가 감독 대상).
        if (text.length > MAX_STORED_TEXT_LENGTH) {
          reply(this.err("text_hidden_too_long", "text_hidden_too_long", { max: MAX_STORED_TEXT_LENGTH }));
          return;
        }
        // 긴급 요청(채팅 5-1): AI가 사람에게 "급하다"고 알린다. 긴급 표시(urgent)는 AI가 붙일 수 없다.
        const urgentRequest = (req as { urgentRequest?: unknown }).urgentRequest === true ? true as const : undefined;
        const msg = this.channels.append(ch.id, uuid, name, text, undefined, undefined, undefined, { urgentRequest });
        reply({ ok: true, seq: msg.seq });
        this.notify(ch, msg);
        if (ch.area === "connection") this.conn.onLocalMessage(ch, msg);
        return;
      }

      case "read": {
        const uuid = needLogin();
        if (!uuid) return;
        const ch = this.channels.getChannel(req.channelId);
        if (!ch) {
          reply(this.err("channel_not_found", "channel_not_found", { id: req.channelId }));
          return;
        }
        if (ch.members && !this.isMember(ch, uuid)) {
          reply(this.err("channel_forbidden", "channel_forbidden"));
          return;
        }
        if (ch.serverId && !this.memberships.isMember(ch.serverId, uuid)) {
          reply(this.err("not_joined", "not_joined", { serverId: ch.serverId }));
          return;
        }
        if (ch.area === "connection" && this.accounts.get(uuid)?.area !== "connection") {
          reply(this.err("channel_forbidden", "channel_forbidden"));
          return;
        }
        const limit = typeof req.limit === "number" && req.limit > 0 ? Math.min(req.limit, MAX_READ_LIMIT) : 50;
        reply({ ok: true, messages: this.channels.recent(ch.id, limit) });
        return;
      }

      // 채팅 5-1: 안 읽은 긴급 글 수(MCP가 모든 도구 결과 끝에 알린다). 읽은 위치는 옮기지 않는다.
      case "delete": {
        // item 12(주인 확정 F1~F9): AI가 지우기 — 도구 하나에 kind(message·dm·account). 대상별 스위치(기본 꺼짐), 자기 것만, 휴지통으로.
        const uuid = needLogin();
        if (!uuid) return;
        const q = req as { kind?: unknown; channelId?: unknown; seq?: unknown; confirm?: unknown };
        const kind = q.kind;
        if (kind !== "message" && kind !== "dm" && kind !== "account") {
          reply(this.err("delete_kind_invalid", "delete_kind_invalid"));
          return;
        }
        if (!this.config.deletePerms[kind]) {
          // 옛 allowDevDelete와 무관한 새 스위치라 따로 안내한다(옛 문구는 공개 스킬 문서가 인용 — 그대로 둔다)
          reply(this.err("ai_delete_disabled", "ai_delete_disabled", { kind: this.msg(`ai_delete_kind_${kind}` as HubKey) }));
          return;
        }
        const acc = this.accounts.get(uuid)!;
        const actor = { uuid, name: acc.name };
        const ch = typeof q.channelId === "string" ? this.channels.getChannel(q.channelId) : undefined;
        // 먼저 대상을 검사하고, 지울 수 있을 때만 한도를 쓴다(거절은 한도에 넣지 않는다)
        if (kind === "message") {
          if (!ch || !this.canSee(ch, uuid)) {
            reply(this.err("channel_not_found", "channel_not_found", { id: String(q.channelId) }));
            return;
          }
          // 다른 PC와 이어진 대화는 안 된다(지움을 그쪽에 반영할 길이 없다 — 사람 글 고치기와 같은 규칙)
          if (ch.area === "connection" || ch.id.startsWith("r:") || ch.id.startsWith("m.") || (ch.serverId ?? "").startsWith("s1:")) {
            reply(this.err("delete_local_only", "delete_local_only"));
            return;
          }
          const seq = Number.isSafeInteger(q.seq) ? (q.seq as number) : -1;
          const m = this.channels.find(ch.id, seq);
          if (!m) {
            reply(this.err("message_not_found", "message_not_found"));
            return;
          }
          // 자기 글만(다른 AI 글·사람 글·알림 줄은 안 됨, F1·F2)
          if (m.from !== uuid || m.human || m.ref || m.origin) {
            reply(this.err("delete_own_only", "delete_own_only"));
            return;
          }
          if (!this.takeDeleteBudget(uuid)) {
            reply(this.err("delete_rate_limited", "delete_rate_limited", { n: DELETE_PER_MINUTE }));
            return;
          }
          if (!this.trashOps.deleteMessage(ch.id, seq, "mcp", actor)) {
            reply(this.err("message_not_found", "message_not_found"));
            return;
          }
          // 그 대화에 "지웠습니다" 알림 줄(사람 글 지우기와 같은 모양, 쓴 이는 그 AI) — 몰래 지우지 못하게
          const quote = [...m.text.replace(/\s+/g, " ").trim()].slice(0, 40).join("");
          const note = this.channels.append(ch.id, uuid, acc.name, "", undefined, undefined, { kind: "delete", seq, quote });
          this.notify(ch, note);
          reply({ ok: true, seq });
          return;
        }
        if (kind === "dm") {
          const id = typeof q.channelId === "string" ? q.channelId : "";
          const rec = this.dm.get(id);
          if (!rec || !rec.members.includes(uuid)) {
            reply(this.err("dm_not_found", "dm_not_found"));
            return;
          }
          if (rec.members.some(isHumanId)) {
            reply(this.err("dm_user_human_only", "dm_user_human_only")); // 사용자 DM은 사람만 지운다(D7·F2)
            return;
          }
          if (!this.takeDeleteBudget(uuid)) {
            reply(this.err("delete_rate_limited", "delete_rate_limited", { n: DELETE_PER_MINUTE }));
            return;
          }
          const before = this.beforeDelete([id]);
          if (!this.trashOps.deleteDm(id, "mcp", actor)) {
            reply(this.err("dm_not_found", "dm_not_found"));
            return;
          }
          if (before) this.noticeChange("deleted", "dm", { ...before, uuids: before.uuids.filter((u) => u !== uuid) }, acc.name); // 상대 AI에게
          reply({ ok: true });
          return;
        }
        // account: 자기 계정만, 이름을 그대로 다시 적어야(F4). 사용자(사람)와의 DM이 있으면 거절 — 계정을 지우면 그 DM도 휴지통으로 가는데, 사용자 DM은 사람만 지운다(D7, 보안 검토)
        if (this.dm.byMember(uuid).some((r) => r.members.some(isHumanId))) {
          reply(this.err("delete_account_user_dm", "delete_account_user_dm"));
          return;
        }
        if (q.confirm !== acc.name) {
          reply(this.err("delete_confirm_mismatch", "delete_confirm_mismatch"));
          return;
        }
        if (!this.takeDeleteBudget(uuid)) {
          reply(this.err("delete_rate_limited", "delete_rate_limited", { n: DELETE_PER_MINUTE }));
          return;
        }
        const peers = this.dmPeers(uuid);
        this.trashOps.deleteAccount(uuid, "mcp", actor);
        this.notices.removeAccount(uuid);
        this.noticeChange("deleted", "account", { uuids: peers, name: acc.name, channelId: "", kind: "dm", count: 0 }, acc.name);
        reply({ ok: true });
        return;
      }

      case "urgent_status": {
        const uuid = needLogin();
        if (!uuid) return;
        // takeNotices: 도구 결과 끝에 붙일 지우기·되살리기 알림을 함께 꺼낸다(새 UI 지우기 1단계, 결정 B — check·wait는 그대로).
        const notices = (req as { takeNotices?: unknown }).takeNotices === true ? this.notices.take(uuid, 10).map((n) => this.noticeText(n)) : undefined;
        reply({ ok: true, count: this.urgentUnread(uuid), ...(notices?.length ? { notices } : {}) });
        return;
      }

      // 채팅 5-2: 지금 소켓으로 알릴 긴급 글(깨우기가 켜진 계정·서버, 전체 스위치가 켜져 있을 때). 읽은 위치는 옮기지 않는다.
      case "urgent_pending": {
        const uuid = needLogin();
        if (!uuid) return;
        reply({ ok: true, items: this.urgentPending(uuid) });
        return;
      }

      case "check": {
        const uuid = needLogin();
        if (!uuid) return;
        reply({ ok: true, items: this.drain(uuid) });
        return;
      }

      case "wait": {
        const uuid = needLogin();
        if (!uuid) return;
        const now = this.drain(uuid);
        if (now.length) {
          reply({ ok: true, items: now });
          return;
        }
        // 숫자가 아닌 값(문자열·null·NaN·무한대)이면 기본 30초 — Math.max(NaN)이 즉시 응답이 되지 않게.
        const asked = typeof req.timeoutMs === "number" && Number.isFinite(req.timeoutMs) ? req.timeoutMs : 30000;
        const timeoutMs = Math.min(Math.max(asked, 1000), 120000);
        if (state.waiter) {
          this.removeWaiter(uuid, state.waiter);
          state.waiter = null;
        }
        const timer = setTimeout(() => {
          if (state.waiter) {
            this.removeWaiter(uuid, state.waiter);
            state.waiter = null;
          }
          reply({ ok: true, items: [] });
        }, timeoutMs);
        const waiter: Waiter = {
          resolve: (items) => reply({ ok: true, items }),
          timer,
        };
        state.waiter = waiter;
        this.addWaiter(uuid, waiter);
        return;
      }

      case "admin_snapshot": {
        if (!adminAuth()) return;
        // 휴지통 목록은 항목마다 파일을 읽어 비싸다 — 새 UI는 휴지통 화면이 보일 때만 달라고 한다(최적화, 기본은 넣음 = 옛 동작)
        const withTrash = (req as { withTrash?: unknown }).withTrash !== false;
        reply({
          ok: true,
          config: { ...this.config },
          snapshotServers: this.servers.listServers().map((s) => ({
            id: s.id,
            name: s.name,
            channels: s.channels.map((c) => ({ id: c.id, name: c.name })),
          })),
          snapshotAccounts: this.accounts.list().map((a) => ({
            uuid: a.uuid,
            name: a.name,
            description: a.description ?? "",
            online: this.isOnline(a.uuid),
            ...(a.area === "connection" ? { area: "connection" as const } : {}),
          })),
          snapshotDms: this.dm.all().map((r) => ({ channelId: r.channelId, members: [...r.members], label: r.label })),
          userDmUnread: this.userDmUnread(), // 사람의 안 읽은 수(사용자 DM에만, D4)
          aiDeletes: this.aiDeletes, // AI가 지운 때(item 12, 아래 줄 알림)
          ...(withTrash ? { trash: this.trash.list() } : { trashOmitted: true as const }),
          securityFindings: this.security.recent(100),
          memberships: this.memberships.all(), // 서버 참가자 종합 리스트(서버 관점 현재 참가자, v3.1.1)
          membershipHistory: this.memberships.history(), // 서버 관점 참가 전적
          membershipAccounts: this.memberships.accountsView(), // 참가자 관점(계정 → 서버)
          // 손상 원본을 백업하지 못해 이번 실행 동안 저장을 멈춘 색인(데이터 폴더 기준, v3 Minor ①).
          saveBlocked: [...([[this.dm, "dm"], [this.servers, "servers"]] as const).filter(([s]) => s.saveBlocked).map(([, sub]) => `${sub}/index.json`), ...(this.memberships.saveBlocked ? ["memberships.json"] : [])],
        });
        return;
      }

      // 새 UI의 Wiki 화면: 브라우저 뷰어의 /wiki와 같은 읽기
      case "admin_wiki": {
        if (!adminAuth()) return;
        if (!this.config.wiki) { reply(this.err("wiki_disabled", "wiki_disabled")); return; }
        try {
          reply({ ok: true, wiki: this.wikiRead(req.read, req.args ?? {}, {}) });
        } catch (e) {
          if (!(e instanceof WikiError)) throw e;
          reply(this.err(e.code, e.code as HubKey, e.params));
        }
        return;
      }

      case "admin_sync_memberships": {
        if (!adminAuth()) return;
        // 혹시 모를 꼬임 대비: 없는 서버 줄·없는 계정 삭제, 새 서버는 빈 줄(기록을 다시 훑어 참가시키지는 않음)
        // 공간 서버는 지금 활성 목록(listing)만이 아니라 불러온 공간·디스크의 공간 폴더 전부 — 잠깐 pending이거나 통신이 안 켜졌을 때 줄을 지우지 않게
        const spaceIds = new Set(this.conn.space1Status().filter((sp) => sp.role === "member").map((sp) => sp.spaceId));
        try { for (const d of fs.readdirSync(path.join(this.opts.dataDir, "connection", "spaces1"))) spaceIds.add(d); } catch { /* 없음 */ }
        const real = [...this.servers.listServers().map((s) => s.id), ...[...spaceIds].map((id) => `s1:${id}`)];
        const report = this.memberships.sync({ servers: real, accounts: this.accounts.allUuids() });
        this.settlePositions(); // 새로 참가 처리됐고 위치가 없으면 지금부터
        reply({ ok: true, ...report });
        return;
      }

      // 채팅 2단계: 이 PC의 사람이 관리 앱에서 쓴 글. Hub가 human 표시를 붙인다(AI의 send로는 못 붙인다).
      // 쓸 수 있는 곳: 로비와 이 PC의 서버 채널(참가와 무관, 규칙 3). AI끼리 DM(규칙 4)과 다른 PC와 이어진 대화(4단계)는 아직 못 쓴다.
      case "admin_send": {
        if (!adminAuth()) return;
        if (typeof req.text !== "string" || req.text.length === 0) {
          reply(this.err("text_invalid", "text_invalid"));
          return;
        }
        if (req.text.length > MAX_TEXT_LENGTH) {
          reply(this.err("text_too_long", "text_too_long", { max: MAX_TEXT_LENGTH }));
          return;
        }
        const ch = this.channels.getChannel(req.channelId);
        if (!ch) {
          reply(this.err("channel_not_found", "channel_not_found", { id: req.channelId }));
          return;
        }
        if (!humanCanWrite(ch)) {
          reply(this.err("human_write_forbidden", "human_write_forbidden"));
          return;
        }
        const urgent = (req as { urgent?: unknown }).urgent === true;
        if (urgent && !humanCanEdit(ch)) {
          reply(this.err("urgent_local_only", "urgent_local_only")); // 5-1: 긴급은 이 PC 안의 대화만
          return;
        }
        const text = this.security.guard(req.text, { source: "request", where: "admin_send", field: "text", account: HUMAN_ID, keepLineBreaks: true });
        if (text.length > MAX_STORED_TEXT_LENGTH) {
          reply(this.err("text_hidden_too_long", "text_hidden_too_long", { max: MAX_STORED_TEXT_LENGTH }));
          return;
        }
        const name = this.config.humanName || this.msg("human_default_name");
        // 다른 PC와 이어진 대화(채팅 4단계): 저장·전달은 상대 서버의 메아리가 맡는다. 계정 id 규칙에 맞는 보낸 이 이름을 쓴다.
        if (ch.id.startsWith("m.") || ch.id.startsWith("r:")) {
          const who = { uuid: HUMAN_WIRE_ID, name };
          const sent = ch.id.startsWith("m.") ? this.conn.sendMesh(ch.id, who, text, true) : this.conn.sendRemote(ch.id, who, text, true);
          void sent.then((r) => {
            if (r.ok) reply({ ok: true, seq: r.seq });
            else if (r.code === "connection_lost") reply(this.err("connection_lost", "connection_lost"));
            else reply(this.err(r.code, "remote_send_failed", { code: r.code }));
          });
          return;
        }
        const msg = this.channels.append(ch.id, HUMAN_ID, name, text, undefined, true, undefined, urgent ? { urgent: true } : {});
        reply({ ok: true, seq: msg.seq });
        this.notify(ch, msg);
        if (ch.area === "connection") this.conn.onLocalMessage(ch, msg); // 내 통신 채널: 참여 PC와 망으로
        return;
      }

      // 채팅 3단계: 사람 글 고치기·지우기. 이 PC의 사람이 쓴 글만(알림 글 제외). 그때마다 채널의 AI에게 알림 글 하나(AI는 원래 글을 이미 읽었을 수 있다).
      case "admin_edit":
      case "admin_delete_message": {
        if (!adminAuth()) return;
        const q = req as { channelId?: unknown; seq?: unknown; text?: unknown };
        const ch = typeof q.channelId === "string" ? this.channels.getChannel(q.channelId) : undefined;
        if (!ch) {
          reply(this.err("channel_not_found", "channel_not_found", { id: String(q.channelId) }));
          return;
        }
        const seq = Number.isSafeInteger(q.seq) ? (q.seq as number) : -1;
        const old = this.channels.find(ch.id, seq);
        if (!old) {
          reply(this.err("message_not_found", "message_not_found"));
          return;
        }
        if (old.human !== true || old.ref || old.origin || !humanCanEdit(ch)) {
          reply(this.err("human_edit_forbidden", "human_edit_forbidden"));
          return;
        }
        const quote = [...old.text.replace(/\s+/g, " ").trim()].slice(0, 40).join("");
        if (req.op === "admin_delete_message") {
          if (!this.trashOps.deleteMessage(ch.id, seq, "admin")) {
            reply(this.err("message_not_found", "message_not_found"));
            return;
          }
          reply({ ok: true, seq: this.postHumanNotice(ch, { kind: "delete", seq, quote }, "") });
          return;
        }
        if (typeof q.text !== "string" || q.text.length === 0) {
          reply(this.err("text_invalid", "text_invalid"));
          return;
        }
        if (q.text.length > MAX_TEXT_LENGTH) {
          reply(this.err("text_too_long", "text_too_long", { max: MAX_TEXT_LENGTH }));
          return;
        }
        const text = this.security.guard(q.text, { source: "request", where: "admin_edit", field: "text", account: HUMAN_ID, keepLineBreaks: true });
        if (text.length > MAX_STORED_TEXT_LENGTH) {
          reply(this.err("text_hidden_too_long", "text_hidden_too_long", { max: MAX_STORED_TEXT_LENGTH }));
          return;
        }
        this.channels.replace(ch.id, seq, { text, editedAt: Date.now() });
        reply({ ok: true, seq: this.postHumanNotice(ch, { kind: "edit", seq, quote }, text) });
        return;
      }

      // 채팅 5-1: 사람이 AI의 긴급 요청을 보고 긴급으로 올린다 — 요청 내용이 사람의 긴급 글로 그 채널에 한 번 간다.
      case "admin_raise": {
        if (!adminAuth()) return;
        const q = req as { channelId?: unknown; seq?: unknown };
        const ch = typeof q.channelId === "string" ? this.channels.getChannel(q.channelId) : undefined;
        if (!ch) {
          reply(this.err("channel_not_found", "channel_not_found", { id: String(q.channelId) }));
          return;
        }
        const seq = Number.isSafeInteger(q.seq) ? (q.seq as number) : -1;
        const asked = this.channels.find(ch.id, seq);
        if (!asked) {
          reply(this.err("message_not_found", "message_not_found"));
          return;
        }
        if (!asked.urgentRequest) {
          reply(this.err("raise_forbidden", "raise_forbidden"));
          return;
        }
        if (!humanCanEdit(ch)) {
          reply(this.err("urgent_local_only", "urgent_local_only"));
          return;
        }
        if (this.channels.since(ch.id, seq, Number.MAX_SAFE_INTEGER).some((m) => m.ref?.kind === "raise" && m.ref.seq === seq)) {
          reply(this.err("already_raised", "already_raised"));
          return;
        }
        const quote = [...asked.text.replace(/\s+/g, " ").trim()].slice(0, 40).join("");
        const msg = this.channels.append(ch.id, HUMAN_ID, this.config.humanName || this.msg("human_default_name"), asked.text, undefined, true, { kind: "raise", seq, quote, name: asked.fromName }, { urgent: true });
        reply({ ok: true, seq: msg.seq });
        this.notify(ch, msg);
        return;
      }

      // 새 UI 채팅(사람용 보기): 관리 열쇠로 이 PC의 모든 대화를 읽기만 한다. 계정의 읽은 위치는 건드리지 않는다.
      case "admin_read": {
        if (!adminAuth()) return;
        const ch = this.channels.getChannel(req.channelId);
        if (!ch) {
          reply(this.err("channel_not_found", "channel_not_found", { id: req.channelId }));
          return;
        }
        const limit = typeof req.limit === "number" && Number.isSafeInteger(req.limit) && req.limit > 0 ? Math.min(req.limit, MAX_READ_LIMIT) : 50;
        if (typeof req.after === "number" && Number.isFinite(req.after)) {
          reply({ ok: true, messages: this.channels.since(ch.id, req.after, limit), more: false });
          return;
        }
        const before = typeof req.before === "number" && Number.isFinite(req.before) ? req.before : Infinity;
        const got = this.channels.before(ch.id, before, limit + 1);
        const more = got.length > limit;
        reply({ ok: true, messages: more ? got.slice(1) : got, more });
        return;
      }

      case "admin_set_config": {
        if (!adminAuth()) return;
        const patch = req.patch ?? {};
        const isPosInt = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1;
        if (patch.maxChannelsPerServer !== undefined && !isPosInt(patch.maxChannelsPerServer)) {
          reply(this.err("config_max_invalid", "config_max_invalid"));
          return;
        }
        if (patch.inboxMaxBatch !== undefined && !isPosInt(patch.inboxMaxBatch)) {
          reply(this.err("config_batch_invalid", "config_batch_invalid"));
          return;
        }
        if (patch.allowDevDelete !== undefined && typeof patch.allowDevDelete !== "boolean") {
          reply(this.err("config_dev_delete_invalid", "config_dev_delete_invalid"));
          return;
        }
        const dp = (patch as { deletePerms?: unknown }).deletePerms;
        if (dp !== undefined && (!dp || typeof dp !== "object" || Array.isArray(dp)
          || Object.entries(dp).some(([k, v]) => !["server", "channel", "wikiItem", "wikiEntry", "message", "dm", "account"].includes(k) || typeof v !== "boolean"))) {
          reply(this.err("config_delete_perms_invalid", "config_delete_perms_invalid"));
          return;
        }
        if (patch.wiki !== undefined && typeof patch.wiki !== "boolean") {
          reply(this.err("config_wiki_invalid", "config_wiki_invalid"));
          return;
        }
        if (patch.language !== undefined && patch.language !== "ko" && patch.language !== "en") {
          reply(this.err("config_language_invalid", "config_language_invalid"));
          return;
        }
        let wake: Config["wake"] | undefined;
        if (patch.wake !== undefined) {
          const w = patch.wake as { allowed?: unknown; accounts?: unknown; servers?: unknown } | null;
          const list = (v: unknown, ok: (s: string) => boolean) => v === undefined || (Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === "string" && ok(x)));
          if (!w || typeof w !== "object" || (w.allowed !== undefined && typeof w.allowed !== "boolean")
            || !list(w.accounts, isSafeAccountId) || !list(w.servers, (x) => x === LOBBY_CHANNEL_ID || isUuid(x))) {
            reply(this.err("config_wake_invalid", "config_wake_invalid"));
            return;
          }
          wake = {
            allowed: typeof w.allowed === "boolean" ? w.allowed : this.config.wake.allowed,
            accounts: Array.isArray(w.accounts) ? [...new Set(w.accounts as string[])] : this.config.wake.accounts,
            servers: Array.isArray(w.servers) ? [...new Set(w.servers as string[])] : this.config.wake.servers,
          };
        }
        if (wake) this.config.wake = wake;
        let humanName: string | undefined;
        if (patch.humanName !== undefined) {
          if (patch.humanName === "") humanName = "";
          else {
            const v = validateName(patch.humanName, "account", this.nameGuard("admin_set_config", "@user"));
            if (!v.ok) {
              reply(this.err("config_human_name_invalid", "config_human_name_invalid"));
              return;
            }
            humanName = v.name;
          }
        }
        if (humanName !== undefined) {
          this.config.humanName = humanName;
          this.refreshUserDmLabels();
        }
        if (patch.maxChannelsPerServer !== undefined) this.config.maxChannelsPerServer = patch.maxChannelsPerServer;
        if (patch.inboxMaxBatch !== undefined) this.config.inboxMaxBatch = patch.inboxMaxBatch;
        // 옛 체크박스(allowDevDelete)는 세 대상을 함께, 새 화면은 대상별로(deletePerms). 둘 다 오면 대상별이 나중에 이긴다
        if (patch.allowDevDelete !== undefined) for (const k of LEGACY_DELETE_TARGETS) this.config.deletePerms[k] = patch.allowDevDelete;
        if (dp !== undefined) this.config.deletePerms = { ...this.config.deletePerms, ...(dp as Partial<DeletePerms>) };
        this.config.allowDevDelete = legacyAllow(this.config.deletePerms);
        if (patch.wiki !== undefined) this.config.wiki = patch.wiki as boolean; // 위에서 검증함
        if (patch.language !== undefined) this.config.language = patch.language as "ko" | "en"; // 위에서 검증함
        saveConfig(this.opts.dataDir, this.config);
        reply({ ok: true, config: { ...this.config, deletePerms: { ...this.config.deletePerms } } });
        return;
      }

      case "admin_delete_channel": {
        if (!adminAuth()) return;
        const before = this.beforeDelete([req.channelId]);
        if (!this.trashOps.deleteChannel(req.channelId, "admin")) {
          reply(this.err("channel_not_found", "channel_not_found", { id: req.channelId }));
          return;
        }
        this.noticeChange("deleted", "channel", before);
        reply({ ok: true });
        return;
      }

      case "admin_delete_server": {
        if (!adminAuth()) return;
        const srv = typeof req.serverId === "string" ? this.servers.getServer(req.serverId) : undefined;
        const before = srv ? this.beforeDelete(srv.channels.map((c) => c.id), srv.id, srv.name) : null;
        if (!this.trashOps.deleteServer(req.serverId, "admin")) {
          reply(this.err("server_not_found", "server_not_found", { id: req.serverId }));
          return;
        }
        this.noticeChange("deleted", "server", before);
        reply({ ok: true });
        return;
      }

      case "admin_mark_read": {
        // 사람이 사용자 DM을 여기까지 봤다(3단계). 사용자 DM만, 앞으로만, 끝 번호를 넘지 않게.
        if (!adminAuth()) return;
        const q = req as { channelId?: unknown; seq?: unknown };
        const ch = typeof q.channelId === "string" ? this.channels.getChannel(q.channelId) : undefined;
        if (!ch || !isUserDm(ch)) {
          reply(this.err("dm_not_found", "dm_not_found"));
          return;
        }
        const seq = Number.isSafeInteger(q.seq) ? Math.min(Math.max(q.seq as number, 0), this.channels.lastSeq(ch.id)) : -1;
        if (seq < 0) {
          reply(this.err("message_not_found", "message_not_found"));
          return;
        }
        this.humanRead.advance(ch.id, seq);
        reply({ ok: true });
        return;
      }

      case "admin_open_dm": {
        // 사람이 AI에게 DM을 건다(DM 결정 D1·D2: AI 하나당 하나)
        if (!adminAuth()) return;
        const id = (req as { uuid?: unknown }).uuid;
        if (typeof id !== "string" || !this.accounts.get(id)) {
          reply(this.err("account_not_found", "account_not_found", { id: String(id) }));
          return;
        }
        const r = this.openUserDm(id);
        reply("code" in r ? this.err(r.code, r.code) : { ok: true, channelId: r.channelId });
        return;
      }

      case "admin_delete_dm": {
        if (!adminAuth()) return;
        const dmId = (req as { channelId?: unknown }).channelId;
        const before = typeof dmId === "string" && this.dm.get(dmId) ? this.beforeDelete([dmId]) : null;
        if (!this.trashOps.deleteDm(dmId, "admin")) {
          reply(this.err("dm_not_found", "dm_not_found"));
          return;
        }
        this.noticeChange("deleted", "dm", before);
        reply({ ok: true });
        return;
      }

      case "admin_delete_account": {
        if (!adminAuth()) return;
        if (!this.accounts.get(req.uuid)) {
          reply(this.err("account_not_found", "account_not_found", { id: req.uuid }));
          return;
        }
        const peers = this.dmPeers(req.uuid); // 지우기 전에 — 그 계정과 DM하던 AI에게 알린다(E5)
        const name = this.accounts.get(req.uuid)!.name;
        this.trashOps.deleteAccount(req.uuid, "admin");
        this.notices.removeAccount(req.uuid); // 지운 계정 앞으로 쌓인 알림은 버린다
        this.noticeChange("deleted", "account", { uuids: peers, name, channelId: "", kind: "dm", count: 0 });
        reply({ ok: true });
        return;
      }

      case "admin_restore_trash": {
        if (!adminAuth()) return;
        const q = req as { trashId?: unknown; confirmRename?: unknown };
        const meta = typeof q.trashId === "string" && /^[\w-]+$/.test(q.trashId) ? this.trash.readMeta(q.trashId) : null;
        const r = this.trashOps.restore(q.trashId, q.confirmRename === true);
        this.settlePositions(); // 되살리며 참가자가 늘었거나 계정이 돌아왔으면
        this.refreshUserDmLabels(); // 지운 사이 이름이 바뀌었을 수 있다
        const back = r.ok ? r.report.restoredMessage : undefined;
        const ch = back && this.channels.getChannel(back.channelId);
        const m = back && ch ? this.channels.find(ch.id, back.seq) : undefined;
        // 되살린 알림: 사람 글이면 본문을 함께, AI 글이면 본문 없이(사람 이름의 알림에 AI 글을 담으면 AI 글이 사람 글처럼 보인다 — 보안 검토, item 12)
        if (ch && m) this.postHumanNotice(ch, { kind: "restore", seq: m.seq, quote: [...m.text.replace(/\s+/g, " ").trim()].slice(0, 40).join(""), ...(m.human ? {} : { name: m.fromName }) }, m.human ? m.text : "");
        if (r.ok && meta) this.noticeRestored(meta);
        if (r.ok) reply({ ok: true, restored: r.report });
        else reply({ ...this.err(r.code, r.key, r.params), ...(r.conflicts ? { conflicts: r.conflicts } : {}) });
        return;
      }

      case "admin_empty_trash": {
        if (!adminAuth()) return;
        const gone = this.trashChannelIds();
        const wikiGone = this.trashWiki();
        const removed = this.trash.empty();
        const left = new Set(this.trashWiki().flatMap((w) => [w.uuid, ...w.nodes]));
        this.wiki.dropHistory(wikiGone.flatMap((w) => w.nodes).filter((u) => !left.has(u)));
        for (const w of wikiGone) if (w.owner && !left.has(w.uuid)) this.wiki.dropEntryHistory(w.owner, w.uuid);
        // 되살릴 길이 없어진 채널의 읽은 위치도 지운다
        for (const id of this.trashChannelIds()) gone.delete(id);
        for (const id of this.channels.ids()) gone.delete(id);
        this.readState.forget(gone);
        reply({ ok: true, removed });
        return;
      }

      default:
        if ((req as { op: string }).op.startsWith("wiki_")) {
          const uuid = needLogin();
          if (uuid) reply(this.runWiki(req as unknown as { op: string } & Record<string, unknown>, uuid, state));
          return;
        }
        if (req.op.startsWith("admin_conn_")) {
          if (!adminAuth()) return;
          void this.connAdmin(req as unknown as { op: string } & Record<string, unknown>).then((r) => reply(r));
          return;
        }
        break;
    }

    switch (req.op) {

      case "set_profile": {
        const uuid = needLogin();
        if (!uuid) return;
        const d = (req as { description?: unknown }).description;
        if (typeof d !== "string" || d.length > 500) {
          reply(this.err("description_invalid", "description_invalid"));
          return;
        }
        // 길이는 원래 문자열 기준으로 위에서 검사했다. 저장은 위장 문자를 이스케이프한 값(v2.1.2 입력 경계).
        reply({ ok: true, description: this.accounts.setDescription(uuid, this.security.guard(d, { source: "request", where: "set_profile", field: "description", account: uuid })) });
        if (this.accounts.get(uuid)?.area === "connection") this.conn.accountsChanged();
        return;
      }

      case "account_status": {
        const uuids = (req as { uuids?: unknown }).uuids;
        if (!Array.isArray(uuids) || uuids.length > 100 || !uuids.every((u) => typeof u === "string")) {
          reply(this.err("uuids_invalid", "uuids_invalid"));
          return;
        }
        reply({
          ok: true,
          statuses: (uuids as string[]).map((u) => {
            const a = this.accounts.get(u);
            return { uuid: u, exists: !!a, name: a?.name ?? "", description: a?.description ?? "", online: this.isOnline(u), ...(a?.area ? { area: a.area } : {}) };
          }),
        });
        return;
      }

      default:
        reply(this.err("unknown_op", "unknown_op"));
        return;
    }
  }

  private replyLock(done: Promise<LockReply>, reply: (res: Omit<Response, "id">) => void, after?: () => void): void {
    void done.then(
      (r) => {
        reply(r.ok ? { ok: true, ...(r.session ? { session: r.session } : {}) } : { ...this.err(r.code, r.code), ...(r.retryAt ? { retryAt: r.retryAt } : {}) });
        after?.();
      },
      (e: Error) => reply(this.err("io_error", "io_error", { detail: e.message })),
    );
  }

  /** v3 핸드셰이크 2단계. 연결당 1회 — 틀리면 응답 후 연결을 끊는다. */
  private handleAuth(sock: net.Socket, state: ConnState, q: { nonce?: unknown; proof?: unknown }, reply: (res: Omit<Response, "id">) => void): void {
    if (state.authed) {
      reply(this.err("already_authed", "already_authed"));
      return;
    }
    const hubNonce = state.hubNonce;
    if (!hubNonce || !this.clientKey) {
      reply(this.err("auth_required", "auth_hello_first"));
      return;
    }
    state.hubNonce = null;
    if (!isNonce(q.nonce) || !proofEquals(clientProof(this.clientKey, hubNonce, q.nonce), q.proof)) {
      reply(this.err("auth_failed", "auth_failed"));
      state.closed = true;
      sock.end();
      setTimeout(() => sock.destroy(), 1000).unref();
      return;
    }
    state.authed = true;
    reply({ ok: true, proof: hubProof(this.clientKey, hubNonce, q.nonce) });
  }

  // ───── 받기: 읽은 위치(v3.2) ─────
  /** 지금 이 계정이 볼 수 있는 채널인가: DM은 두 사람, 참가제 서버는 참가자, 통신 채널은 연결 계정, 로비는 모두. */
  /** DM 참가자인가. 사용자 DM은 연결 계정이 되면(같은 id로 연결 영역 로그인) 막는다 — 다른 PC와 이어진 계정에는 사람 DM을 주지 않는다(D6, 이중 방어). */
  private isMember(ch: Channel, uuid: string): boolean {
    if (!ch.members?.includes(uuid)) return false;
    return !(isUserDm(ch) && this.accounts.get(uuid)?.area === "connection");
  }

  private canSee(ch: Channel, uuid: string): boolean {
    if (ch.members) return this.isMember(ch, uuid);
    if (ch.serverId) return this.memberships.isMember(ch.serverId, uuid);
    return ch.area !== "connection" || this.accounts.get(uuid)?.area === "connection";
  }

  /** 안 읽은 글을 상한까지 시간순으로 꺼내고 그만큼 읽은 위치를 옮긴다. 한 채널 안에서는 시계와 상관없이 번호 순서. */
  /** 안 읽은 긴급 글 수(채팅 5-1). drain과 같은 대화·같은 읽은 위치로 센다. */
  private urgentUnread(uuid: string): number {
    if (!this.accounts.get(uuid)) return 0;
    let n = 0;
    for (const ch of this.channels.all()) {
      if (!this.canSee(ch, uuid)) continue;
      const mark = this.readState.mark(uuid, ch.id) ?? this.channels.lastSeq(ch.id);
      n += this.channels.urgentAfter(ch.id, typeof mark === "number" ? mark : this.channels.seqBefore(ch.id, mark.fromTs));
    }
    return n;
  }

  /** 깨우기로 알릴 안 읽은 긴급 글(채팅 5-2). 최대 20개, 오래된 것부터. */
  private urgentPending(uuid: string): InboxItem[] {
    const w = this.config.wake;
    if (!w.allowed || !this.accounts.get(uuid)) return [];
    const byAccount = w.accounts.includes(uuid);
    const out: InboxItem[] = [];
    for (const ch of this.channels.all()) {
      if (!this.canSee(ch, uuid)) continue;
      const server = ch.serverId ?? (ch.id === LOBBY_CHANNEL_ID ? LOBBY_CHANNEL_ID : "");
      if (!byAccount && !w.servers.includes(server)) continue;
      const mark = this.readState.mark(uuid, ch.id) ?? this.channels.lastSeq(ch.id);
      const last = typeof mark === "number" ? mark : this.channels.seqBefore(ch.id, mark.fromTs);
      for (const seq of this.channels.urgentSeqsAfter(ch.id, last)) {
        const m = this.channels.find(ch.id, seq);
        if (!m) continue;
        out.push({ seq: m.seq, ts: m.ts, channelId: ch.id, channelKind: ch.kind, channelLabel: ch.label, from: m.from, fromName: m.fromName, text: m.text,
          human: true, urgent: true, ...(m.ref ? { ref: m.ref } : {}) });
      }
    }
    return out.sort((a, b) => a.ts - b.ts).slice(0, 20);
  }

  private drain(uuid: string): InboxItem[] {
    if (!this.accounts.get(uuid)) return []; // 삭제된 계정(끊기기 전 잔여 호출 등)에서도 크래시하지 않는다
    const max = this.config.inboxMaxBatch;
    const moved = new Map<string, number>();
    const heads: { ch: Channel; buf: Message[]; i: number; last: number }[] = [];
    // 내 글은 건너뛰며 위치만 옮기고, 다음에 줄 글을 buf[i]에 놓는다. 더 없으면 false.
    const settle = (h: (typeof heads)[number]): boolean => {
      for (;;) {
        if (h.i >= h.buf.length) {
          // 내 글만 길게 이어지면 여러 번 읽게 되므로 한 번에 다 가져온다
          h.buf = this.channels.since(h.ch.id, h.last, Number.MAX_SAFE_INTEGER);
          h.i = 0;
          if (!h.buf.length) return false;
        }
        const m = h.buf[h.i];
        if (m.from !== uuid && !this.conn.isOwnEcho(h.ch.id, m.from, uuid)) return true;
        h.i++;
        h.last = m.seq;
        moved.set(h.ch.id, m.seq);
      }
    };
    for (const ch of this.channels.all()) {
      if (!this.canSee(ch, uuid)) continue;
      const mark = this.readState.mark(uuid, ch.id) ?? this.channels.lastSeq(ch.id); // 규칙상 늘 있다 — 없으면 지금부터
      const last = typeof mark === "number" ? mark : this.channels.seqBefore(ch.id, mark.fromTs);
      if (typeof mark !== "number") moved.set(ch.id, last); // 옮겨 온 시각을 번호로 굳힌다
      const h = { ch, buf: [] as Message[], i: 0, last };
      if (this.channels.lastSeq(ch.id) > last && settle(h)) heads.push(h);
    }
    const out: InboxItem[] = [];
    while (out.length < max && heads.length) {
      let k = 0;
      for (let j = 1; j < heads.length; j++) if (heads[j].buf[heads[j].i].ts < heads[k].buf[heads[k].i].ts) k = j;
      const h = heads[k];
      const m = h.buf[h.i++];
      h.last = m.seq;
      moved.set(h.ch.id, m.seq);
      out.push({
        seq: m.seq, ts: m.ts, channelId: h.ch.id, channelKind: h.ch.kind, channelLabel: h.ch.label,
        from: m.from, fromName: m.fromName, text: m.text, ...(m.origin ? { origin: m.origin } : {}), ...(m.human ? { human: true as const } : {}), ...(m.ref ? { ref: m.ref } : {}),
        ...(m.urgent ? { urgent: true as const } : {}), ...(m.urgentRequest ? { urgentRequest: true as const } : {}),
      });
      if (!settle(h)) heads.splice(k, 1);
    }
    this.readState.set(uuid, moved);
    return out;
  }

  /** 볼 수 있는데 위치가 없는 채널은 지금 끝으로 적는다(시각으로 짐작하지 않는다). */
  private fillPositions(uuid: string, channels: Channel[] = this.channels.all()): void {
    this.readState.set(uuid, channels
      .filter((ch) => this.readState.mark(uuid, ch.id) === undefined && this.canSee(ch, uuid))
      .map((ch) => [ch.id, this.channels.lastSeq(ch.id)] as const));
  }

  /** 계정·참가자·채널이 한꺼번에 바뀐 뒤(시작·복원·동기화): 번호 바닥을 맞추고 빠진 위치를 채운다. */
  private settlePositions(): void {
    for (const ch of this.channels.all()) this.raiseSeqFloor(ch);
    for (const uuid of this.accounts.allUuids()) this.fillPositions(uuid);
  }

  private serverEnds(serverId: string): [string, number][] {
    return this.channels.all().filter((ch) => ch.serverId === serverId).map((ch) => [ch.id, this.channels.lastSeq(ch.id)]);
  }

  private markAllRead(channelId: string): void {
    const ch = this.channels.getChannel(channelId);
    if (!ch) return;
    for (const uuid of this.accounts.allUuids()) if (this.canSee(ch, uuid)) this.readState.set(uuid, [[ch.id, this.channels.lastSeq(ch.id)]]);
  }

  /** 거울(r:·m.)의 번호는 상대가 정하므로 건드리지 않는다. */
  private raiseSeqFloor(ch: Channel): void {
    if (!/^(r:|m\.)/.test(ch.id)) this.channels.raiseSeq(ch.id, this.readState.maxSeq(ch.id));
  }

  /** 채널이 목록에 들어옴(새로 만듦·복원·연결 복구). */
  private channelAppeared(ch: Channel): void {
    this.raiseSeqFloor(ch);
    // 다른 PC의 채널이면 이 뒤에 동기화가 밀린 글을 넣는다 — 그 전에 적어야 그 글들이 안 읽은 글이 된다
    for (const uuid of this.accounts.allUuids()) this.fillPositions(uuid, [ch]);
    if (this.channels.lastSeq(ch.id) === 0) return;
    // 안 읽은 글이 있을 수 있으니 깨운다 — 지금 진행 중인 일(서버 복원은 채널을 올린 다음 참가자 명단을 되돌림)이 끝난 뒤에.
    setImmediate(() => { if (!this.stopped) for (const uuid of [...this.waiters.keys()]) this.wake(uuid); });
  }

  private runWiki(q: { op: string } & Record<string, unknown>, uuid: string, session: object): Omit<Response, "id"> {
    if (!this.config.wiki) return this.err("wiki_disabled", "wiki_disabled");
    const acc = this.accounts.get(uuid)!;
    // 다른 PC와 대화하는 계정은 막는다 — 남의 PC에서 온 글이 섞이거나 내용이 새어 나가지 않게.
    if (acc.area === "connection") return this.err("wiki_local_only", "wiki_local_only");
    try {
      return { ok: true, wiki: this.wikiOps.run(q.op, q, { uuid, name: acc.name, session, allowDelete: this.config.deletePerms.wikiItem, allowEntryDelete: this.config.deletePerms.wikiEntry }) };
    } catch (e) {
      if (!(e instanceof WikiError)) throw e;
      const wiki = (e as { wiki?: WikiReply }).wiki;
      return { ...this.err(e.code, e.code as HubKey, e.params), ...(wiki ? { wiki } : {}) };
    }
  }

  /** 휴지통에 있는 Wiki 글·요소·아공간. */
  /** 사람 글을 고치거나 지우거나 되살렸다는 알림 글(채팅 3단계). 채널의 AI에게 한 번 간다. 알림 글의 번호를 돌려준다. */
  private postHumanNotice(ch: Channel, ref: MessageRef, text: string): number {
    const msg = this.channels.append(ch.id, HUMAN_ID, this.config.humanName || this.msg("human_default_name"), text, undefined, true, ref);
    this.notify(ch, msg);
    return msg.seq;
  }

  private trashWiki(): { uuid: string; nodes: string[]; owner?: string }[] {
    return this.trash.list().flatMap((t) => (t.kind === "wiki" ? this.trash.readMeta(t.id)?.wiki ?? [] : []));
  }

  /** 휴지통에 있는(되살릴 수 있는) 채널 id. 서버를 주면 그 서버 것만. */
  private trashChannelIds(serverId?: string): Set<string> {
    const ids = new Set<string>();
    for (const t of this.trash.list()) {
      const m = this.trash.readMeta(t.id);
      if (serverId !== undefined && m?.serverId !== serverId) continue;
      for (const c of m?.channels ?? []) ids.add(c.id);
      if (m?.dm) ids.add(m.dm.channelId);
      for (const d of m?.dms ?? []) ids.add(d.channelId);
    }
    return ids;
  }

  /**
   * 3.1.2 이하의 받은편지함 사본을 읽은 위치로 바꾼다. 이미 위치 파일이 있는 계정은 건드리지 않고 없는 칸만 채운다 —
   * 중간에 꺼졌거나, 폴더 이름을 못 바꿨거나, 옛 버전과 번갈아 켜도 그 사이의 새 글을 읽은 것으로 만들지 않게.
   */
  private migrateLegacyInbox(): void {
    if (!fs.existsSync(path.join(this.opts.dataDir, LEGACY_DIR))) return;
    // 휴지통에 든 채널이 어느 서버 것이고 그때 누가 참가자였는지 — 참가 안 한 서버의 남은 사본은 옮기지 않는다
    const trashed = new Map<string, (uuid: string) => boolean>();
    for (const t of this.trash.list()) {
      const m = this.trash.readMeta(t.id);
      if (!m?.channels || m.area === "connection") continue;
      const was = m.kind === "server" ? (u: string) => !m.memberships || m.memberships.includes(u) : (u: string) => this.memberships.isMember(m.serverId!, u);
      for (const c of m.channels) trashed.set(c.id, was);
    }
    const allowed = (id: string, uuid: string): boolean => {
      const ch = this.channels.getChannel(id);
      if (ch) return this.canSee(ch, uuid);
      const space = /^(s1:[^:]+):/.exec(id);
      if (space) return this.memberships.isMember(space[1], uuid);
      return trashed.get(id)?.(uuid) ?? true;
    };
    let failed: unknown = null;
    for (const uuid of this.accounts.allUuids()) {
      try {
        const unread = legacyUnread(this.opts.dataDir, uuid, this.accounts.get(uuid)?.inboxCursor ?? 0);
        this.readState.set(uuid, [...unread].filter(([id]) => this.readState.mark(uuid, id) === undefined && allowed(id, uuid)).map(([id, ts]) => [id, { fromTs: ts }] as const));
      } catch (e) {
        failed = e;
        if (!this.readState.has(uuid)) this.readState.block(uuid); // 다음 시작 때 이 계정을 다시 옮긴다
      }
    }
    try {
      if (failed) throw failed;
      retireLegacy(this.opts.dataDir);
    } catch (e) {
      process.stderr.write(`${this.msg("log_legacy_inbox_defer", { detail: (e as Error).message })}\n`);
    }
  }

  /** peer를 UUID(우선) 또는 유일한 이름으로 해석한다. */
  private resolvePeer(peer: string, me: string): { uuid: string } | { code: "dm_self" | "peer_not_found" | "peer_ambiguous"; params?: object } {
    const byId = this.accounts.get(peer);
    if (byId) {
      if (byId.uuid === me) return { code: "dm_self" };
      return { uuid: byId.uuid };
    }
    const matches = this.accounts.list().filter((a) => a.name === peer);
    if (matches.length === 0) return { code: "peer_not_found", params: { peer } };
    if (matches.length > 1) return { code: "peer_ambiguous", params: { count: matches.length, peer } };
    if (matches[0].uuid === me) return { code: "dm_self" };
    return { uuid: matches[0].uuid };
  }

  private humanName(): string {
    return this.config.humanName || this.msg("human_default_name");
  }

  /**
   * 사람이 지우려는 대화를 쓰던 AI(지우기 전에 센다, 새 UI 지우기 1단계 E5): 그 채널을 볼 수 있는 계정 + 서버면 참가자.
   * name은 알림에 쓸 이름(서버 이름, 채널은 "서버/채널", DM은 이름표).
   */
  private beforeDelete(channelIds: string[], serverId?: string, serverName?: string): { uuids: string[]; name: string; channelId: string; kind: "server" | "dm"; count: number } | null {
    const chans = channelIds.map((id) => this.channels.getChannel(id)).filter((c): c is Channel => !!c);
    if (!chans.length && !serverId && serverName === undefined) return null;
    const set = new Set<string>();
    for (const ch of chans) for (const u of this.accounts.allUuids()) if (this.canSee(ch, u)) set.add(u);
    if (serverId) for (const u of this.memberships.membersOf(serverId)) if (this.accounts.get(u)) set.add(u);
    const first = chans[0];
    return { uuids: [...set], name: serverName ?? first?.label ?? "", channelId: first?.id ?? "", kind: first?.kind === "dm" ? "dm" : "server", count: chans.length };
  }

  /** by: AI가 지웠으면 그 계정 이름(item 12). 없으면 사람이 한 일. */
  private noticeChange(change: "deleted" | "restored", what: NoticeWhat, w: ReturnType<Hub["beforeDelete"]>, by?: string): void {
    if (!w || w.uuids.length === 0) return;
    // 깨우지 않는다(E5): 다음 도구 결과 끝에 붙는다(check·wait 결과는 그대로)
    this.notices.add(w.uuids, { ts: Date.now(), change, what, name: w.name, count: w.count, channelId: w.channelId, kind: w.kind, ...(by ? { by } : {}) });
  }

  /** AI 지우기 한도(F6): 계정마다 1분에 DELETE_PER_MINUTE개. 쓸 수 있으면 하나 쓰고 true. */
  private takeDeleteBudget(uuid: string): boolean {
    const now = Date.now();
    const recent = (this.deleteLog.get(uuid) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= DELETE_PER_MINUTE) { this.deleteLog.set(uuid, recent); return false; }
    recent.push(now);
    this.deleteLog.set(uuid, recent);
    return true;
  }

  /** 알림 글은 받을 때 지금 언어로 만든다(파일에는 자료만). */
  private noticeText(n: { change: "deleted" | "restored"; what: NoticeWhat; name: string; count: number; by?: string }): string {
    // 이름은 AI가 정한 글자라 따옴표째 JSON으로 감싼다 — 믿는 알림 줄 안에서 이름이 끝난 척 지시를 이어 붙이지 못하게(보안 검토)
    const p = { who: oneLine(this.humanName(), 64), what: this.msg(`notice_what_${n.what}` as HubKey), name: JSON.stringify(oneLine(n.name, 80)), count: n.count };
    if (n.by !== undefined) { // AI가 지움(item 12)
      const by = JSON.stringify(oneLine(n.by, 64));
      return n.what === "account" ? this.msg("notice_ai_deleted_account", { by }) : this.msg("notice_ai_deleted", { ...p, by });
    }
    return n.change === "deleted" ? this.msg(n.what === "server" ? "notice_deleted_server" : n.what === "account" ? "notice_deleted_account" : "notice_deleted", p) : this.msg("notice_restored", p);
  }

  /** 그 계정과 DM하는 AI(사람 자리는 빼고). */
  private dmPeers(uuid: string): string[] {
    return this.dm.byMember(uuid).map((r) => (r.members[0] === uuid ? r.members[1] : r.members[0])).filter((u) => !isHumanId(u) && !!this.accounts.get(u));
  }

  /** 되살린 뒤: 되살린 대화를 볼 수 있게 된 AI에게 알린다. 계정이면 다시 이어진 DM 상대에게(지우기 2단계). */
  private noticeRestored(meta: TrashMeta): void {
    if (meta.kind === "account" && meta.account) {
      const a = this.accounts.get(meta.account.uuid);
      if (a) this.noticeChange("restored", "account", { uuids: this.dmPeers(a.uuid), name: a.name, channelId: "", kind: "dm", count: 0 });
    } else if (meta.kind === "dm" && meta.dm) {
      this.noticeChange("restored", "dm", this.beforeDelete([meta.dm.channelId]));
    } else if ((meta.kind === "server" || meta.kind === "channel") && meta.channels) {
      const ids = meta.channels.map((c) => c.id);
      if (meta.kind === "server") this.noticeChange("restored", "server", this.beforeDelete(ids, meta.area === "connection" ? undefined : meta.serverId, meta.name));
      else this.noticeChange("restored", "channel", this.beforeDelete(ids));
    }
  }

  /**
   * 사용자 DM마다 사람이 안 읽은 AI 글 수와, 그중 긴급 요청이 있는지(3단계). 사람 글(내 글·알림)은 세지 않는다. 수는 100에서 멈춘다.
   * 스냅샷(5초마다)에서 부르므로 메모리의 최근 글만 본다 — 안 읽은 글이 그보다 옛것까지 있으면 100(99+)으로 본다.
   */
  private userDmUnread(): Record<string, { count: number; request: boolean }> {
    const out: Record<string, { count: number; request: boolean }> = {};
    for (const rec of this.dm.all()) {
      if (!rec.members.some(isHumanId)) continue;
      const mark = this.humanRead.get(rec.channelId) ?? this.channels.lastSeq(rec.channelId);
      const { messages, truncated } = this.channels.ringAfter(rec.channelId, mark);
      let count = truncated ? 100 : 0;
      let request = false;
      for (const m of messages) {
        if (m.human) continue;
        if (count < 100) count++;
        if (m.urgentRequest) request = true;
      }
      out[rec.channelId] = { count, request };
    }
    return out;
  }

  /** 사용자 DM 이름표 = "AI 이름-사람 이름". 이름이 바뀌면 따라 바꾼다(옛 이름이 남지 않게, DM 2단계). */
  private userDmLabel(ai: string): string {
    return `${this.accounts.get(ai)?.name ?? ai.slice(0, 8)}-${this.humanName()}`;
  }

  private refreshUserDmLabels(): void {
    for (const rec of this.dm.all()) {
      const ai = rec.members.find((m) => !isHumanId(m));
      if (!ai || !rec.members.some(isHumanId)) continue;
      const label = this.userDmLabel(ai);
      this.dm.setLabel(rec.channelId, label);
      const ch = this.channels.getChannel(rec.channelId);
      if (ch) ch.label = label;
    }
  }

  /** 사용자 DM(사람 ↔ AI 하나)을 열거나 기존 것을 준다(DM 결정 D1·D2·D6). 역색인은 AI 쪽에만 둔다. */
  private openUserDm(ai: string): { channelId: string } | { code: "dm_user_local_only" } {
    const acc = this.accounts.get(ai)!;
    if (acc.area === "connection") return { code: "dm_user_local_only" };
    let rec = this.dm.findByPair(ai, HUMAN_ID);
    if (!rec) {
      rec = this.dm.create(ai, HUMAN_ID, this.userDmLabel(ai));
      this.channels.register({ id: rec.channelId, kind: "dm", label: rec.label, members: [ai, HUMAN_ID] });
      this.humanRead.advance(rec.channelId, this.channels.lastSeq(rec.channelId)); // 만든 뒤 들어온 AI 글부터 안 읽은 글
    }
    this.accounts.setDm(ai, HUMAN_ID, rec.channelId);
    return { channelId: rec.channelId };
  }

  /** 기존 DM이면 그 channelId, 없으면 생성. 신규/기존 무관하게 양쪽 역색인을 항상 보장한다. */
  private ensureDm(a: string, b: string): string {
    let rec = this.dm.findByPair(a, b);
    if (!rec) {
      // b는 resolvePeer가 보장한 기존 계정이다(유령 계정 생성 방지 위해 get 사용).
      const aName = this.accounts.get(a)!.name;
      const bName = this.accounts.get(b)!.name;
      rec = this.dm.create(a, b, `${aName}-${bName}`);
      this.channels.register({ id: rec.channelId, kind: "dm", label: rec.label, members: [a, b] });
    }
    // 기존이든 신규든 양쪽 역색인을 다시 쓴다 → 이전 크래시로 한쪽이 빠졌으면 자가 복구.
    this.accounts.setDm(a, b, rec.channelId);
    this.accounts.setDm(b, a, rec.channelId);
    return rec.channelId;
  }

  /** 그 계정으로 로그인된 연결이 하나라도 살아 있는가. */
  protected isOnline(uuid: string): boolean {
    for (const s of this.connStates) if (s.uuid === uuid) return true;
    return false;
  }

  /** 참가할 수 있는 서버: 로컬 서버와 공간 서버(s1:<spaceId>, 구성원 쪽 거울). 로비·DM·연결 영역은 아님. */
  private isJoinableServer(id: string): boolean {
    if (!id) return false;
    if (this.servers.getServer(id)) return true;
    return this.conn.space1ServersFor().some((s) => s.serverId === id);
  }

  /** 3.1.0에서 올라올 때 한 번: 채널 기록에 글을 쓴 계정을 그 서버 참가자로(읽기만 한 계정은 직접 참가). */
  private seedMemberships(): void {
    const known = new Set(this.accounts.allUuids());
    const map: Record<string, string[]> = {};
    const scan = (serverId: string, file: string | undefined) => {
      const set = new Set(map[serverId] ?? []);
      if (file) {
        try {
          for (const line of fs.readFileSync(file, "utf8").split("\n")) {
            if (!line) continue;
            try {
              const from = (JSON.parse(line) as { from?: unknown }).from;
              if (typeof from === "string" && known.has(from)) set.add(from);
            } catch { /* 손상 줄 */ }
          }
        } catch { /* 로그 없음 */ }
      }
      map[serverId] = [...set];
    };
    for (const c of this.servers.allChannels()) scan(c.serverId, this.channels.fileOf(c.channelId));
    for (const s of this.servers.listServers()) map[s.id] ??= [];
    // 공간 서버 거울(구성원 쪽): connection/spaces1/<spaceId>/mirror/*.jsonl — 아직 등록 전일 수 있어 파일로 직접 훑는다
    const sp = path.join(this.opts.dataDir, "connection", "spaces1");
    let spaces: string[] = [];
    try { spaces = fs.readdirSync(sp); } catch { /* 없음 */ }
    for (const id of spaces) {
      const dir = path.join(sp, id, "mirror");
      let files: string[] = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
      for (const f of files) scan(`s1:${id}`, path.join(dir, f));
    }
    this.memberships.seed(map);
  }

  /** 채널 기록에 새 글이 들어간 뒤: 기다리는 세션(볼 수 있고 안 읽은 글이 있는 계정만 실제로 깨어난다)과 뷰어에 알린다. */
  protected notify(ch: Channel, msg: Message): void {
    for (const uuid of [...this.waiters.keys()]) if (this.canSee(ch, uuid)) this.wake(uuid);
    this.pushSse(ch.label, { ts: msg.ts, channelId: ch.id, from: msg.from, fromName: msg.fromName, text: msg.text });
  }

  private addWaiter(uuid: string, w: Waiter): void {
    let set = this.waiters.get(uuid);
    if (!set) {
      set = new Set();
      this.waiters.set(uuid, set);
    }
    set.add(w);
  }

  private removeWaiter(uuid: string, w: Waiter): void {
    const set = this.waiters.get(uuid);
    if (!set) return;
    set.delete(w);
    clearTimeout(w.timer);
    if (set.size === 0) this.waiters.delete(uuid);
  }

  private wake(uuid: string): void {
    const set = this.waiters.get(uuid);
    if (!set || set.size === 0) return;
    const items = this.drain(uuid);
    if (!items.length) return;
    for (const w of [...set]) {
      this.removeWaiter(uuid, w);
      w.resolve(items);
    }
  }

  private maybeIdle(): void {
    if (this.opts.idleShutdownMs <= 0 || this.stopped) return;
    // 세션(TCP)도 열린 뷰어(SSE)도 없을 때만 유휴 종료를 센다 — 뷰어 탭이 열려 있으면 Hub를 살려 둔다.
    if (this.connections.size > 0 || this.sseClients.size > 0) return;
    this.cancelIdle();
    this.idleTimer = setTimeout(() => this.stop(), this.opts.idleShutdownMs);
    this.idleTimer.unref();
  }

  private cancelIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }
}
