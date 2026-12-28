$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
public static class ConciergeNative {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  public static uint IdleMilliseconds() {
    LASTINPUTINFO lii = new LASTINPUTINFO();
    lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
    if (!GetLastInputInfo(ref lii)) return 0;
    return unchecked((uint)Environment.TickCount - lii.dwTime);
  }
  /** 缩到 width×height 后取每格灰度（Rec.601）；用 LockBits 一次拷完像素，比 PowerShell 里逐像素 GetPixel 快得多。 */
  public static int[] SampleGray(Bitmap source, int width, int height) {
    int[] gray = new int[width * height];
    using (Bitmap small = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
      using (Graphics g = Graphics.FromImage(small)) {
        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
        g.DrawImage(source, 0, 0, width, height);
      }
      Rectangle rect = new Rectangle(0, 0, width, height);
      BitmapData data = small.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
      try {
        int stride = data.Stride;
        byte[] buffer = new byte[stride * height];
        Marshal.Copy(data.Scan0, buffer, 0, buffer.Length);
        int i = 0;
        for (int y = 0; y < height; y++) {
          int row = y * stride;
          for (int x = 0; x < width; x++) {
            int b = buffer[row + x * 3];
            int g2 = buffer[row + x * 3 + 1];
            int r = buffer[row + x * 3 + 2];
            gray[i++] = (int)Math.Round(0.299 * r + 0.587 * g2 + 0.114 * b);
          }
        }
      } finally {
        small.UnlockBits(data);
      }
    }
    return gray;
  }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  public static void TypeChar(char ch) {
    INPUT down = new INPUT();
    down.type = 1;
    down.U.ki.wScan = (ushort)ch;
    down.U.ki.dwFlags = 0x0004;
    INPUT up = down;
    up.U.ki.dwFlags = 0x0004 | 0x0002;
    SendInput(2, new INPUT[] { down, up }, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void Key(ushort vk, bool up) {
    INPUT input = new INPUT();
    input.type = 1;
    input.U.ki.wVk = vk;
    input.U.ki.dwFlags = up ? 0x0002u : 0u;
    SendInput(1, new INPUT[] { input }, Marshal.SizeOf(typeof(INPUT)));
  }
}
"@
[ConciergeNative]::SetProcessDPIAware() | Out-Null

function Write-Reply($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 6))
  [Console]::Out.Flush()
}

function Invoke-Click([int]$x, [int]$y, [string]$button) {
  [ConciergeNative]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 25
  if ($button -eq 'right') { $down = 0x0008; $up = 0x0010 }
  elseif ($button -eq 'middle') { $down = 0x0020; $up = 0x0040 }
  else { $down = 0x0002; $up = 0x0004 }
  [ConciergeNative]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 25
  [ConciergeNative]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
}

