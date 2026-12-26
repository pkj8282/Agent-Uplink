// 테스트 전용 도우미(dist 제외 — tsconfig exclude): 보안 준비를 마친 Hub, v3 핸드셰이크를 하는 원시 클라이언트.
import net from "node:net";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeFrame, FrameDecoder } from "../shared/framing.js";
import { newNonce, clientProof, hubProof, proofEquals } from "../shared/auth.js";
import { readClientKey } from "../shared/clientKey.js";
import { Response } from "../shared/protocol.js";
import { Hub, HubLimits } from "./server.js";
import { SecureDeps } from "./secure.js";
import type { LockState, LockStore } from "./lockStore.js";
import type { HelloVerifier } from "./hello.js";
import type { LangSetting } from "../shared/i18n.js";
import { newJoinToken } from "../shared/connCrypto.js";
import { encodeInvite, type InvitePayload } from "../shared/invite.js";
import type { ProfileId } from "../shared/cryptoProfile.js";
import { ConnectionStore } from "./connection/store.js";
import { ConnListener, type ConnPeer } from "./connection/listener.js";

/** win32 경로(PowerShell·icacls)를 건너뛴다 — 실제 경로는 secure.test.ts가 주입·통합 테스트로 검증한다. */
export const TEST_SECURE_DEPS: SecureDeps = {
  platform: "linux",
  currentUserSid: async () => "S-1-5-21-test",
  findForeign: async () => ({ count: 0, samples: [] }),
  restrictAcl: async () => ({ ok: true }),
};

/** 메모리 잠금 저장소(기본 꺼짐). 시험은 실제 HKLM을 읽지도 쓰지도 않는다. */
export class MemoryLockStore implements LockStore {
  state: LockState = { method: null, events: [] };
  read(): LockState { return { ...this.state, events: [...this.state.events] }; }
  addEvent(name: string): void { this.state.events.push(name); }
}

const tempDirs: string[] = [];

/** 테스트 임시 폴더. 테스트 프로세스가 끝날 때(--test-force-exit의 process.exit 포함) 한꺼번에 지운다.
 *  삭제 실패(아직 파일을 잡은 Hub 자식 등)는 테스트 결과에 영향을 주지 않는다. mkdtemp를 직접 쓰지 말 것(tempDir.test.ts가 검사). */
export function tempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (tempDirs.push(d) === 1) {
    process.on("exit", () => {
      for (const dir of tempDirs) {
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* 결과에 영향 없음 */ }
      }
    });
  }
  return d;
}

const dataDirByPort = new Map<number, string>();

export function registerTestHub(port: number, dataDir: string): void {
  dataDirByPort.set(port, dataDir);
}

/** 테스트 데이터 폴더에 언어를 정해 둔다(config.json이 이미 있으면 그대로 둔다). N/A면 아무것도 쓰지 않는다. */
export function seedLanguage(dataDir: string, language: LangSetting): void {
  const file = path.join(dataDir, "config.json");
  if (language === "N/A" || fs.existsSync(file)) return;
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ language }));
}

/** language 기본값 "ko": 기존 테스트의 한국어 문구 단정을 유지한다. 영어·N/A 경로는 명시해서 시험한다. */
export async function startTestHub(opts: { dataDir?: string; http?: boolean; limits?: Partial<HubLimits>; language?: LangSetting; connBackoffMs?: number[]; storageApiBase?: string; supabaseInsecureForTest?: boolean; space1BackendForTest?: (repo: string) => import("./connection/storage/backend.js").StorageBackend; idleShutdownMs?: number; lockStore?: LockStore; helloVerifier?: HelloVerifier } = {}): Promise<{ hub: Hub; port: number; dataDir: string }> {
  const dataDir = opts.dataDir ?? tempDir("uplink-t-");
  seedLanguage(dataDir, opts.language ?? "ko");
  const hub = new Hub({
    tcpPort: 0, httpPort: 0, dataDir, idleShutdownMs: opts.idleShutdownMs ?? 0,
    lockStore: opts.lockStore ?? new MemoryLockStore(),
    ...(opts.helloVerifier ? { helloVerifier: opts.helloVerifier } : {}),
    ...(opts.limits ? { limits: opts.limits } : {}),
    ...(opts.connBackoffMs ? { connBackoffMs: opts.connBackoffMs } : {}),
    ...(opts.storageApiBase ? { storageApiBase: opts.storageApiBase } : {}),
    ...(opts.supabaseInsecureForTest ? { supabaseInsecureForTest: true } : {}),
    ...(opts.space1BackendForTest ? { space1BackendForTest: opts.space1BackendForTest } : {}),
  });
  await hub.startTcp();
  if (opts.http) await hub.startHttp();
  await hub.secure(TEST_SECURE_DEPS);
  registerTestHub(hub.tcpAddress.port, dataDir);
  return { hub, port: hub.tcpAddress.port, dataDir };
}

