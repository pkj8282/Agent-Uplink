// Windows 인증(PIN·지문·얼굴). Hub가 직접 Windows 확인 창을 띄운다 — 앱이 "됐다"고 말하는 것은 믿지 않는다.
// PowerShell 5.1 + UserConsentVerifier interop. 문구·창 핸들은 env로 넘긴다(명령줄 인젝션 방지).
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { withoutPsModulePath } from "./secure.js";

export type HelloResult = "verified" | "canceled" | "unavailable" | "failed";
export type HelloVerifier = (hwnd: string, message: string) => Promise<HelloResult>;

const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Uc {
  [ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
  public interface IInterop { IntPtr RequestVerificationForWindowAsync(IntPtr hwnd, IntPtr message, ref Guid riid); }
  [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr cls, ref Guid iid, out IntPtr f);
  [DllImport("combase.dll", CharSet=CharSet.Unicode)] static extern int WindowsCreateString(string s, int len, out IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static object Request(IntPtr hwnd, string message, Guid asyncIid) {
    IntPtr cls, msg, f;
    string name = "Windows.Security.Credentials.UI.UserConsentVerifier";
    WindowsCreateString(name, name.Length, out cls);
    WindowsCreateString(message, message.Length, out msg);
    Guid iid = typeof(IInterop).GUID;
    Marshal.ThrowExceptionForHR(RoGetActivationFactory(cls, ref iid, out f));
    var it = (IInterop)Marshal.GetObjectForIUnknown(f);
    return Marshal.GetObjectForIUnknown(it.RequestVerificationForWindowAsync(hwnd, msg, ref asyncIid));
  }
}
'@
$hwnd = [IntPtr][long]$env:UPLINK_HELLO_HWND
if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [Uc]::GetForegroundWindow() }
$opType = [Windows.Security.Credentials.UI.UserConsentVerifier].GetMethod('RequestVerificationAsync').ReturnType
$op = [Uc]::Request($hwnd, $env:UPLINK_HELLO_MESSAGE, $opType.GUID)
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$t = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerificationResult]).Invoke($null, @($op))
if ($t.Wait(110000)) { "$($t.Result)" } else { try { $op.Cancel() } catch {}; 'Canceled' }
`;

/** UserConsentVerificationResult 글자 → 판정. Verified만 통과. */
export function helloResultOf(out: string): HelloResult {
  const r = out.trim().split(/\r?\n/).pop() ?? "";
  if (r === "Verified") return "verified";
  if (r === "Canceled") return "canceled";
  if (r === "DeviceNotPresent" || r === "NotConfiguredForUser" || r === "DisabledByPolicy") return "unavailable";
  return "failed";
}

const POWERSHELL = path.join(process.env.SystemRoot ?? "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

export const windowsHello: HelloVerifier = async (hwnd, message) => {
  if (process.platform !== "win32") return "unavailable";
  try {
    const { stdout } = await promisify(execFile)(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(SCRIPT, "utf16le").toString("base64")], {
      encoding: "utf8",
      timeout: 130000,
      windowsHide: true,
      env: { ...withoutPsModulePath(process.env), UPLINK_HELLO_HWND: hwnd, UPLINK_HELLO_MESSAGE: message },
    });
    return helloResultOf(stdout);
  } catch {
    return "failed";
  }
};
