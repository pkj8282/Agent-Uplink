#!/usr/bin/env node
// Agent Uplink v2 — 계정/채널 기반 세션 간 통신 MCP 서버(stdio).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { HubClient } from "./hubClient.js";
import { RoleStore, resolveRoleCwd } from "./roles.js";
import { AccountSession } from "./session.js";
import { oneLine } from "./text.js";
import { fmtItems, fmtMessages, fmtServer } from "./format.js";
import { resolveDataDir } from "../shared/clientKey.js";
import { currentLang, readWiki } from "../shared/langConfig.js";
import { MAX_TEXT_LENGTH } from "../shared/protocol.js";
import { nameSchema } from "./schemas.js";
import { toolTexts } from "./tools.js";
import { mcpMsg, type McpKey } from "./messages.js";
import { registerWiki, wikiInstructions } from "./wiki.js";
import { withUrgent } from "./urgent.js";
import { WakeLoop, injectViaSocket, socketTarget } from "./wake.js";
import { HookStateWriter, hookStateFile } from "./hookState.js";

// --- 계정 부트스트랩 ---
// UPLINK_ACCOUNT가 있으면 그 계정으로 고정(기존 동작). 없으면 use_account로 역할을 고를 때까지 로그인하지 않는다.
const pinnedUuid = process.env.UPLINK_ACCOUNT || undefined;
const dataDir = resolveDataDir(process.env);
const roles = pinnedUuid ? null : new RoleStore({ dataDir, cwd: resolveRoleCwd(process.env, process.cwd()), env: process.env.UPLINK_ACCOUNTS });
const client = new HubClient({
  port: Number(process.env.UPLINK_TCP_PORT ?? 47800),
  accountUuid: pinnedUuid,
  accountName: process.env.UPLINK_ACCOUNT_NAME,
  dataDir,
});
const session = new AccountSession(client, roles, pinnedUuid);

// 안내문·도구 설명은 시작 때의 언어로 한 번 등록한다(호스트가 시작 때 받아 둔다 — 언어 변경은 세션 재시작 후 반영).
// 응답 문구는 호출마다 현재 언어(m)로 만든다.
const REG_LANG = currentLang(dataDir);
const T = toolTexts(REG_LANG);
const WIKI_ON = readWiki(dataDir);
const m = (key: McpKey, params?: object) => mcpMsg(client.lang(), key, params);

const server = new McpServer({ name: "agent-uplink", version: "3.4.0" }, { instructions: T.instructions + (WIKI_ON ? wikiInstructions(REG_LANG) : "") });

// 채팅 5-1: 이 서버의 모든 도구 결과 끝에 안 읽은 긴급 글 알림을 붙인다(등록 전에 감싸 Wiki 도구까지 한 번에).
{
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as unknown as { registerTool: (...a: unknown[]) => unknown }).registerTool = (name: unknown, config: unknown, cb: unknown) =>
    register(name, config, withUrgent(cb as (a: unknown, x?: unknown) => Promise<ToolResultLike>, () => client.resultStatus(), () => client.lang()));
}
type ToolResultLike = { content: { type: "text"; text: string }[]; isError?: boolean };

// 채팅 5-2: 깨우기 — Claude Code가 이 프로세스에 자기 받은편지함 소켓을 줬을 때만. 켤지는 Hub 설정(계정·서버마다, 기본 꺼짐)이 정한다.
const wakeTarget = socketTarget(process.env);
if (wakeTarget) {
  new WakeLoop({ poll: () => client.urgentPending(), send: (t) => injectViaSocket(wakeTarget, t), lang: () => client.lang() })
    .start(Number(process.env.UPLINK_WAKE_INTERVAL_MS) > 0 ? Number(process.env.UPLINK_WAKE_INTERVAL_MS) : 3000);
}

// 채팅 5-3: 훅 플러그인(agent-uplink-urgent)이 읽을 세션 상태 파일 — Claude Code 세션 안에서 돌 때만. 수를 못 세면(계정 고르기 전·Hub 꺼짐) 파일을 지운다.
const hookFile = hookStateFile(process.env);
const hookState = hookFile ? new HookStateWriter({ file: hookFile, count: () => client.urgentCountOrThrow(), lang: () => client.lang() }) : null;
hookState?.start(Number(process.env.UPLINK_WAKE_INTERVAL_MS) > 0 ? Number(process.env.UPLINK_WAKE_INTERVAL_MS) : 3000);

