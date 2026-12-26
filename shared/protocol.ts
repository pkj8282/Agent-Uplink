// v2 프로토콜 상수와 타입.
import type { WikiReply } from "./wiki.js";

export const MAGIC = "agent-uplink";
export const PROTOCOL_VERSION = 3;
export const DEFAULT_TCP_PORT = 47800;
export const DEFAULT_HTTP_PORT = 47801;
export const LOBBY_CHANNEL_ID = "lobby";
/** 다른 PC로 보내는 사람 글의 보낸 이(채팅 4단계, 계정 id 규칙을 지키는 이름). 사람 표시는 따로 human 칸으로 간다. */
export const HUMAN_WIRE_ID = "_user";
/** 서버·채널·계정 표시 이름 최대 길이(코드포인트). */
export const NAME_MAX = 64;
/** 메시지 본문 최대 길이(UTF-16 길이 기준 — JS 문자열 length). */
export const MAX_TEXT_LENGTH = 65536;
/** read·통신 c_read 한 번에 돌려주는 최대 메시지 수(Hub가 직접 자른다 — v3 Minor ②). */
export const MAX_READ_LIMIT = 500;
/** 숨은 문자를 이스케이프한 뒤의 본문 최대 길이(v2.1.3) — 폭 0 문자 하나가 8자(\u{200B})로 늘어나는 증폭을 막는다. */
export const MAX_STORED_TEXT_LENGTH = 2 * MAX_TEXT_LENGTH;

export type ChannelKind = "dm" | "server";

/** 원격(다른 PC의 Hub)에서 온 메시지의 출처(v3.0). 서버가 붙이며 본문으로 위조할 수 없다. */
export interface MessageOrigin {
  scope: "remote";
  spaceName: string;
  hubUser: string;
}

export interface Channel {
  id: string;
  kind: ChannelKind;
  label: string;
  members: string[] | null; // null = 전체 공개(모든 계정), 배열 = 해당 uuid만(DM)
  /** 연결 계정 전용 채널(v3.0: Connection Communications·원격 거울). 로컬 계정은 보내기·읽기 불가. */
  area?: "connection";
  /** 참가제 서버의 채널이면 그 서버 id(v3.1.1: 로컬 서버·공간 서버 s1:<id>). 있으면 그 서버 참가자만 받고 읽고 쓴다. 로비·DM·연결 영역은 없음. */
  serverId?: string;
}

export interface Message {
  seq: number; // 채널별 단조 증가
  ts: number;
  channelId: string;
  from: string; // 발신 계정 uuid
  fromName: string;
  text: string;
  origin?: MessageOrigin;
  /** 이 PC의 사람이 관리 앱에서 쓴 글(채팅 2단계). Hub만 붙이며 send로는 붙일 수 없다. 관리 열쇠를 읽을 수 있으면 흉내 낼 수 있어 증명은 아니다. */
  human?: true;
  /** 사람이 고친 시각(채팅 3단계). */
  editedAt?: number;
  /** 사람 글을 고치거나 지우거나 되살렸다는 알림 글(채팅 3단계), 긴급 요청을 올린 글(5-1). quote = 원래 글 앞부분. */
  ref?: MessageRef;
  /** 사람이 붙인 긴급 표시(채팅 5-1). 사람 글에만 — AI는 붙일 수 없다. */
  urgent?: true;
  /** AI가 사람에게 보내는 긴급 요청(채팅 5-1). 긴급은 아니다 — 사람이 보고 올린다. */
  urgentRequest?: true;
}

export interface MessageRef {
  kind: "edit" | "delete" | "restore" | "raise";
  seq: number;
  quote: string;
  /** raise: 요청한 AI의 이름. */
  name?: string;
}

/** 글의 추가 표시(채팅 5-1). */
export interface MessageFlags {
  urgent?: true;
  urgentRequest?: true;
}

export interface InboxItem {
  seq: number; // 채널별 번호(v3.2 — 그 전에는 계정 인박스 번호)
  ts: number;
  channelId: string;
  channelKind: ChannelKind;
  channelLabel: string;
  from: string;
  fromName: string;
  text: string;
  origin?: MessageOrigin;
  human?: true;
  ref?: MessageRef;
  urgent?: true;
  urgentRequest?: true;
}

export interface AccountInfo {
  uuid: string;
  name: string;
  description?: string;
  online?: boolean;
  area?: "connection";
  /** 다른 Hub의 연결 계정(v3.0) — 연결 계정에게만 보인다. */
  remote?: { spaceName: string; hubUser: string };
}

export interface AccountStatus {
  uuid: string;
  exists: boolean;
  name: string;
  description: string;
  online: boolean;
  area?: "connection";
}

