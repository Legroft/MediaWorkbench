import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RequestError } from "./workspaces";

const execute = promisify(execFile);
const source = fileURLToPath(new URL("./windows-folder-picker.cs", import.meta.url));
const projectsDirectory = fileURLToPath(new URL("../../projects/", import.meta.url));
const powerShellCommand = `
  $ErrorActionPreference = 'Stop'
  if (-not [Environment]::UserInteractive) { throw 'No interactive Windows desktop' }
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
  Add-Type -Path $env:WORKBENCH_FOLDER_SOURCE
  $path = [MediaWorkbenchFolderPicker]::Show(
    $env:WORKBENCH_FOLDER_TITLE, $env:WORKBENCH_FOLDER_CONFIRM, $env:WORKBENCH_FOLDER_ROOT)
  ConvertTo-Json -Compress -InputObject @{path = $path}
`;
let picking = false;

/** 唤起本机系统目录对话框，取消时返回 null，网页断开时关闭对话框。 */
export async function pickProjectFolder(create: boolean, signal: AbortSignal): Promise<string | null> {
  if (process.platform !== "win32") throw new RequestError("请在 Windows 桌面上运行本机服务以使用目录选择器", 501);
  if (picking) throw new RequestError("请先关闭已打开的目录选择器", 409);
  picking = true;
  const confirm = create ? "新建工程" : "打开工程";
  const executable = process.env.SystemRoot
    ? join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "powershell.exe";
  try {
    // 本机工程目录不进入版本管理，首次打开选择器时创建。
    await mkdir(projectsDirectory, { recursive: true });
    const { stdout } = await execute(executable, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", powerShellCommand,
    ], {
      windowsHide: true,
      encoding: "utf8",
      signal,
      env: {
        ...process.env,
        WORKBENCH_FOLDER_SOURCE: source,
        WORKBENCH_FOLDER_TITLE: `${confirm} · 选择工程目录`,
        WORKBENCH_FOLDER_CONFIRM: confirm,
        WORKBENCH_FOLDER_ROOT: projectsDirectory,
      },
    });
    return (JSON.parse(stdout) as { path: string | null }).path;
  } catch (error) {
    if (signal.aborted) return null;
    console.error("Windows 目录选择器运行失败", (error as { stderr?: string }).stderr?.trim() || error);
    throw new RequestError("无法打开 Windows 目录选择器，请确认本机服务在当前桌面会话中运行", 500);
  } finally {
    picking = false;
  }
}
