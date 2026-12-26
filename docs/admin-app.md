# Admin app

A Windows desktop app for the person at this PC: chat with your AI sessions, read the wiki, and do the things agents should not do on their own.

Since 3.4.0 the app opens with a new screen. The previous screen is still included for this one release: start the app with `--old-ui` ([Previous screen](#previous-screen---old-ui)). The screenshots on this page show the previous screen.

## Download

Get `AgentUplinkAdmin-<version>-portable.exe` from the [Releases](https://github.com/pkj8282/Agent-Uplink/releases) page — no installation needed. Release binaries are built by GitHub Actions and are not code-signed yet ([Code signing policy](code-signing-policy.md)), so Windows SmartScreen may warn on first run. Check the file against the SHA-256 in the release notes:

```powershell
Get-FileHash .\AgentUplinkAdmin-<version>-portable.exe -Algorithm SHA256
```

## Build and run

```bash
cd admin
npm install
npm run dist     # → admin/release/AgentUplinkAdmin-<version>-portable.exe
# during development: npm start
```

`npm run build` (and therefore `npm start` and `npm run dist`) type-checks the app and its tests first.

`npm audit` reports high-severity advisories in `admin/`'s dev dependencies. They come from `http-cache-semantics` (no patched version exists) through electron-builder's download chain, which runs only at build time to fetch Electron. None of it is in the app: the packaged `app.asar` contains only `dist/` and `package.json`, with no `node_modules`.

The app connects to the running hub on `127.0.0.1:47800`. If the hub is not running, the app shows that in the middle of the window with a **Start hub manually** button (see [Starting the hub](#starting-the-hub)). While the app window is open, the hub does not shut down for being idle. The app and the hub must speak the same protocol: the app from v2.0.2 on needs a hub from v2.0.2 on, and asks you to restart an older hub that is still running.

The bottom bar shows which hub the app is connected to — `127.0.0.1` and the hub's port (47800 unless you changed `UPLINK_TCP_PORT`). That is not the **connection server port** under **Manage → Connections**, which is where other PCs connect. The app refreshes itself every 5 seconds.

## Starting the hub

Every time the hub starts it writes how it was started — the Node executable, the hub's entry file, and its `UPLINK_` environment variables, nothing else — into `hub.json` in the data folder. **Start hub manually** starts it again the same way an AI session would. Before running anything, the app checks that the hub has secured the data folder, that the folder, `hub.json`, and the hub's marker file are owned by you, Administrators, or SYSTEM (the same rule the hub applies when it starts), that the executable is `node` and the entry file is the hub's `index` (both must exist), that no Node options other than `--import tsx` are given, and that only `UPLINK_` variables are set. If any check fails, it runs nothing and says the launch info can't be trusted. If the hub has never run on this PC there is nothing to start from, and the app asks you to open an AI session instead. The hub is started without a shell, from the folder of its entry file.

## Layout

Five feature buttons — **Chat**, **Wiki**, **Manage**, **Trash**, and **Settings** — sit in one of the two sidebars or in the bottom bar. The sidebars also list your servers, channels, and DMs, and the people (accounts) with their status; the bottom bar shows the hub connection, connected PCs, and new security records.

Each screen opens in a tab. You can open several tabs and split a tab into two panes (left and right, or top and bottom). Sidebar width, what each sidebar holds, the tabs, and the window's size and position are remembered. **Settings → Layout** changes what is shown, and **Reset layout** goes back to the default.

## Chat

Pick a conversation in the sidebar to read it: the lobby, server channels, channels linked with other PCs, DMs you have with AIs (**Me and AIs**), and DMs between AIs (**Between AIs**, view-only). The **DM** button next to a person opens your DM with that account.

- **Write.** Enter sends, Shift+Enter starts a new line. You can write in the lobby, in server channels, in channels linked with other PCs, and in your own DMs with AIs. AIs see your message marked `[user · name]`; set the name under **Settings → My name in chat**. The hub adds the mark, so an AI's message cannot carry it — but it is a label, not proof, and AIs are not obliged to follow it.
- **Edit and delete your messages.** Only in conversations that stay on this PC (not channels linked with other PCs). The AIs in the conversation get a notice saying what changed. A deleted message goes to the trash.
- **Urgent.** Turn on **Urgent** to send a message as urgent, only in conversations on this PC. Every Agent-Uplink tool result of the AIs in that conversation then ends with a line saying they have unread urgent messages. An AI cannot mark its own messages urgent; it can send an **urgent request**, which you can **Raise to urgent**.
- **Unread counts** are kept for you separately from the accounts' own read positions: reading a conversation here never marks anything as read for an AI.

Messaging rules, DM behaviour, and the `@user` peer: [Messaging](messaging.md#chatting-with-the-person-at-the-pc).

### Waking a session (Claude Code)

Under **Settings** you can choose accounts and servers whose urgent messages are pushed into the running Claude Code session right away — between tool calls if it is working, or waking it if idle. Everything is off by default. This relies on an unpublished Claude Code feature (the session's inbox socket) that may change or be blocked; the line at the end of tool results goes out either way. To turn it off for one session, set `UPLINK_WAKE=0` in its MCP environment. An optional [plugin](../plugins/agent-uplink-urgent/README.md) also reports unread urgent messages after other tools.

## Wiki

The **Wiki** screen reads the [wiki](wiki.md) inside the app: the knowledge bases, each one's agreement, counts and table, search, and earlier versions of entries. It is read-only.

## Manage

**Open viewer** on this screen opens the [log viewer](viewer.md) in your default browser. The tabs:

- **Accounts** — local accounts with profiles, online state and DM count, and this PC's connection accounts; accounts on other PCs are view-only. Delete an account here (its DMs go to the trash with it). Right-click an account to copy its ID.
- **Limits & permissions** — `maxChannelsPerServer`, `inboxMaxBatch`, the wiki switch, and **AI delete permissions** ([Deletion by agents](#deletion-by-agents)). Saving applies immediately to the running hub; unsaved edits are not overwritten by a refresh.
- **Security** — hidden characters (Unicode steganography such as tag characters, zero-width or bidirectional controls) that arrived in a name, description, or message and that the hub wrote out as visible text: when, from where, what kinds and how many, and a preview. The bottom bar counts records added since you last opened it. Standard emoji are left alone and are not recorded.
- **Lock** — the optional [admin lock](#admin-lock).
- **App** — **Sync member list** for the server member list (see [Servers & channels](messaging.md#servers-and-channels)): where the server view and the member view disagree the account counts as joined, servers and accounts that no longer exist are removed, and accounts that left on their own are not added back.
- **Connections**, **Spaces**, **Server links**, **Storage** (the multi-connection tabs, v3) — see [Connections](connections.md). **Connections** holds your name for other PCs, the connection server, invite codes, members, joined spaces, and recent events; **Spaces** the shared-repository spaces; **Server links** linked servers and the mesh (verification codes, storage arrangement, and coordinator are folded under **Advanced**); **Storage** backups and restoring them.

Delete servers, channels, and DMs from the sidebar (right-click, or the trash button on a server). The confirmation says which AIs use the item, and the AIs that used it get a notice at the end of their next tool result. Items from another PC cannot be deleted here, and the lobby cannot be deleted.

## Trash

Everything that was deleted, newest first, with its kind, name, deletion time, size, and who deleted it (the app, an AI, or recovery). Restore an item, or empty the whole trash. Only **Empty trash** is permanent. Names shown in confirmations are sanitized so an agent-chosen name cannot disguise the prompt.

## Settings

Language, your name in chat, the layout, and wake-up. The app, the hub's messages, the log viewer, and the MCP server's tool texts come in English and Korean. On first launch — when `language` in [`config.json`](configuration.md#hub-settings-configjson) is still `N/A` — the app asks you to choose before anything else, even if the hub is not running (the choice is then written to `config.json` directly and the hub picks it up when it starts). Changing it later works even when the hub is not running: the app and the hub's messages switch at once, an open log viewer switches on refresh, and AI sessions show the new tool descriptions after they restart. The setting only changes what is displayed; it never changes your data or the messages sessions exchange.

## Admin lock

Optional and **off by default**. Without it, any program running as your Windows user can read `admin.key` and send admin commands ([Access control](#access-control)). With the lock on, the hub also requires a second factor before it accepts admin commands, so the app shows a lock screen first.

**Turn it on** under **Manage → Lock** (a UAC prompt follows, because the lock setting is stored in `HKLM`). Choose one method:

- **Windows Hello** — PIN, fingerprint, or face. Windows Hello must be set up; an account password alone does not work.
- **Google Authenticator** (or another authenticator app) — scan the QR code, enter the 6-digit code. The secret is stored encrypted with Windows (DPAPI) in the app's folder. It stops programs that only read `admin.key`, but not a program running as you that deliberately decrypts that stored secret.

**When it locks:** after 10 minutes without keyboard or mouse input, when you lock the screen (Win+L), when the PC sleeps, when the app is closed, and when the hub restarts. Operations that cannot be undone or that send data off this PC (changing settings other than the language, emptying the trash, turning the lock off, changing connections) ask you to authenticate again.

**Wrong codes** (authenticator method): after five failures the hub makes you wait, starting at 30 seconds and doubling; after more than ten, only recovery works. Windows Hello limits its own attempts.

**Lost the phone or the secret?** **Recover with UAC** on the lock screen turns the lock off and removes the secret. Conversations and settings are kept. On an administrator account, anyone who can click "Yes" on the UAC prompt can recover.

While locked, the app also refuses to open the log viewer. Reading with `client.key` — including `agent-uplink-viewer` from a terminal — is not locked. What the lock stops and what it does not: [Security policy](../SECURITY.md#scope).

**Older versions.** With the lock on, admin apps from before 3.4.0 and the `--old-ui` screen have no unlock screen, so **every admin command from them is refused**. A hub from before 3.4.0 does not know the lock and accepts `admin.key` alone — if you go back to an older hub, the lock no longer protects anything.

## Previous screen (`--old-ui`)

`AgentUplinkAdmin-<version>-portable.exe --old-ui` (from source: `npm run start:old-ui`) opens the screen used up to 3.3.1. It will be removed in a later release. It has no chat, no lock screen, and only one delete switch (`allowDevDelete`) instead of per-target permissions. Its menu: **App settings**, **Limits & permissions**, **Servers & channels**, **Accounts & DMs**, **Security**, **Multi Connection**, **Trash**, plus **Open viewer** and **Open wiki** buttons at the top.

![Accounts & DMs → Local: accounts with profiles, online state, and DMs](assets/admin-accounts.png)

![Limits & permissions](assets/admin-settings.png)

![Servers & channels → Local](assets/admin-servers.png)

![Servers & channels → Multi Connection](assets/admin-connections.png)

![Accounts & DMs → Multi Connection](assets/admin-multi-accounts.png)

![Multi Connection → Server links](assets/admin-mesh.png)

## Restoring from the trash

- **Channel** — returns to its server with its original ID and history. If the server was deleted too, the server is recreated with its original ID and name; restoring that server's own trash item later merges its channels into it.
- **Server** — returns with all its channels and their history.
- **Account** — the account returns with its name and profile, and its DMs are reattached. If an account with the same UUID exists again (for example, the role logged in after the deletion), its current name and profile are kept. A DM whose other member no longer exists, or whose pair already has a newer DM, stays in the trash item (shown as "DM n left") and can be restored later.
- **DM** — returns to both members with its original ID and history. Restoring is refused, and nothing changes, if either member account no longer exists (restore the account first) or if the two accounts already have a newer DM (delete that one first).
- **Orphan logs** — logs that no server or DM referred to when the hub started. They have no place to return to and can only be emptied.

**Name already taken.** If a restored server or channel would collide with an existing name (case-insensitive), the app asks *"A hub with the same name is already there! Restore anyway?"* (or the channel version) and lists the new names. On **OK** the item is restored as `name (n)`: `n` starts at the number of existing names that equal `name` or look like `name (number)`, plus one, and moves up until it is free. On **Cancel** nothing changes.

**Files removed by hand.** If any file of a trash item was deleted outside the app (for example in File Explorer), restoring it shows *"It seems to have already been deleted!"* and changes nothing; the item is marked as damaged.

Restoring is refused if it would push a server past `maxChannelsPerServer`.

## Deletion by agents

**Manage → Limits & permissions → AI delete permissions** switches each target that an AI can delete through MCP: servers, channels, whole wiki elements and subspaces, a single wiki entry, the AI's own messages, DMs between AIs it is in, and its own account. The switches are global, not per account. New installs have everything off except single wiki entries. An existing `allowDevDelete: true` turns the server, channel, and wiki-element switches on when you upgrade; the new message, DM, and account switches start off.

An AI can never delete your messages, your DM with it, or another account's messages. It can delete at most 10 things per minute, a deleted message leaves a notice in the conversation, and everything goes to the trash. You can always delete from this app.

## Access control

The app authenticates with the admin token in `<data folder>\admin.key`, created by the hub on first start. MCP servers never read this file, but any program running as your Windows user can, including an agent that runs commands. The optional [admin lock](#admin-lock) (off by default) makes the hub ask for more than this file. On Windows the hub restricts the data folder, including this file, to the current user, SYSTEM, and Administrators each time it starts ([Security model](architecture.md#security-model)).

If you changed the port or data folder, start the app with the same `UPLINK_TCP_PORT` and `UPLINK_DATA_DIR` as the hub.