export interface TrashItemInfo {
  id: string;
  kind: "channel" | "server" | "account" | "orphan" | "dm" | "wiki" | "message";
  name: string;
  serverName?: string;
  deletedAt: number;
  deletedBy: "admin" | "mcp" | "recovery";
  /** AI가 지웠으면 그 계정 이름(item 12). */
  deletedByName?: string;
  bytes: number;
  fileCount: number;
  intact: boolean;
  restorable: boolean;
  dmLeftover?: number;
  /** 삭제·복원이 아직 끝나지 않은 항목(v2.1.3) — 휴지통 비우기는 이것을 지우지 않는다. */
  pending?: true;
  /** 통신 서버·채널(Connection Communications)에서 지운 항목(v3.0). */
  area?: "connection";
}

/** 유니코드 스테가노그래피 감독 기록(v2.1.2): Hub 입구에서 숨은 문자를 보이는 글자로 바꾼 한 건. preview는 이스케이프된 앞 80 코드포인트. */
export interface SecurityFinding {
  ts: number;
  source: "request" | "disk";
  where: string; // 요청 op(send·set_name…) 또는 디스크 파일 종류(accounts·servers·dm·log·inbox)
  field: string; // name·description·text·fromName·channelLabel·label
  account?: string; // 요청한 계정 또는 그 레코드의 계정
  counts: Record<string, number>; // 종류별 개수(FindingKind)
  preview: string;
}

export interface NameConflict {
  kind: "server" | "channel";
  name: string;
  to: string;
}

export interface RestoreReport {
  renamed: { kind: "server" | "channel"; from: string; to: string }[];
  recreatedServer?: { id: string; name: string };
  dmsRestored: number;
  dmsLeft: number;
  itemRemoved: boolean;
  /** 되살린 사람 글(채팅 3단계) — Hub가 채널의 AI에게 알림을 보낸다. */
  restoredMessage?: { channelId: string; seq: number };
}

export type Request =
  | { op: "hello"; id: number }
  | { op: "auth"; id: number; nonce: string; proof: string }
  | { op: "viewer_ticket"; id: number; page?: unknown /* "wiki" = Wiki 화면에서 시작 */ }
  | { op: "login"; id: number; uuid: string; name?: string; exclusive?: boolean; sessionToken?: string; area?: "connection"; resume?: boolean }
  | { op: "set_profile"; id: number; description: string }
  | { op: "account_status"; id: number; uuids: string[] }
  | { op: "whoami"; id: number }
  | { op: "set_name"; id: number; name: string }
  | { op: "list_accounts"; id: number }
  | { op: "send"; id: number; channelId: string; text: string; urgentRequest?: boolean }
  | { op: "urgent_status"; id: number; takeNotices?: boolean }
  | { op: "delete"; id: number; kind: "message" | "dm" | "account"; channelId?: string; seq?: number; confirm?: string }
  | { op: "urgent_pending"; id: number }
  | { op: "read"; id: number; channelId: string; limit?: number }
  | { op: "check"; id: number }
  | { op: "wait"; id: number; timeoutMs?: number }
  | { op: "open_dm"; id: number; peer: string }
  | { op: "list_dms"; id: number }
  | { op: "create_server"; id: number; name: string }
  | { op: "list_servers"; id: number }
  | { op: "join_server"; id: number; serverId: string }
  | { op: "leave_server"; id: number; serverId: string }
  | { op: "create_channel"; id: number; serverId: string; name: string }
  | { op: "list_channels"; id: number; serverId: string }
  | { op: "delete_channel"; id: number; channelId: string }
  | { op: "delete_server"; id: number; serverId: string }
  // 관리 잠금. 잠금이 켜져 있으면 다른 admin_*에도 session이 필요하다.
  | { op: "admin_lock_status"; id: number; token: string; session?: string }
  | { op: "admin_unlock"; id: number; token: string; secret?: string; code?: string; hwnd?: string }
  | { op: "admin_reauth"; id: number; token: string; session: string; secret?: string; code?: string; hwnd?: string }
  | { op: "admin_touch"; id: number; token: string; session: string }
  | { op: "admin_relock"; id: number; token: string; session: string }
  | { op: "admin_lock_enroll"; id: number; token: string; session?: string }
  | { op: "admin_lock_enroll_check"; id: number; token: string; session?: string; method: "hello" | "otp"; secret?: string; code?: string; hwnd?: string }
  | { op: "admin_snapshot"; id: number; token: string; withTrash?: boolean }
  | { op: "admin_send"; id: number; token: string; channelId: string; text: string; urgent?: boolean }
  | { op: "admin_raise"; id: number; token: string; channelId: string; seq: number }
  | { op: "admin_edit"; id: number; token: string; channelId: string; seq: number; text: string }
  | { op: "admin_delete_message"; id: number; token: string; channelId: string; seq: number }
  | { op: "admin_wiki"; id: number; token: string; read: "explore" | "search" | "read"; args?: Record<string, unknown> }
  | { op: "admin_read"; id: number; token: string; channelId: string; before?: number; after?: number; limit?: number }
  | { op: "admin_set_config"; id: number; token: string; patch: { maxChannelsPerServer?: number; allowDevDelete?: boolean; inboxMaxBatch?: number; wiki?: unknown; language?: unknown; humanName?: unknown; wake?: unknown } }
  | { op: "admin_delete_channel"; id: number; token: string; channelId: string }
  | { op: "admin_delete_server"; id: number; token: string; serverId: string }
  | { op: "admin_delete_account"; id: number; token: string; uuid: string }
  | { op: "admin_delete_dm"; id: number; token: string; channelId: string }
  | { op: "admin_open_dm"; id: number; token: string; uuid: string }
  | { op: "admin_mark_read"; id: number; token: string; channelId: string; seq: number }
  | { op: "admin_restore_trash"; id: number; token: string; trashId?: string; confirmRename?: boolean }
  | { op: "admin_empty_trash"; id: number; token: string }
  | { op: "admin_sync_memberships"; id: number; token: string };

