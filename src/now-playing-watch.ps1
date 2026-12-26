$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

$parentPid = 0
if ($args.Length -gt 0) { [void][int]::TryParse([string]$args[0], [ref]$parentPid) }
$loops = 0

while ($true) {
  try {
    $session = $manager.GetCurrentSession()
    if (-not $session) {
      $json = '{"playing":null}'
    } else {
      $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
      $info = $session.GetPlaybackInfo()
      $timeline = $session.GetTimelineProperties()
      $result = [ordered]@{
        title = [string]$props.Title
        artist = [string]$props.Artist
        album = [string]$props.AlbumTitle
        status = ''
        appId = [string]$session.SourceAppUserModelId
        positionSeconds = [double]$timeline.Position.TotalSeconds
        durationSeconds = [double]$timeline.EndTime.TotalSeconds
      }
      if ($info) { $result.status = [string]$info.PlaybackStatus }
      $json = $result | ConvertTo-Json -Compress -Depth 4
    }
  } catch {
    $json = '{"playing":null}'
  }
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 400
  $loops += 1
  if ($parentPid -gt 0 -and ($loops % 25 -eq 0)) {
    if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }
  }
}
