import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./fsutil.js";
import { parseLanguage, type LangSetting } from "../shared/i18n.js";

export interface Config {
  maxChannelsPerServer: number;
  /** 옛 단일 스위치(관리 앱 옛 화면·옛 Hub와 호환). 늘 deletePerms의 server·channel·wikiItem이 모두 켜졌는지와 같게 맞춘다. */
  allowDevDelete: boolean;
  /** AI 삭제 권한 — 대상별로만(주인 결정 E7, 계정마다 따로 두지 않음). 지금 AI가 지울 수 있는 것만 스위치가 있다(지우기 2단계). */
  deletePerms: DeletePerms;
  inboxMaxBatch: number;
  /** Wiki(v3.3, 선택 기능) 켜짐. 꺼져 있으면 AI에게 명령이 보이지 않는다. */
  wiki: boolean;
  /** UI 언어(관리 앱이 첫 실행 때 정함). N/A = 아직 안 정함 → 영어. */
  language: LangSetting;
  /** 채팅에 보일 이 PC 사람의 이름(채팅 2단계). 빈 값 = 기본 이름. */
  humanName: string;
  /** 깨우기(채팅 5-2): Claude Code 소켓으로 긴급 글을 바로 알린다. allowed = 전체 스위치(끄면 아무도 안 깨움), 켜는 단위는 계정·서버(로비는 "lobby"). 기본 아무것도 안 켬. */
  wake: WakeConfig;
}

export interface DeletePerms {
  server: boolean;
  channel: boolean;
  /** Wiki 요소·아공간 통째로. */
  wikiItem: boolean;
  /** Wiki 글 하나(옛날부터 늘 허용 — 기본 켬). */
  wikiEntry: boolean;
  /** item 12(주인 확정 F1~F5): AI가 자기 글·자기가 낀 AI끼리 DM·자기 계정을 지우기. 새 능력이라 기본 꺼짐, 옛 allowDevDelete와 무관. */
  message: boolean;
  dm: boolean;
  account: boolean;
}

/** allowDevDelete가 덮는 대상(옛 체크박스 하나가 이 셋을 함께 켜고 끈다). */
export const LEGACY_DELETE_TARGETS = ["server", "channel", "wikiItem"] as const;

export function legacyAllow(p: DeletePerms): boolean {
  return LEGACY_DELETE_TARGETS.every((k) => p[k]);
}

export interface WakeConfig {
  allowed: boolean;
  accounts: string[];
  servers: string[];
}

const DEFAULTS: Config = { maxChannelsPerServer: 30, allowDevDelete: false, deletePerms: { server: false, channel: false, wikiItem: false, wikiEntry: true, message: false, dm: false, account: false }, inboxMaxBatch: 200, wiki: false, language: "N/A", humanName: "", wake: { allowed: true, accounts: [], servers: [] } };

export function loadConfig(dir: string): Config {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "config.json");
  let parsed: Partial<Config> = {};
  if (fs.existsSync(file)) {
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Config>;
    } catch {
      parsed = {};
    }
  }
  const cfg: Config = { ...DEFAULTS, ...parsed };
  cfg.language = parseLanguage(cfg.language);
  cfg.wiki = cfg.wiki === true;
  if (typeof cfg.humanName !== "string") cfg.humanName = "";
  const w = (parsed.wake ?? {}) as Partial<WakeConfig>;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 500) : []);
  cfg.wake = { allowed: w.allowed !== false, accounts: strs(w.accounts), servers: strs(w.servers) };
  // 대상별 삭제 권한(지우기 2단계). 없으면 지금 동작 그대로 옮긴다: 셋은 allowDevDelete 값, Wiki 글은 켬
  const old = cfg.allowDevDelete === true;
  const d = (parsed.deletePerms ?? {}) as Partial<DeletePerms>;
  const pick = (v: unknown, dflt: boolean) => (typeof v === "boolean" ? v : dflt);
  cfg.deletePerms = { server: pick(d.server, old), channel: pick(d.channel, old), wikiItem: pick(d.wikiItem, old), wikiEntry: pick(d.wikiEntry, true),
    message: pick(d.message, false), dm: pick(d.dm, false), account: pick(d.account, false) };
  // 둘이 어긋나면 더 엄한 쪽(보안 검토): 파일의 allowDevDelete가 false인데 세 대상이 모두 켜져 있으면 바깥에서 끈 것이다
  // (손으로 고친 config.json, 옛 Hub로 내려가 옛 체크박스를 끈 경우 — 옛 Hub는 deletePerms를 모르고 그대로 둔다). 섞인 값은 그대로 둔다.
  if (parsed.allowDevDelete === false && legacyAllow(cfg.deletePerms)) for (const k of LEGACY_DELETE_TARGETS) cfg.deletePerms[k] = false;
  cfg.allowDevDelete = legacyAllow(cfg.deletePerms);
  try {
    writeFileAtomic(file, JSON.stringify(cfg, null, 2));
  } catch {
    // 쓰기 실패해도 메모리 설정은 유효
  }
  return cfg;
}

export function saveConfig(dir: string, cfg: Config): void {
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, "config.json"), JSON.stringify(cfg, null, 2));
}