export interface Response {
  ok: boolean;
  id: number;
  magic?: string;
  version?: number;
  nonce?: string; // hello
  proof?: string; // auth
  url?: string; // viewer_ticket
  uuid?: string;
  name?: string;
  accounts?: AccountInfo[];
  description?: string; // whoami / set_profile
  statuses?: AccountStatus[]; // account_status
  seq?: number;
  messages?: Message[];
  more?: boolean; // admin_read: 더 옛 글이 있다
  count?: number; // urgent_status: 안 읽은 긴급 글 수
  notices?: string[]; // urgent_status(takeNotices): 사람이 대화를 지우거나 되살린 알림 — 꺼내면 지워진다(새 UI 지우기 1단계)
  items?: InboxItem[];
  channelId?: string; // open_dm / create_channel
  dms?: { peer: string; peerName: string; channelId: string; peerDescription: string; peerOnline: boolean }[]; // list_dms
  serverId?: string; // create_server
  servers?: { serverId: string; name: string; channelCount: number; area?: "connection"; remote?: { spaceName: string; hubUser: string }; joined?: boolean }[]; // list_servers
  changed?: boolean; // join_server·leave_server: 새로 참가했거나 빠졌으면 true(v3.1.1)
  channels?: { channelId: string; name: string }[]; // list_channels
  config?: { maxChannelsPerServer: number; allowDevDelete: boolean; inboxMaxBatch: number; wiki?: boolean; humanName?: string; wake?: { allowed: boolean; accounts: string[]; servers: string[] }; deletePerms?: { server: boolean; channel: boolean; wikiItem: boolean; wikiEntry: boolean; message: boolean; dm: boolean; account: boolean } }; // admin_snapshot/set_config
  snapshotServers?: { id: string; name: string; channels: { id: string; name: string }[] }[]; // admin_snapshot
  snapshotAccounts?: { uuid: string; name: string; description: string; online: boolean }[]; // admin_snapshot
  snapshotDms?: { channelId: string; members: string[]; label: string }[]; // admin_snapshot
  /** 사람이 안 읽은 AI 글 수(사용자 DM에만, 100에서 멈춤)와 그중 긴급 요청이 있는지 — admin_snapshot(사용자 DM 3단계). */
  userDmUnread?: Record<string, { count: number; request: boolean }>;
  /** AI가 지운 때(최근 100개, ms) — admin_snapshot(item 12). */
  aiDeletes?: number[];
  trash?: TrashItemInfo[]; // admin_snapshot
  trashOmitted?: true; // admin_snapshot(withTrash: false) — 휴지통 목록을 일부러 뺐다(옛 Hub의 "지원 안 함"과 구별)
  securityFindings?: SecurityFinding[]; // admin_snapshot(최근 100건, v2.1.2)
  saveBlocked?: string[]; // admin_snapshot: 이번 실행 동안 저장을 멈춘 색인(데이터 폴더 기준, v3.0)
  memberships?: Record<string, string[]>; // admin_snapshot: 서버 참가자 종합 리스트(서버 관점 현재 참가자, v3.1.1)
  membershipHistory?: Record<string, string[]>; // admin_snapshot: 서버 관점 참가 전적
  membershipAccounts?: Record<string, string[]>; // admin_snapshot: 참가자 관점(계정 → 서버)
  repaired?: number; // admin_sync_memberships: 두 관점이 달라 참가로 맞춘 짝 수
  removedServers?: number; // admin_sync_memberships
  removedMembers?: number; // admin_sync_memberships
  addedServers?: number; // admin_sync_memberships
  restored?: RestoreReport; // admin_restore_trash
  removed?: number; // admin_empty_trash
  wiki?: WikiReply; // wiki_*(v3.3)
  lock?: { method: "hello" | "otp" | null; broken: boolean; unlocked: boolean }; // admin_lock_status
  session?: string; // admin_unlock
  secret?: string; // admin_lock_enroll
  retryAt?: number; // lock_wait
  error?: string;
  code?: string; // 관리 앱이 문구로 바꾸는 오류 코드(휴지통 op)
  conflicts?: NameConflict[]; // admin_restore_trash: code=name_conflict
}
