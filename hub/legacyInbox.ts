// 3.1.2 이하의 받은편지함(<dataDir>/notifications/<계정>.jsonl — 글 전체의 사본)을 읽은 위치로 바꿀 때만 쓴다(v3.2).
import fs from "node:fs";
import path from "node:path";
import { renameWithRetry } from "./fsutil.js";
import { isSafeAccountId } from "./ids.js";

export const LEGACY_DIR = "notifications";
/** 옮긴 뒤의 보관 이름. 자동으로 지우지 않는다 — 사용자가 확인하고 지운다. */
export const LEGACY_DONE_DIR = "notifications-before-3.2";

/**
 * 채널마다 가장 오래된 안 읽은 글의 시각(커서 뒤 + 전달 안 됨, 격리 포함).
 * 파일이 없으면 빈 결과, 있는데 읽지 못하면 던진다(안 읽은 글이 없다고 착각하지 않게).
 */
export function legacyUnread(dataDir: string, uuid: string, cursor: number): Map<string, number> {
  const out = new Map<string, number>();
  if (!isSafeAccountId(uuid)) return out;
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dataDir, LEGACY_DIR, `${uuid}.jsonl`), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return out;
    throw e;
  }
  for (const line of raw.split("\n")) {
    if (!line) continue;
    let it: { seq?: unknown; ts?: unknown; channelId?: unknown; delivered?: unknown } | null;
    try { it = JSON.parse(line); } catch { continue; }
    if (!it || typeof it.seq !== "number" || it.seq <= cursor || it.delivered === true) continue;
    if (typeof it.channelId !== "string" || typeof it.ts !== "number" || !(it.ts >= 0)) continue;
    const ts = Math.floor(it.ts);
    if (ts < (out.get(it.channelId) ?? Infinity)) out.set(it.channelId, ts);
  }
  return out;
}

/** 다 옮긴 뒤 폴더 이름을 바꾼다. 빈 폴더(옛 버전은 켜지기만 해도 만든다)는 보관하지 않고 없앤다. */
export function retireLegacy(dataDir: string): void {
  const src = path.join(dataDir, LEGACY_DIR);
  if (!fs.existsSync(src)) return;
  if (fs.readdirSync(src).length === 0) {
    fs.rmdirSync(src);
    return;
  }
  let dest = path.join(dataDir, LEGACY_DONE_DIR);
  for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dataDir, `${LEGACY_DONE_DIR}-${n}`);
  renameWithRetry(src, dest);
}
