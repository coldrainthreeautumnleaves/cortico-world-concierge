$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Capture.GraphicsCaptureItem, Windows.Graphics.Capture, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Capture.Direct3D11CaptureFramePool, Windows.Graphics.Capture, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Capture.GraphicsCaptureSession, Windows.Graphics.Capture, ContentType = WindowsRuntime]
$null = [Windows.Graphics.DirectX.Direct3D11.IDirect3DDevice, Windows.Graphics.DirectX, ContentType = WindowsRuntime]
$null = [Windows.Graphics.DirectX.DirectXPixelFormat, Windows.Graphics.DirectX, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]

$compiler = New-Object System.CodeDom.Compiler.CompilerParameters
$compiler.GenerateInMemory = $true
$references = @(
  'System.dll',
  'System.Core.dll',
  'System.Runtime.WindowsRuntime.dll',
  ([System.Reflection.Assembly]::Load('System.Runtime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a').Location),
  ([System.Drawing.Bitmap].Assembly.Location)
)
foreach ($ref in $references) { $null = $compiler.ReferencedAssemblies.Add($ref) }
$winmd = Join-Path $env:SystemRoot 'System32\WinMetadata'
$compiler.CompilerOptions = '/r:"' + (Join-Path $winmd 'Windows.Graphics.winmd') + '" /r:"' + (Join-Path $winmd 'Windows.Foundation.winmd') + '" /r:"' + (Join-Path $winmd 'Windows.Storage.winmd') + '"'
Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'live-capture.cs') -Raw -Encoding UTF8) -CompilerParameters $compiler

$script:engine = $null
$script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Await-Result($operation, $resultType) {
  $task = $script:asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
  if (-not $task.Wait(10000)) { throw 'OCR_TIMEOUT: local OCR timed out' }
  return $task.GetAwaiter().GetResult()
}

function Read-Ocr($img) {
  if ($null -eq $script:engine) {
    $lang = New-Object Windows.Globalization.Language('zh-Hans-CN')
    $script:engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
    if ($null -eq $script:engine) { throw 'OCR_LANGUAGE: Simplified Chinese OCR is not installed' }
  }
  $bitmap = $null
  $writer = $null
  $stream = $null
  try {
    if ($null -ne $img.pixels) {
      # OCR-only: build SoftwareBitmap straight from raw BGRA pixels (no PNG/base64 round-trip).
      $bitmap = [LiveCapture.Bridge]::ToSoftwareBitmap([byte[]]$img.pixels, [int]$img.width, [int]$img.height)
    } else {
      $bytes = [Convert]::FromBase64String($img.data)
      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      $writer = New-Object Windows.Storage.Streams.DataWriter($stream)
      $writer.WriteBytes($bytes)
      $null = Await-Result ($writer.StoreAsync()) ([UInt32])
      $null = $writer.DetachStream()
      $stream.Seek(0)
      $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
      $bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    }
    $result = Await-Result ($script:engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $rows = @($result.Lines | ForEach-Object {
      $words = @($_.Words)
      if ($words.Count -eq 0) { return }
      $rect = $words[0].BoundingRect
      $right = $rect.X + $rect.Width
      $bottom = $rect.Y + $rect.Height
      foreach ($word in $words) {
        $r2 = $word.BoundingRect
        if ($r2.X + $r2.Width -gt $right) { $right = $r2.X + $r2.Width }
        if ($r2.Y + $r2.Height -gt $bottom) { $bottom = $r2.Y + $r2.Height }
      }
      @{
        text = $_.Text
        x = [int][Math]::Round($rect.X / $img.width * 1000)
        y = [int][Math]::Round($rect.Y / $img.height * 1000)
        width = [int][Math]::Round(($right - $rect.X) / $img.width * 1000)
        height = [int][Math]::Round(($bottom - $rect.Y) / $img.height * 1000)
      }
    })
    return @{ lines = @($rows); language = $script:engine.RecognizerLanguage.LanguageTag }
  } finally {
    if ($null -ne $bitmap) { $bitmap.Dispose() }
    if ($null -ne $writer) { $writer.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
  }
}

while ($null -ne ($line = [Console]::ReadLine())) {
  $request = $null
  try {
    $request = $line | ConvertFrom-Json
    $a = $request.args
    switch ($request.op) {
      'windows' {
        $result = @{ windows = @([LiveCapture.Bridge]::Windows()) }
        break
      }
      'validate' {
        $t = $a.target
        $result = @{ window = [LiveCapture.Bridge]::Validate($t.hwnd, [int]$t.pid, $t.processName, $t.startTime) }
        break
      }
      'capture' {
        $t = $a.target
        $before = [LiveCapture.Bridge]::Validate($t.hwnd, [int]$t.pid, $t.processName, $t.startTime)
        $frame = [LiveCapture.CaptureInterop]::Grab([long]$t.hwnd)
        $after = [LiveCapture.Bridge]::Validate($t.hwnd, [int]$t.pid, $t.processName, $t.startTime)
        if ($before.width -ne $after.width -or $before.height -ne $after.height -or $before.dpi -ne $after.dpi) {
          throw 'LAYOUT_CHANGED: window size changed while capturing'
        }
        $x = 0.0; $y = 0.0; $w = 1.0; $ht = 1.0
        if ($null -ne $a.crop) {
          $x = [double]$a.crop.x; $y = [double]$a.crop.y; $w = [double]$a.crop.width; $ht = [double]$a.crop.height
        }
        $img = [LiveCapture.Bridge]::Render($t.hwnd, [int]$t.pid, $t.processName, $t.startTime, $frame.pixels, $frame.width, $frame.height, $x, $y, $w, $ht, [bool]$a.full, [bool]$a.preview, [bool]$a.ocr)
        $result = @{ width = $img.width; height = $img.height; mime = $img.mime; variance = $img.variance }
        if ($a.preview) { $result.data = $img.data }
        if ($a.ocr) { $result.ocr = Read-Ocr $img }
        break
      }
      default { throw 'METHOD: unsupported operation' }
    }
    [Console]::WriteLine((@{ id = $request.id; ok = $true; result = $result } | ConvertTo-Json -Depth 12 -Compress))
  } catch {
    [Console]::WriteLine((@{ id = $request.id; ok = $false; error = $_.Exception.GetBaseException().Message } | ConvertTo-Json -Depth 6 -Compress))
  }
}
