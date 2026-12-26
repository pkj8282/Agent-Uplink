// 잠금 상태를 HKLM에 쓰는 일(켜기·바꾸기·끄기·복구)과 UAC 설정 읽기.
// 쓰기는 UAC로 상승한 PowerShell만 한다. 스크립트 파일을 만들지 않고 -EncodedCommand로 넘기며 .NET 호출만 쓴다
// (사용자가 고칠 수 있는 파일·모듈을 관리자 권한으로 실행하지 않는다). 시스템 설정은 읽기만 한다.
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const sys32 = () => path.join(process.env.SystemRoot ?? "C:/Windows", "System32");
const powershell = () => path.join(sys32(), "WindowsPowerShell", "v1.0", "powershell.exe");

export type LockAction = { kind: "set"; method: "hello" } | { kind: "set"; method: "otp"; secretHash: string } | { kind: "clear" };

/**
 * 상승한 PowerShell에서 돌 스크립트. 종료 코드: 0 성공, 3 관리자 아님, 4 실패.
 * 하위 키를 먼저 만들고 권한은 그다음에 건다(상위 키를 먼저 좁히면 만들지 못할 수 있다).
 * events 키: 사용자는 읽기와 하위 키 만들기만, 만든 키는 읽기만(OWNER RIGHTS로 소유자 권한도 막는다) → 실패 기록을 지우지 못한다.
 */
export function elevatedScript(sid: string, action: LockAction): string {
  if (!/^S-1-[0-9-]{1,180}$/.test(sid)) throw new Error("sid");
  if (action.kind === "set" && action.method === "otp" && !/^[0-9a-f]{64}$/.test(action.secretHash)) throw new Error("hash");
  if (action.kind === "set" && action.method !== "otp" && action.method !== "hello") throw new Error("method");
  const set = action.kind !== "set" ? "" : `
  $allow = [System.Security.AccessControl.AccessControlType]::Allow
  $full = [System.Security.AccessControl.RegistryRights]::FullControl
  $read = [System.Security.AccessControl.RegistryRights]::ReadKey
  $make = $read -bor [System.Security.AccessControl.RegistryRights]::CreateSubKey
  $ci = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit
  $here = [System.Security.AccessControl.InheritanceFlags]::None
  $all = [System.Security.AccessControl.PropagationFlags]::None
  $below = [System.Security.AccessControl.PropagationFlags]::InheritOnly
  function New-Sid($s) { [System.Security.Principal.SecurityIdentifier]::new($s) }
  function New-Rule($who, $rights, $inherit, $prop) { [System.Security.AccessControl.RegistryAccessRule]::new((New-Sid $who), $rights, $inherit, $prop, $allow) }
  function New-Acl2 { $a = [System.Security.AccessControl.RegistrySecurity]::new(); $a.SetAccessRuleProtection($true, $false)
    $a.AddAccessRule((New-Rule 'S-1-5-32-544' $full $ci $all)); $a.AddAccessRule((New-Rule 'S-1-5-18' $full $ci $all)); $a }
  $key = $base.CreateSubKey($path)
  $key.SetValue('method', '${action.method}')${action.method === "otp" ? `\n  $key.SetValue('secretHash', '${action.secretHash}')` : ""}
  $events = $key.CreateSubKey('events')
  $acl = New-Acl2
  $acl.AddAccessRule((New-Rule 'S-1-5-32-545' $read $here $all))
  $acl.AddAccessRule((New-Rule '${sid}' $make $here $all))
  $acl.AddAccessRule((New-Rule '${sid}' $read $ci $below))
  $acl.AddAccessRule((New-Rule 'S-1-3-4' $read $ci $below))
  $events.SetAccessControl($acl)
  $events.Close()
  $acl = New-Acl2
  $acl.AddAccessRule((New-Rule 'S-1-5-32-545' $read $ci $all))
  $key.SetAccessControl($acl)
  $key.Close()`;
  return `$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\Modules"
try {
  $who = [System.Security.Principal.WindowsPrincipal]::new([System.Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $who.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 3 }
  $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
  $path = 'SOFTWARE\\AgentUplink\\Lock\\${sid}'
  $base.DeleteSubKeyTree($path, $false)${set}
  exit 0
} catch { exit 4 }
`;
}

export type ElevateResult = "ok" | "canceled" | "failed";
const encode = (s: string) => Buffer.from(s, "utf16le").toString("base64");

/** UAC 창을 띄워 script를 관리자 권한으로 실행한다. "아니요"를 누르면 canceled. */
export async function runElevated(script: string): Promise<ElevateResult> {
  const outer = `$ErrorActionPreference = 'Stop'
try {
  $p = Start-Process -FilePath '${powershell().replace(/'/g, "''")}' -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand','${encode(script)}') -Verb RunAs -WindowStyle Hidden -Wait -PassThru
  exit $p.ExitCode
} catch { exit 1223 }`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== "psmodulepath"));
  try {
    await run(powershell(), ["-NoProfile", "-NonInteractive", "-EncodedCommand", encode(outer)], { windowsHide: true, timeout: 300_000, env });
    return "ok";
  } catch (e) {
    return (e as { code?: unknown }).code === 1223 ? "canceled" : "failed";
  }
}

export async function currentSid(): Promise<string> {
  const { stdout } = await run(path.join(sys32(), "whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", timeout: 10000, windowsHide: true });
  const sid = stdout.match(/"(S-1-[0-9-]+)"/)?.[1];
  if (!sid) throw new Error("no user SID");
  return sid;
}

/** UAC·자동 로그인 상태. 값을 읽지 못한 항목은 경고하지 않는다. */
export interface UacPolicy {
  uacOff: boolean;
  noPrompt: boolean;
  noSecureDesktop: boolean;
  autoLogon: boolean;
}

const POLICY_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System";
const WINLOGON_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon";

export function parseUacPolicy(policy: string, winlogon: string): UacPolicy {
  const dword = (name: string): number | null => {
    const m = policy.match(new RegExp(`^\\s+${name}\\s+REG_DWORD\\s+0x([0-9a-f]+)`, "im"));
    return m ? parseInt(m[1], 16) : null;
  };
  return {
    uacOff: dword("EnableLUA") === 0,
    noPrompt: dword("ConsentPromptBehaviorAdmin") === 0,
    noSecureDesktop: dword("PromptOnSecureDesktop") === 0,
    autoLogon: /^\s+AutoAdminLogon\s+REG_SZ\s+1\s*$/im.test(winlogon),
  };
}

export async function readUacPolicy(): Promise<UacPolicy> {
  const query = async (key: string) => {
    try {
      return (await run(path.join(sys32(), "reg.exe"), ["query", key, "/reg:64"], { encoding: "utf8", timeout: 10000, windowsHide: true, maxBuffer: 1024 * 1024 })).stdout;
    } catch {
      return "";
    }
  };
  if (process.platform !== "win32") return parseUacPolicy("", "");
  return parseUacPolicy(await query(POLICY_KEY), await query(WINLOGON_KEY));
}
