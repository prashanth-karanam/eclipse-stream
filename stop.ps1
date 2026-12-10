$ErrorActionPreference = "SilentlyContinue"

$DataDir = if ($env:ECLIPSE_DATA_DIR) { $env:ECLIPSE_DATA_DIR } else { Join-Path $env:USERPROFILE ".eclipse-stream-data" }
$pidFile = Join-Path $DataDir "server.pid"

if (Test-Path $pidFile) {
  $serverPid = (Get-Content $pidFile -Raw).Trim()
  if ($serverPid -as [int]) {
    Stop-Process -Id ([int]$serverPid) -Force
    Write-Host "[Eclipse Stream] Stopped background server (PID $serverPid)."
  }
  Remove-Item -Force $pidFile
} else {
  Write-Host "[Eclipse Stream] No running server PID file found."
}
