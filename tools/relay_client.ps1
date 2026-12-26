param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet('status', 'import', 'script')][string]$Command,
  [Parameter(Position = 1)][string]$File = '',
  [string]$Target = '',
  [string]$Title = '',
  [string]$Relay = '',
  [int]$Timeout = 300
)
# web2figma Figma 本机中转 · 任务客户端（Windows PowerShell 5.1 / 7 均可，无需 Python）
#   status                       检查 Figma 插件是否在线
#   import <页面文件.json>        生成页面画板（可加 -Target 节点ID -Title 说明）
#   script <脚本.js>             在 Figma 插件里执行脚本，figma 可直接使用，return 的值写回结果
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
if (!$Relay) { $Relay = Split-Path -Parent $PSScriptRoot }
$queue = Join-Path $Relay 'queue'
$results = Join-Path $Relay 'results'
$statusFile = Join-Path $Relay 'status.json'
$utf8 = New-Object System.Text.UTF8Encoding $false

function JsonStr([string]$s) {
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $s.ToCharArray()) {
    switch ($ch) {
      '"' { [void]$sb.Append('\"') }
      '\' { [void]$sb.Append('\\') }
      "`n" { [void]$sb.Append('\n') }
      "`r" { [void]$sb.Append('\r') }
      "`t" { [void]$sb.Append('\t') }
      default {
        if ([int]$ch -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$ch)) } else { [void]$sb.Append($ch) }
      }
    }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

function ReadStatus {
  if (!(Test-Path -LiteralPath $statusFile)) { return $null }
  try { return [IO.File]::ReadAllText($statusFile, $utf8) | ConvertFrom-Json } catch { return $null }
}

if ($Command -eq 'status') {
  $a = ReadStatus
  if ($null -eq $a) { Write-Output '{"connected":false,"reason":"no status.json yet (relay or Figma plugin not started)"}'; exit 1 }
  Start-Sleep -Seconds 4
  $b = ReadStatus
  if ($null -eq $b) { $b = $a }
  $connected = ($b.ts -ne $a.ts)
  $out = '{"connected":' + $connected.ToString().ToLower() + ',"file":' + (JsonStr ([string]$b.file)) + ',"page":' + (JsonStr ([string]$b.page)) + ',"pageId":' + (JsonStr ([string]$b.pageId)) + ',"busy":' + ([bool]$b.busy).ToString().ToLower() + '}'
  Write-Output $out
  if ($connected) { exit 0 } else { exit 1 }
}

if (!$File -or !(Test-Path -LiteralPath $File)) { throw "找不到文件：$File" }
New-Item -ItemType Directory -Force -Path $queue | Out-Null
# the plugin beats every 3 s; a stale beat usually means the Figma window is minimized or in the background,
# where the browser throttles the plugin to about one step per minute and tasks become very slow
$beat = ReadStatus
if ($null -ne $beat -and $beat.ts) {
  $age = ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [int64]$beat.ts) / 1000
  if ($age -gt 15) { [Console]::Error.WriteLine("warning: Figma plugin last beat $([int]$age)s ago. Keep the Figma window in front (not minimized), otherwise tasks run very slowly.") }
}
New-Item -ItemType Directory -Force -Path $results | Out-Null
$id = (Get-Date -Format 'yyyyMMdd-HHmmss-') + ([guid]::NewGuid().ToString('N').Substring(0, 6))
$text = [IO.File]::ReadAllText((Resolve-Path -LiteralPath $File).Path, $utf8)
if (!$Title) { $Title = [IO.Path]::GetFileNameWithoutExtension($File) }
if ($Command -eq 'import') {
  $json = '{"id":"' + $id + '","type":"import","title":' + (JsonStr $Title)
  if ($Target) { $json += ',"target":' + (JsonStr $Target) }
  $json += ',"payload":' + $text + '}'
} else {
  $json = '{"id":"' + $id + '","type":"script","title":' + (JsonStr $Title) + ',"code":' + (JsonStr $text) + '}'
}
$tmp = Join-Path $queue ($id + '.tmp')
[IO.File]::WriteAllText($tmp, $json, $utf8)
Move-Item -LiteralPath $tmp -Destination (Join-Path $queue ($id + '.json'))
Write-Host "submitted $id"

$resFile = Join-Path $results ($id + '.json')
$t0 = Get-Date
while (((Get-Date) - $t0).TotalSeconds -lt $Timeout) {
  if (Test-Path -LiteralPath $resFile) {
    Start-Sleep -Milliseconds 300
    $res = [IO.File]::ReadAllText($resFile, $utf8)
    Write-Output $res
    if ($res -match '"ok"\s*:\s*true') { exit 0 } else { exit 1 }
  }
  Start-Sleep -Seconds 1
}
if (Test-Path -LiteralPath (Join-Path $queue ($id + '.json'))) { Write-Output '{"ok":false,"message":"timeout: still queued, Figma plugin not polling"}' }
else { Write-Output '{"ok":false,"message":"timeout: picked up but no result yet (still running in Figma; a minimized or background Figma window makes tasks very slow, the result will still appear in results/)"}' }
exit 1