/** 통신 리스너만 띄운 시험 서버(v3.0). invite()는 127.0.0.1:port를 가리키는 초대 코드를 만든다. */
export async function startConnServer(opts: { dataDir?: string; profile?: ProfileId; burn?: boolean; port?: number } = {}) {
  const dataDir = opts.dataDir ?? tempDir("conn-srv-");
  const store = new ConnectionStore({ dataDir });
  const profile = opts.profile ?? "tls13-chacha20";
  if (!store.serverConfig()) {
    store.setServerConfig({ enabled: true, port: 0, profile, spaceId: "space-test", spaceName: "시험공간", burnOnJoin: opts.burn ?? true, shared: [] });
  }
  const peers: ConnPeer[] = [];
  const handled: string[] = [];
  const listener = new ConnListener({
    store,
    onPeer: (p) => peers.push(p),
    onPeerGone: (p) => { const i = peers.indexOf(p); if (i >= 0) peers.splice(i, 1); },
    handle: (_p, req, reply) => { handled.push(req.op); reply({ ok: true, echo: req.op }); },
    log: () => {},
  });
  const port = await listener.listen(opts.port ?? 0, "127.0.0.1");
  const keys = store.identity();
  const invite = (label = "B", overrides: Partial<InvitePayload> = {}): string => {
    const token = newJoinToken();
    store.addInvite(token, label, Date.now() + 60_000);
    const cfg = store.serverConfig()!;
    return encodeInvite({
      v: 1, kind: "join", spaceId: cfg.spaceId, spaceName: cfg.spaceName, profile: cfg.profile,
      endpoint: { type: "direct", host: "127.0.0.1", port }, serverKey: keys.publicKeyB64, token,
      expiresAt: Date.now() + 60_000, hostUser: "에이", memberName: label, ...overrides,
    }, keys.privateKeyPem);
  };
  return { dataDir, store, listener, port, keys, invite, peers, handled };
}

/** 비어 있는 로컬 포트 하나(통신 서버 재시작 시험용 — 같은 포트로 다시 뜬다). */
export function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once("error", rej);
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
  });
}

