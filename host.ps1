$ErrorActionPreference = "Stop"

$RepoUrl = "https://github.com/prashanth-karanam/eclipse-stream.git"
$InstallDir = Join-Path $env:USERPROFILE ".eclipse-stream"

foreach ($cmd in @("git", "node", "npm")) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
    Write-Error "[Eclipse Stream] '$cmd' is required but was not found in PATH."
    return
  }
}

if (Test-Path (Join-Path $InstallDir ".git")) {
  Write-Host "[Eclipse Stream] Updating existing installation in $InstallDir..."
  try {
    git -C $InstallDir pull --ff-only
  } catch {
    Write-Warning "[Eclipse Stream] Git pull skipped: $_"
  }
} else {
  Write-Host "[Eclipse Stream] Cloning repository to $InstallDir..."
  git clone $RepoUrl $InstallDir
}

Set-Location $InstallDir

Write-Host "[Eclipse Stream] Installing dependencies..."
npm install --no-audit --no-fund

Start-Job -ScriptBlock {
  for ($i = 0; $i -lt 30; $i++) {
    try {
      $tcp = New-Object System.Net.Sockets.TcpClient("127.0.0.1", 3000)
      $tcp.Close()
      Start-Process "http://127.0.0.1:3000"
      break
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
} | Out-Null

Write-Host "[Eclipse Stream] Starting server at http://127.0.0.1:3000"
npm run dev