// 도구 성격 표시(클라이언트가 삭제 전 확인을 띄우는 등에 쓴다). 관리 도구는 이 PC 안이라 openWorld false,
// 메시지 도구(send·read·check·wait)는 v3.0부터 다른 PC(통신 서버)의 채널에도 닿으므로 openWorld true.
const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const SET: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const MSG_READ: ToolAnnotations = { ...READ, openWorldHint: true };
const MSG_WRITE: ToolAnnotations = { ...WRITE, openWorldHint: true };
const DELETE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

type ToolResult = { content: { type: "text"; text: string }[]; isError: boolean };

function text(t: string, isError = false): ToolResult {
  return { content: [{ type: "text" as const, text: t }], isError };
}

/** 계정이 필요한 툴: 역할 선택 전이면 안내를 돌려주고, 아니면 실행한다. */
function gated<A>(fn: (args: A) => Promise<ToolResult>): (args: A) => Promise<ToolResult> {
  return async (args: A) => {
    try {
      const g = await session.guard();
      if (g) return text(g, true);
      return await fn(args);
    } catch (e) {
      return text((e as Error).message, true);
    }
  };
}

server.registerTool(
  "use_account",
  {
    description: T.tools.use_account.description,
    inputSchema: {
      role: z.string().max(200).optional().describe(T.tools.use_account.params.role),
      description: z.string().max(500).optional().describe(T.tools.use_account.params.description),
      area: z.enum(["local", "connection"]).optional().describe(T.tools.use_account.params.area),
    },
    annotations: SET,
  },
  async ({ role, description, area }) => {
    try {
      if (role === undefined) return text(await session.listText());
      const r = await session.use(role, description, area ?? "local");
      return text(r.text, !r.ok);
    } catch (e) { return text((e as Error).message, true); }
  },
);

server.registerTool(
  "whoami",
  {
    description: T.tools.whoami.description,
    inputSchema: {},
    annotations: READ,
  },
  async () => {
    try {
      const sel = session.selection;
      if (!sel) return text(`${m("not_selected_yet")}\n\n${await session.listText()}`);
      const r = await client.whoami();
      if (!r.ok) return text(session.explainError(r), true);
      const lines = [m("label_uuid", { uuid: r.uuid }), m("label_name", { name: r.name })];
      if (sel.role) lines.push(m("label_role", { role: sel.role }));
      else lines.push(m("pinned_label"));
      if (r.description) lines.push(m("label_description", { description: oneLine(r.description, 500) }));
      lines.push(m("default_channel"));
      return text(lines.join("\n"));
    } catch (e) { return text((e as Error).message, true); }
  },
);