/** 통신 Hub 두 개(v3.0): A = 통신 서버(공유 통신 서버 "팀작업"/채널 "main"), B = A에 참여한 Hub. 둘 다 127.0.0.1에서만 연다. */
export async function startHubPair(opts: { burn?: boolean } = {}) {
  const connPort = await freePort();
  const A = await startTestHub({ connBackoffMs: [50, 100] });
  const B = await startTestHub({ connBackoffMs: [50, 100] });
  const mA = A.hub.conn;
  const mB = B.hub.conn;
  mA.setUserName("에이");
  mB.setUserName("비");
  await mA.enableServer({ port: connPort, bindHost: "127.0.0.1", profile: "tls13-chacha20", spaceName: "팀", burnOnJoin: opts.burn ?? true });
  const serverId = mA.createCommsServer("팀작업");
  const channelId = mA.createCommsChannel(serverId, "main");
  mA.setShared([serverId]);
  const { code } = mA.createInvite("비", "127.0.0.1", 60_000); // B의 이름은 A가 정한다
  const j = await mB.join(code);
  if (!j.ok) throw new Error(`join 실패: ${j.code}`);
  const until = async (cond: () => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("조건 시간 초과");
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const remoteChannelId = `r:${j.spaceId}:${channelId}`;
  await until(() => mB.hasLiveConnection() && B.hub.hasChannelForTest(remoteChannelId));
  return { A, B, mA, mB, connPort, serverId, channelId, spaceId: j.spaceId, remoteChannelId, until };
}

/** 정상 사용자의 v3 핸드셰이크(hello → auth → Hub 증명 확인). */
export async function authenticate(req: (op: string, p?: object) => Promise<any>, dataDir: string): Promise<void> {
  const h = await req("hello");
  if (!h.ok) throw new Error(`hello 실패: ${h.error}`);
  const key = readClientKey(dataDir);
  const nonce = newNonce();
  const r = await req("auth", { nonce, proof: clientProof(key, h.nonce, nonce) });
  if (!r.ok) throw new Error(`auth 실패: ${r.error}`);
  if (!proofEquals(hubProof(key, h.nonce, nonce), r.proof)) throw new Error("Hub 증명 불일치");
}

export class TestClient {
  private sock: net.Socket;
  private dec = new FrameDecoder();
  private waiters = new Map<number, (r: Response) => void>();
  private id = 0;
  private readonly dataDir: string | undefined;
  constructor(port: number, dataDir?: string) {
    this.dataDir = dataDir ?? dataDirByPort.get(port);
    this.sock = net.connect(port, "127.0.0.1");
    this.sock.on("data", (d) => this.dec.push(d, (r: Response) => this.waiters.get(r.id)?.(r)));
    this.sock.on("error", () => { /* close 뒤따름 */ });
  }
  /** 연결만(인증 안 함) — 무인증 공격 재현용. */
  connected(): Promise<void> {
    return new Promise((res) => { if (this.sock.readyState === "open") res(); else this.sock.once("connect", () => res()); });
  }
  /** 연결 + 인증(기존 테스트의 ready()와 같은 자리에 쓴다). */
  async ready(): Promise<void> {
    await this.connected();
    if (!this.dataDir) throw new Error("TestClient: 이 포트의 dataDir를 모릅니다(registerTestHub 또는 생성자 인자).");
    await authenticate((op, p) => this.req(op, p), this.dataDir);
  }
  req(op: string, params: object = {}): Promise<Response> {
    const id = ++this.id;
    return new Promise((resolve) => { this.waiters.set(id, resolve); this.sock.write(encodeFrame({ op, id, ...params })); });
  }
  onClose(): Promise<void> { return new Promise((res) => this.sock.once("close", () => res())); }
  close(): void { this.sock.destroy(); }
}

export function httpGet(port: number, urlPath: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: urlPath, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = "";
      const done = () => resolve({ status: res.statusCode!, headers: res.headers, body });
      res.on("data", (d) => { body += d; if (urlPath === "/events") { res.destroy(); done(); } });
      res.on("end", done);
    });
    req.on("error", reject);
    req.end();
  });
}

/** 인증된 TCP로 티켓을 받아(#t=) /session으로 바꾼 세션 값을 돌려준다(데이터 요청에 ?s=로 붙인다). */
export async function openViewerSession(tcpPort: number): Promise<string> {
  const c = new TestClient(tcpPort); await c.ready();
  const t = await c.req("viewer_ticket");
  c.close();
  if (!t.ok) throw new Error(`viewer_ticket 실패: ${t.error}`);
  const url = new URL(t.url!);
  const ticket = url.hash.slice("#t=".length);
  const r = await httpGet(Number(url.port), `/session?t=${ticket}`);
  if (r.status !== 200) throw new Error(`세션 교환 실패: ${r.status}`);
  return JSON.parse(r.body).session as string;
}

/** 한글(완성형·자모·호환 자모) 포함 여부. 정규식 이스케이프 대신 코드포인트로 판정(도구 경유 입력에서 이스케이프가 원문자로 바뀐 사례가 있음). */
export function hasHangul(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3130 && c <= 0x318f)) return true;
  }
  return false;
}