function Send-UnicodeText([string]$text) {
  $text = $text.Replace("`r`n", "`n").Replace("`r", "`n")
  foreach ($ch in $text.ToCharArray()) {
    if ($ch -eq "`n") {
      [ConciergeNative]::Key(0x0D, $false)
      Start-Sleep -Milliseconds 15
      [ConciergeNative]::Key(0x0D, $true)
    } elseif ($ch -eq "`t") {
      [ConciergeNative]::Key(0x09, $false)
      Start-Sleep -Milliseconds 15
      [ConciergeNative]::Key(0x09, $true)
    } else {
      [ConciergeNative]::TypeChar($ch)
    }
  }
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id = $null
  try {
    $req = $line | ConvertFrom-Json
    $id = $req.id
    switch ($req.action) {
      'capture' {
        $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
        $graphics = [System.Drawing.Graphics]::FromImage($bmp)
        $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
        $graphics.Dispose()
        $outBmp = $bmp
        $outW = $bounds.Width
        $outH = $bounds.Height
        $maxW = [int]$req.maxWidth
        if ($maxW -gt 0 -and $outW -gt $maxW) {
          $nextH = [int][Math]::Round($outH * ($maxW / $outW))
          $resized = New-Object System.Drawing.Bitmap $maxW, $nextH
          $g2 = [System.Drawing.Graphics]::FromImage($resized)
          $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $g2.DrawImage($bmp, 0, 0, $maxW, $nextH)
          $g2.Dispose()
          $bmp.Dispose()
          $outBmp = $resized
          $outW = $maxW
          $outH = $nextH
        }
        $outBmp.Save([string]$req.out, [System.Drawing.Imaging.ImageFormat]::Jpeg)
        $outBmp.Dispose()
        Write-Reply @{ id = $id; ok = $true; originX = $bounds.X; originY = $bounds.Y; screenWidth = $bounds.Width; screenHeight = $bounds.Height; width = $outW; height = $outH }
      }
      'sample' {
        $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
        $graphics = [System.Drawing.Graphics]::FromImage($bmp)
        $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
        $graphics.Dispose()
        $sw = [int]$req.sampleWidth
        if ($sw -le 0) { $sw = 32 }
        $sw = [Math]::Min($sw, [Math]::Max(1, $bounds.Width))
        $sh = [int][Math]::Max(1, [Math]::Round($bounds.Height * ($sw / [double]$bounds.Width)))
        $gray = [ConciergeNative]::SampleGray($bmp, $sw, $sh)
        $bmp.Dispose()
        # 直接拼 JSON，省掉 ConvertTo-Json 逐元素序列化几百个灰度的开销。
        [Console]::Out.WriteLine('{"id":' + $id + ',"ok":true,"width":' + $sw + ',"height":' + $sh + ',"gray":[' + ($gray -join ',') + ']}')
        [Console]::Out.Flush()
      }
      'gameState' {
        $hwnd = [ConciergeNative]::GetForegroundWindow()
        if ($hwnd -eq [IntPtr]::Zero) {
          Write-Reply @{ id = $id; ok = $true; active = $false }
        } else {
          $procId = [uint32]0
          [void][ConciergeNative]::GetWindowThreadProcessId($hwnd, [ref]$procId)
          $titleBuilder = New-Object System.Text.StringBuilder 512
          [void][ConciergeNative]::GetWindowText($hwnd, $titleBuilder, 512)
          $rect = New-Object ConciergeNative+RECT
          [void][ConciergeNative]::GetWindowRect($hwnd, [ref]$rect)
          $notifyState = 0
          [void][ConciergeNative]::SHQueryUserNotificationState([ref]$notifyState)
          $procName = ''
          try { $procName = [string](Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { }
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
          Write-Reply @{ id = $id; ok = $true; active = $true; process = $procName; title = $titleBuilder.ToString(); fullscreen = $fullscreen; state = $notifyState; width = $width; height = $height }
        }
      }
      'idle' {
        $ms = [ConciergeNative]::IdleMilliseconds()
        Write-Reply @{ id = $id; ok = $true; idleSeconds = ([double]$ms / 1000.0) }
      }
      'move' {
        $ok = [ConciergeNative]::SetCursorPos([int]$req.x, [int]$req.y)
        Write-Reply @{ id = $id; ok = [bool]$ok; error = $(if ($ok) { $null } else { 'SetCursorPos failed' }) }
      }
      'click' {
        $count = 1
        if ($null -ne $req.count) { $count = [Math]::Max(1, [Math]::Min(3, [int]$req.count)) }
        $button = 'left'
        if ($req.button) { $button = [string]$req.button }
        for ($i = 0; $i -lt $count; $i++) {
          Invoke-Click ([int]$req.x) ([int]$req.y) $button
          if ($i -lt $count - 1) { Start-Sleep -Milliseconds 80 }
        }
        Write-Reply @{ id = $id; ok = $true }
      }
      'drag' {
        $x = [int]$req.x
        $y = [int]$req.y
        $toX = [int]$req.toX
        $toY = [int]$req.toY
        [ConciergeNative]::SetCursorPos($x, $y) | Out-Null
        Start-Sleep -Milliseconds 30
        [ConciergeNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 50
        for ($i = 1; $i -le 12; $i++) {
          $nx = [int]($x + (($toX - $x) * $i / 12))
          $ny = [int]($y + (($toY - $y) * $i / 12))
          [ConciergeNative]::SetCursorPos($nx, $ny) | Out-Null
          Start-Sleep -Milliseconds 18
        }
        [ConciergeNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        Write-Reply @{ id = $id; ok = $true }
      }
      'scroll' {
        if ($null -ne $req.x -and $null -ne $req.y) {
          [ConciergeNative]::SetCursorPos([int]$req.x, [int]$req.y) | Out-Null
          Start-Sleep -Milliseconds 25
        }
        $amount = [int]$req.amount
        if ($amount -gt 0) {
          for ($i = 0; $i -lt $amount; $i++) {
            [ConciergeNative]::mouse_event(0x0800, 0, 0, -120, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 25
          }
        } elseif ($amount -lt 0) {
          for ($i = 0; $i -lt (-$amount); $i++) {
            [ConciergeNative]::mouse_event(0x0800, 0, 0, 120, [UIntPtr]::Zero)
            Start-Sleep -Milliseconds 25
          }
        }
        Write-Reply @{ id = $id; ok = $true }
      }
      'type' {
        Send-UnicodeText ([string]$req.text)
        Write-Reply @{ id = $id; ok = $true }
      }
      'key' {
        [System.Windows.Forms.SendKeys]::SendWait([string]$req.sendKeys)
        Write-Reply @{ id = $id; ok = $true }
      }
      'ping' {
        Write-Reply @{ id = $id; ok = $true }
      }
      default {
        throw "unknown action: $($req.action)"
      }
    }
  } catch {
    Write-Reply @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
}