server.registerTool(
  "set_profile",
  {
    description: T.tools.set_profile.description,
    inputSchema: { description: z.string().max(500).describe(T.tools.set_profile.params.description) },
    annotations: SET,
  },
  gated(async ({ description }: { description: string }) => {
    const r = await client.setProfile(description);
    return r.ok ? text(m("profile_changed", { description: r.description || m("none_value") })) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "set_name",
  {
    description: T.tools.set_name.description,
    inputSchema: { name: nameSchema(T.tools.set_name.params.name, REG_LANG) },
    annotations: SET,
  },
  gated(async ({ name }: { name: string }) => {
    const r = await client.setName(name);
    return r.ok ? text(m("name_changed", { name: r.name })) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "list_accounts",
  {
    description: T.tools.list_accounts.description,
    inputSchema: {},
    annotations: READ,
  },
  async () => {
    try {
      const r = await session.accountsText();
      return text(r.text, !r.ok);
    } catch (e) { return text((e as Error).message, true); }
  },
);

server.registerTool(
  "open_dm",
  {
    description: T.tools.open_dm.description,
    inputSchema: { peer: z.string().min(1).max(256).describe(T.tools.open_dm.params.peer) },
    annotations: SET,
  },
  gated(async ({ peer }: { peer: string }) => {
    const r = await client.openDm(peer);
    return r.ok ? text(m("dm_opened", { channelId: r.channelId })) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "list_dms",
  {
    description: T.tools.list_dms.description,
    inputSchema: {},
    annotations: READ,
  },
  gated(async () => {
    const r = await client.listDms();
    if (!r.ok) return text(session.explainError(r), true);
    const list = (r.dms ?? []).map(
      (d) => `${oneLine(d.peerName, 80)}${d.peerOnline ? m("online_suffix") : ""} (${d.peer}) → ${d.channelId}${d.peerDescription ? ` — ${oneLine(d.peerDescription, 120)}` : ""}`,
    );
    return text(list.length ? list.join("\n") : m("no_dms"));
  }),
);

server.registerTool(
  "create_server",
  {
    description: T.tools.create_server.description,
    inputSchema: { name: nameSchema(T.tools.create_server.params.name, REG_LANG) },
    annotations: WRITE,
  },
  gated(async ({ name }: { name: string }) => {
    const r = await client.createServer(name);
    return r.ok ? text(m("server_created", { serverId: r.serverId })) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "list_servers",
  {
    description: T.tools.list_servers.description,
    inputSchema: {},
    annotations: READ,
  },
  gated(async () => {
    const r = await client.listServers();
    if (!r.ok) return text(session.explainError(r), true);
    const list = (r.servers ?? []).map((s) => fmtServer(s, client.lang()));
    return text(list.length ? list.join("\n") : m("no_servers"));
  }),
);

for (const op of ["join_server", "leave_server"] as const) {
  server.registerTool(
    op,
    {
      description: T.tools[op].description,
      inputSchema: { serverId: z.string().min(1).max(256).describe(T.tools[op].params.serverId) },
      annotations: SET,
    },
    gated(async ({ serverId }: { serverId: string }) => {
      const r = op === "join_server" ? await client.joinServer(serverId) : await client.leaveServer(serverId);
      if (!r.ok) return text(session.explainError(r), true);
      const key = op === "join_server" ? (r.changed ? "server_joined" : "server_already_joined") : (r.changed ? "server_left" : "server_not_joined_yet");
      return text(m(key, { serverId }));
    }),
  );
}

server.registerTool(
  "create_channel",
  {
    description: T.tools.create_channel.description,
    inputSchema: {
      serverId: z.string().min(1).max(256).describe(T.tools.create_channel.params.serverId),
      name: nameSchema(T.tools.create_channel.params.name, REG_LANG),
    },
    annotations: WRITE,
  },
  gated(async ({ serverId, name }: { serverId: string; name: string }) => {
    const r = await client.createChannel(serverId, name);
    return r.ok ? text(m("channel_created", { channelId: r.channelId })) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "list_channels",
  {
    description: T.tools.list_channels.description,
    inputSchema: { serverId: z.string().min(1).max(256).describe(T.tools.list_channels.params.serverId) },
    annotations: READ,
  },
  gated(async ({ serverId }: { serverId: string }) => {
    const r = await client.listChannels(serverId);
    if (!r.ok) return text(session.explainError(r), true);
    const list = (r.channels ?? []).map((c) => `${c.name} → ${c.channelId}`);
    return text(list.length ? list.join("\n") : m("no_channels"));
  }),
);

server.registerTool(
  "delete_channel",
  {
    description: T.tools.delete_channel.description,
    inputSchema: { channelId: z.string().min(1).max(256).describe(T.tools.delete_channel.params.channelId) },
    annotations: DELETE,
  },
  gated(async ({ channelId }: { channelId: string }) => {
    const r = await client.deleteChannel(channelId);
    return r.ok ? text(m("channel_deleted")) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "delete_server",
  {
    description: T.tools.delete_server.description,
    inputSchema: { serverId: z.string().min(1).max(256).describe(T.tools.delete_server.params.serverId) },
    annotations: DELETE,
  },
  gated(async ({ serverId }: { serverId: string }) => {
    const r = await client.deleteServer(serverId);
    return r.ok ? text(m("server_deleted")) : text(session.explainError(r), true);
  }),
);

// item 12(주인 확정): AI 지우기는 도구 하나에 kind(message·dm·account). 늘 보이고, 대상별 스위치가 꺼져 있으면 Hub가 거절한다(F8).
server.registerTool(
  "delete",
  {
    description: T.tools.delete.description,
    inputSchema: {
      kind: z.enum(["message", "dm", "account"]).describe(T.tools.delete.params.kind),
      channelId: z.string().min(1).max(256).optional().describe(T.tools.delete.params.channelId),
      seq: z.number().int().positive().optional().describe(T.tools.delete.params.seq),
      confirm: z.string().min(1).max(256).optional().describe(T.tools.delete.params.confirm),
    },
    annotations: DELETE,
  },
  gated(async ({ kind, channelId, seq, confirm }: { kind: "message" | "dm" | "account"; channelId?: string; seq?: number; confirm?: string }) => {
    const r = await client.del(kind, { ...(channelId ? { channelId } : {}), ...(seq !== undefined ? { seq } : {}), ...(confirm ? { confirm } : {}) });
    return r.ok ? text(m(kind === "message" ? "message_deleted" : kind === "dm" ? "dm_deleted" : "account_deleted")) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "send",
  {
    description: T.tools.send.description,
    inputSchema: {
      channelId: z.string().min(1).max(256).describe(T.tools.send.params.channelId),
      text: z.string().min(1).max(MAX_TEXT_LENGTH).describe(T.tools.send.params.text),
      urgent_request: z.boolean().optional().describe(T.tools.send.params.urgent_request),
    },
    annotations: MSG_WRITE,
  },
  gated(async ({ channelId, text: body, urgent_request }: { channelId: string; text: string; urgent_request?: boolean }) => {
    const r = await client.send(channelId, body, urgent_request === true);
    return r.ok ? text(m("sent", { seq: r.seq })) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "read",
  {
    description: T.tools.read.description,
    inputSchema: {
      channelId: z.string().min(1).max(256).describe(T.tools.read.params.channelId),
      limit: z.number().int().positive().max(500).optional().describe(T.tools.read.params.limit),
    },
    annotations: MSG_READ,
  },
  gated(async ({ channelId, limit }: { channelId: string; limit?: number }) => {
    const r = await client.read(channelId, limit);
    return r.ok ? text(fmtMessages(r.messages, client.lang())) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "check",
  {
    description: T.tools.check.description,
    inputSchema: {},
    annotations: MSG_WRITE,
  },
  gated(async () => {
    const r = await client.check();
    return r.ok ? text(fmtItems(r.items, client.lang())) : text(session.explainError(r), true);
  }),
);

server.registerTool(
  "wait",
  {
    description: T.tools.wait.description,
    inputSchema: { timeoutMs: z.number().int().positive().max(120000).optional().describe(T.tools.wait.params.timeoutMs) },
    annotations: MSG_WRITE,
  },
  gated(async ({ timeoutMs }: { timeoutMs?: number }) => {
    const r = await client.wait(timeoutMs ?? 30000);
    return r.ok ? text(fmtItems(r.items, client.lang())) : text(session.explainError(r), true);
  }),
);

// Wiki(v3.3)는 켜져 있을 때만 — 안 쓰는 세션의 명령 목록이 길어지지 않게.
if (WIKI_ON) {
  registerWiki(server, {
    lang: REG_LANG, now: () => client.lang(), gated,
    request: (op, params) => client.wiki(op, params),
    explain: (r) => session.explainError(r),
  });
}

/**
 * 호스트가 입력(stdin)을 닫으면 끝낸다. Hub 연결이 이벤트 루프를 붙잡아 프로세스가 남으면 역할이 계속 "사용 중"이고
 * Hub도 유휴 종료하지 못한다(Windows에서 `cmd /c npx …`의 위 프로세스만 끝나는 경우 등).
 */
function exitWhenHostLeaves(): void {
  const leave = () => {
    hookState?.stop(); // 훅이 끝난 세션의 옛 수를 알리지 않게
    client.close();
    process.exit(0);
  };
  process.stdin.once("end", leave);
  process.stdin.once("close", leave);
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  exitWhenHostLeaves();
  process.stderr.write(`${pinnedUuid ? m("mcp_started_pinned", { account: pinnedUuid }) : m("mcp_started_unselected")}\n`);
}
main().catch((e) => { process.stderr.write(`${m("mcp_fatal", { detail: (e as Error).message })}\n`); process.exit(1); });
