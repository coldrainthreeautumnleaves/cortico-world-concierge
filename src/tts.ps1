param(
  [Parameter(Mandatory = $true)]
  [string]$TextBase64,
  [int]$Volume = 100,
  [int]$Rate = 0
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($TextBase64))
if (-not $text -or -not $text.Trim()) { exit 0 }

Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $chinese = $speaker.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like 'zh-*' } | Select-Object -First 1
  if ($chinese) { $speaker.SelectVoice($chinese.VoiceInfo.Name) }
  $speaker.Rate = [Math]::Max(-10, [Math]::Min(10, $Rate))
  $speaker.Volume = [Math]::Max(0, [Math]::Min(100, $Volume))
  $speaker.SetOutputToDefaultAudioDevice()
  $speaker.Speak($text)
} finally {
  $speaker.Dispose()
}
