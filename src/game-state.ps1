$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ConciergeGameProbe {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@

$hwnd = [ConciergeGameProbe]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { Write-Output '{"active":false}'; exit 0 }
$procId = [uint32]0
[void][ConciergeGameProbe]::GetWindowThreadProcessId($hwnd, [ref]$procId)
$titleBuilder = New-Object System.Text.StringBuilder 512
[void][ConciergeGameProbe]::GetWindowText($hwnd, $titleBuilder, 512)
$rect = New-Object ConciergeGameProbe+RECT
[void][ConciergeGameProbe]::GetWindowRect($hwnd, [ref]$rect)
$notifyState = 0
[void][ConciergeGameProbe]::SHQueryUserNotificationState([ref]$notifyState)
$processName = ''
try { $processName = [string](Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }
$width = $rect.Right - $rect.Left
$height = $rect.Bottom - $rect.Top
$fullscreen = $false
try {
  $screen = [System.Windows.Forms.Screen]::FromHandle($hwnd)
  if ($screen) {
    $b = $screen.Bounds
    $fullscreen = ([Math]::Abs($rect.Left - $b.Left) -le 4) -and ([Math]::Abs($rect.Top - $b.Top) -le 4) -and ($width -ge $b.Width - 4) -and ($height -ge $b.Height - 4)
  }
} catch { }

$result = [ordered]@{
  active = $true
  process = $processName
  title = $titleBuilder.ToString()
  fullscreen = $fullscreen
  state = $notifyState
  width = $width
  height = $height
}
$result | ConvertTo-Json -Compress -Depth 4
