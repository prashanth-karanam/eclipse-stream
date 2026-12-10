$ErrorActionPreference = "Stop"

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

& {
  $ProgressPreference = "SilentlyContinue"
  $RepoUrl = "https://github.com/prashanth-karanam/eclipse-stream.git"
  $InstallDir = Join-Path $env:USERPROFILE ".eclipse-stream"
  $ToolsDir = Join-Path $env:USERPROFILE ".eclipse-stream-tools"
  $DataDir = if ($env:ECLIPSE_DATA_DIR) { $env:ECLIPSE_DATA_DIR } else { Join-Path $env:USERPROFILE ".eclipse-stream-data" }
  $Headless = $env:ECLIPSE_HEADLESS -eq "1"
  $FastLaunch = $env:ECLIPSE_FAST_LAUNCH -eq "1"
  $BasePort = if ($env:PORT -and ($env:PORT -as [int])) { [int]$env:PORT } else { 3000 }

  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

  function Add-ToPath {
    param([string]$Dir)
    if ($Dir -and (Test-Path $Dir)) {
      $parts = $env:PATH -split ';'
      if ($parts -notcontains $Dir) {
        $env:PATH = "$Dir;$env:PATH"
      }
    }
  }

  # Pick up portable tools or standard system installs first
  foreach ($candidate in @(
    (Join-Path $ToolsDir "git\cmd"),
    (Join-Path $ToolsDir "node"),
    (Join-Path $env:ProgramFiles "Git\cmd"),
    (Join-Path ${env:ProgramFiles(x86)} "Git\cmd"),
    (Join-Path $env:LocalAppData "Programs\Git\cmd"),
    (Join-Path $env:ProgramFiles "nodejs"),
    (Join-Path $env:LocalAppData "Programs\nodejs")
  )) {
    Add-ToPath $candidate
  }

  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "[Eclipse Stream] Git not found; downloading portable Git (no admin needed)..."
    $gitInstalled = $false
    try {
      $req = [System.Net.HttpWebRequest]::Create("https://github.com/git-for-windows/git/releases/latest")
      $req.AllowAutoRedirect = $false
      $req.UserAgent = "EclipseStream"
      $req.Timeout = 15000
      $resp = $req.GetResponse()
      $loc = $resp.Headers["Location"]
      $resp.Close()
      if ($loc) {
        $tag = ($loc -split "/")[-1]
        $assetsHtml = (Invoke-WebRequest "https://github.com/git-for-windows/git/releases/expanded_assets/$tag" -UseBasicParsing -TimeoutSec 20).Content
        $isArm = ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") -or ($env:PROCESSOR_ARCHITEW6432 -eq "ARM64")
        $pattern = if ($isArm) {
          'MinGit-[0-9.]+-arm64\.zip'
        } elseif ([Environment]::Is64BitOperatingSystem) {
          'MinGit-[0-9.]+-64-bit\.zip'
        } else {
          'MinGit-[0-9.]+-32-bit\.zip'
        }
        $match = [regex]::Match($assetsHtml, $pattern)
        if ($match.Success) {
          $assetName = $match.Value
          $dlUrl = "https://github.com/git-for-windows/git/releases/download/$tag/$assetName"
          $zipPath = Join-Path $env:TEMP "eclipse-mingit.zip"
          $stageDir = Join-Path $ToolsDir "git-tmp"
          $targetGit = Join-Path $ToolsDir "git"
          New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null
          Remove-Item -Recurse -Force $stageDir -ErrorAction SilentlyContinue
          Invoke-WebRequest -Uri $dlUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 120
          Expand-Archive -Path $zipPath -DestinationPath $stageDir -Force
          Remove-Item -Force $zipPath -ErrorAction SilentlyContinue
          Remove-Item -Recurse -Force $targetGit -ErrorAction SilentlyContinue
          Move-Item -Path $stageDir -Destination $targetGit -Force
          Add-ToPath (Join-Path $targetGit "cmd")
          $gitInstalled = [bool](Get-Command git -ErrorAction SilentlyContinue)
        }
      }
    } catch {
      Write-Warning "[Eclipse Stream] Portable Git download failed: $_"
    }
    if (-not $gitInstalled -and (Get-Command winget -ErrorAction SilentlyContinue)) {
      Write-Host "[Eclipse Stream] Trying winget to install Git..."
      & winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements --silent 2>$null | Out-Null
      Add-ToPath (Join-Path $env:ProgramFiles "Git\cmd")
      Add-ToPath (Join-Path $env:LocalAppData "Programs\Git\cmd")
    }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
      throw "[Eclipse Stream] Could not install Git automatically. Please install Git from https://git-scm.com/download/win and retry."
    }
  }

  $needNode = $true
  if ((Get-Command node -ErrorAction SilentlyContinue) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
    $nodeMajor = [int]((node -p "process.versions.node.split('.')[0]") 2>$null)
    if ($nodeMajor -ge 20) {
      $needNode = $false
    }
  }

  if ($needNode) {
    Write-Host "[Eclipse Stream] Node.js 20+ not found; downloading portable Node.js LTS (no admin needed)..."
    $nodeInstalled = $false
    try {
      $isArm = ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") -or ($env:PROCESSOR_ARCHITEW6432 -eq "ARM64")
      $archKey = if ($isArm) { "win-arm64" } else { "win-x64" }
      $nodeIdx = Invoke-RestMethod "https://nodejs.org/dist/index.json" -TimeoutSec 20
      $picked = $nodeIdx | Where-Object { $_.lts -and ($_.version -match '^v2[24]\.') -and ($_.files -contains "$archKey-zip") } | Select-Object -First 1
      if (-not $picked) {
        $picked = $nodeIdx | Where-Object { $_.lts -and ([int]($_.version.TrimStart('v').Split('.')[0]) -ge 20) -and ($_.files -contains "$archKey-zip") } | Select-Object -First 1
      }
      if ($picked) {
        $ver = $picked.version
        $zipName = "node-$ver-$archKey.zip"
        $dlUrl = "https://nodejs.org/dist/$ver/$zipName"
        $zipPath = Join-Path $env:TEMP "eclipse-node.zip"
        $stageDir = Join-Path $ToolsDir "node-tmp"
        $targetNode = Join-Path $ToolsDir "node"
        New-Item -ItemType Directory -Force -Path $ToolsDir | Out-Null
        Remove-Item -Recurse -Force $stageDir -ErrorAction SilentlyContinue
        Invoke-WebRequest -Uri $dlUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 180
        Expand-Archive -Path $zipPath -DestinationPath $stageDir -Force
        Remove-Item -Force $zipPath -ErrorAction SilentlyContinue
        $innerDir = Join-Path $stageDir "node-$ver-$archKey"
        if (Test-Path $innerDir) {
          Remove-Item -Recurse -Force $targetNode -ErrorAction SilentlyContinue
          Move-Item -Path $innerDir -Destination $targetNode -Force
          Remove-Item -Recurse -Force $stageDir -ErrorAction SilentlyContinue
          Add-ToPath $targetNode
          $nodeInstalled = ((Get-Command node -ErrorAction SilentlyContinue) -and (Get-Command npm -ErrorAction SilentlyContinue))
        }
      }
    } catch {
      Write-Warning "[Eclipse Stream] Portable Node.js download failed: $_"
    }
    if (-not $nodeInstalled) {
      throw "[Eclipse Stream] Could not install Node.js 20+ automatically. Please install Node.js LTS from https://nodejs.org and retry."
    }
  }

  $NodeExe = (Get-Command node -ErrorAction Stop).Source

  function Get-GitRev {
    param([string]$Ref)
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      $out = & git -C $InstallDir rev-parse $Ref 2>$null
      if ($LASTEXITCODE -eq 0 -and $out) { return ($out | Out-String).Trim() }
      return ""
    } finally {
      $ErrorActionPreference = $prev
    }
  }

  function Invoke-Cli {
    param(
      [string]$Command,
      [string[]]$Arguments,
      [switch]$Quiet
    )
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
      if ($Quiet) {
        & $Command @Arguments 2>&1 | Out-Null
      } else {
        & $Command @Arguments 2>&1 | ForEach-Object { Write-Host "$_" }
      }
      return [int]$LASTEXITCODE
    } finally {
      $ErrorActionPreference = $prev
    }
  }

  $RepoUpdated = $false

  if ((Test-Path $InstallDir) -and -not (Test-Path (Join-Path $InstallDir ".git"))) {
    Write-Host "[Eclipse Stream] Cleaning incomplete directory $InstallDir..."
    Remove-Item -Recurse -Force $InstallDir
  }

  if (-not (Test-Path $InstallDir)) {
    Write-Host "[Eclipse Stream] Cloning Eclipse Stream..."
    $code = Invoke-Cli -Command "git" -Arguments @("clone", "--depth", "1", "--single-branch", "--branch", "main", $RepoUrl, $InstallDir)
    if ($code -ne 0) {
      throw "[Eclipse Stream] Failed to clone repository from $RepoUrl."
    }
    $RepoUpdated = $true
  } elseif ($FastLaunch -and (Test-Path (Join-Path $InstallDir "node_modules\tsx\dist\cli.mjs")) -and (Test-Path (Join-Path $InstallDir "dist\index.html"))) {
    # Desktop/startup launch skips remote git pull; user applies OTA updates in-app when ready.
  } else {
    Write-Host "[Eclipse Stream] Checking for updates..."
    $headBefore = Get-GitRev "HEAD"
    $fetchCode = Invoke-Cli -Command "git" -Arguments @("-C", $InstallDir, "fetch", "--depth", "1", "--quiet", "origin", "main") -Quiet
    if ($fetchCode -eq 0) {
      $headAfter = Get-GitRev "origin/main"
      if ($headBefore -ne $headAfter) {
        $resetCode = Invoke-Cli -Command "git" -Arguments @("-C", $InstallDir, "reset", "--hard", "origin/main")
        if ($resetCode -ne 0) {
          throw "[Eclipse Stream] Failed to update repository."
        }
        $RepoUpdated = $true
      }
    } else {
      $readyOffline = (Test-Path (Join-Path $InstallDir "node_modules\tsx\dist\cli.mjs")) -and (Test-Path (Join-Path $InstallDir "dist\index.html"))
      if ($readyOffline) {
        Write-Warning "[Eclipse Stream] Offline or update check failed; using local copy."
      } else {
        throw "[Eclipse Stream] Network error while updating repository and no complete local install exists."
      }
    }
  }

  Set-Location $InstallDir

  # Install Node dependencies only when missing or package.json changed
  $pkgHash = (Get-FileHash (Join-Path $InstallDir "package.json") -Algorithm SHA256).Hash
  $installMarker = Join-Path $InstallDir "node_modules\.eclipse-install-hash"
  $tsxCli = Join-Path $InstallDir "node_modules\tsx\dist\cli.mjs"
  $viteBin = Join-Path $InstallDir "node_modules\vite\bin\vite.js"

  $needInstall = (-not (Test-Path $tsxCli)) -or (-not (Test-Path $viteBin)) -or (-not (Test-Path $installMarker))
  if (-not $needInstall) {
    $savedHash = (Get-Content $installMarker -Raw -ErrorAction SilentlyContinue)
    if (-not $savedHash -or $savedHash.Trim() -ne $pkgHash) {
      $needInstall = $true
    }
  }

  if ($needInstall) {
    Write-Host "[Eclipse Stream] Installing dependencies..."
    $staleLock = Join-Path $InstallDir "package-lock.json"
    if (Test-Path $staleLock) {
      Remove-Item -Force $staleLock -ErrorAction SilentlyContinue
    }
    $npmCode = Invoke-Cli -Command "npm" -Arguments @("install", "--no-audit", "--no-fund", "--no-package-lock")
    if ($npmCode -ne 0 -or -not (Test-Path $tsxCli)) {
      Write-Warning "[Eclipse Stream] Retrying clean dependency install..."
      if (Test-Path (Join-Path $InstallDir "node_modules")) {
        Remove-Item -Recurse -Force (Join-Path $InstallDir "node_modules") -ErrorAction SilentlyContinue
      }
      $npmCode = Invoke-Cli -Command "npm" -Arguments @("install", "--no-audit", "--no-fund", "--no-package-lock")
      if ($npmCode -ne 0 -or -not (Test-Path $tsxCli)) {
        throw "[Eclipse Stream] npm install failed. Check internet connection and npm logs."
      }
    }
    Set-Content -Path $installMarker -Value $pkgHash -NoNewline
  }

  # Build production bundle when missing or commit changed
  $headSha = Get-GitRev "HEAD"
  $buildMarker = Join-Path $InstallDir "dist\.eclipse-build-sha"
  $distIndex = Join-Path $InstallDir "dist\index.html"
  $distIcon = Join-Path $InstallDir "dist\favicon.ico"

  $needBuild = (-not (Test-Path $distIndex)) -or (-not (Test-Path $distIcon)) -or (-not (Test-Path $buildMarker))
  if (-not $needBuild -and $headSha) {
    $savedSha = (Get-Content $buildMarker -Raw -ErrorAction SilentlyContinue)
    if (-not $savedSha -or $savedSha.Trim() -ne $headSha.Trim()) {
      $needBuild = $true
    }
  }

  if ($needBuild) {
    Write-Host "[Eclipse Stream] Building app bundle..."
    $buildCode = Invoke-Cli -Command "npm" -Arguments @("run", "build")
    if ($buildCode -ne 0 -or -not (Test-Path $distIndex)) {
      throw "[Eclipse Stream] Production build failed."
    }
    if ($headSha) {
      Set-Content -Path $buildMarker -Value $headSha.Trim() -NoNewline
    }
  }

  # Ensure Desktop app shortcut (with Eclipse icon) and Windows logon background sync shortcut
  function Set-AppShortcut {
    param(
      [string]$ShortcutPath,
      [string]$Arguments,
      [string]$Description
    )
    try {
      $dir = Split-Path $ShortcutPath -Parent
      if (-not (Test-Path $dir)) { return }
      $wsh = New-Object -ComObject WScript.Shell
      $sc = $wsh.CreateShortcut($ShortcutPath)
      $sc.TargetPath = "powershell.exe"
      $sc.Arguments = $Arguments
      $sc.WorkingDirectory = $InstallDir
      $iconPath = Join-Path $InstallDir "public\favicon.ico"
      if (Test-Path $iconPath) {
        $sc.IconLocation = "$iconPath,0"
      }
      $sc.WindowStyle = 7
      $sc.Description = $Description
      $sc.Save()
    } catch {}
  }

  $desktopDir = [Environment]::GetFolderPath("Desktop")
  if (-not $desktopDir -or -not (Test-Path $desktopDir)) {
    $desktopDir = Join-Path $env:USERPROFILE "Desktop"
  }
  $oldBat = Join-Path $desktopDir "Eclipse Stream.bat"
  if (Test-Path $oldBat) {
    Remove-Item -Force $oldBat -ErrorAction SilentlyContinue
  }
  $desktopCmd = "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; `$env:ECLIPSE_FAST_LAUNCH='1'; `$p = Join-Path `$env:USERPROFILE '.eclipse-stream\host.ps1'; try { if (Test-Path `$p) { & `$p } else { irm https://raw.githubusercontent.com/prashanth-karanam/eclipse-stream/main/host.ps1 | iex } } catch { Write-Host `$_.Exception.Message -ForegroundColor Red; Read-Host 'Press Enter to exit' }"
  Set-AppShortcut `
    -ShortcutPath (Join-Path $desktopDir "Eclipse Stream.lnk") `
    -Arguments "-NoLogo -WindowStyle Minimized -ExecutionPolicy Bypass -Command `"$desktopCmd`"" `
    -Description "Launch Eclipse Stream"

  $startupDir = [Environment]::GetFolderPath("Startup")
  if ($startupDir -and (Test-Path $startupDir)) {
    $startupCmd = "`$env:ECLIPSE_HEADLESS='1'; `$env:ECLIPSE_FAST_LAUNCH='1'; `$p = Join-Path `$env:USERPROFILE '.eclipse-stream\host.ps1'; if (Test-Path `$p) { try { & `$p } catch {} }"
    Set-AppShortcut `
      -ShortcutPath (Join-Path $startupDir "Eclipse Stream Server.lnk") `
      -Arguments "-NoLogo -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"$startupCmd`"" `
      -Description "Keep Eclipse Stream local sync server running"
  }

  function Test-EclipseHealth {
    param([int]$Port)
    try {
      $res = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 -ErrorAction Stop
      return ($res -and $res.ok -eq $true -and $res.app -eq "eclipse-stream")
    } catch {
      return $false
    }
  }

  function Test-PortListening {
    param([int]$Port)
    $tcp = $null
    try {
      $tcp = New-Object System.Net.Sockets.TcpClient
      $iar = $tcp.BeginConnect("127.0.0.1", $Port, $null, $null)
      if ($iar.AsyncWaitHandle.WaitOne(250, $false)) {
        $tcp.EndConnect($iar)
        return $true
      }
      return $false
    } catch {
      return $false
    } finally {
      if ($tcp) { $tcp.Dispose() }
    }
  }

  function Open-EclipseAppWindow {
    param([int]$Port)
    $url = "http://127.0.0.1:$Port"
    $chromePaths = @(
      (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
      (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
      (Join-Path $env:LocalAppData "Google\Chrome\Application\chrome.exe")
    )
    $bravePaths = @(
      (Join-Path $env:ProgramFiles "BraveSoftware\Brave-Browser\Application\brave.exe"),
      (Join-Path ${env:ProgramFiles(x86)} "BraveSoftware\Brave-Browser\Application\brave.exe"),
      (Join-Path $env:LocalAppData "BraveSoftware\Brave-Browser\Application\brave.exe")
    )
    $edgePaths = @(
      (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
      (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe")
    )

    foreach ($regRoot in @("HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths", "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths")) {
      try {
        $c = (Get-ItemProperty "$regRoot\chrome.exe" -ErrorAction SilentlyContinue).'(default)'
        if ($c) { $chromePaths += $c }
      } catch {}
      try {
        $b = (Get-ItemProperty "$regRoot\brave.exe" -ErrorAction SilentlyContinue).'(default)'
        if ($b) { $bravePaths += $b }
      } catch {}
      try {
        $e = (Get-ItemProperty "$regRoot\msedge.exe" -ErrorAction SilentlyContinue).'(default)'
        if ($e) { $edgePaths += $e }
      } catch {}
    }
    foreach ($name in @("chrome", "brave")) {
      $cmd = Get-Command $name -ErrorAction SilentlyContinue
      if ($cmd -and $cmd.Source) {
        if ($name -eq "chrome") { $chromePaths += $cmd.Source } else { $bravePaths += $cmd.Source }
      }
    }

    $defaultProgId = ""
    try {
      $defaultProgId = (Get-ItemProperty "HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice" -ErrorAction SilentlyContinue).ProgId
    } catch {}

    # Prefer Chrome / Brave ahead of Edge even when Windows leaves MSEdgeHTM as default:
    # several video embeds (including VidLink DASH) fail or stall under Edge's MSE/brand path.
    $browserCandidates = if ($defaultProgId -match "Brave") {
      $bravePaths + $chromePaths + $edgePaths
    } else {
      $chromePaths + $bravePaths + $edgePaths
    }
    $edgeCmd = Get-Command "msedge" -ErrorAction SilentlyContinue
    if ($edgeCmd -and $edgeCmd.Source) { $browserCandidates += $edgeCmd.Source }

    $browser = $browserCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($browser) {
      Start-Process -FilePath $browser -ArgumentList "--app=$url" | Out-Null
    } else {
      Start-Process $url | Out-Null
    }
  }

  $pidFile = Join-Path $DataDir "server.pid"
  $targetPort = $null

  for ($p = $BasePort; $p -le ($BasePort + 20); $p++) {
    if (Test-EclipseHealth $p) {
      if ($RepoUpdated) {
        Write-Host "[Eclipse Stream] Restarting server on port $p to apply update..."
        if (Test-Path $pidFile) {
          $oldPid = (Get-Content $pidFile -Raw -ErrorAction SilentlyContinue).Trim()
          if ($oldPid -as [int]) {
            Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue
          }
        }
        for ($w = 0; $w -lt 20; $w++) {
          if (-not (Test-PortListening $p)) { break }
          Start-Sleep -Milliseconds 150
        }
        if (-not (Test-PortListening $p)) {
          $targetPort = $p
          break
        }
      } else {
        Write-Host "[Eclipse Stream] Server is already running at http://127.0.0.1:$p"
        if (-not $Headless) {
          Open-EclipseAppWindow $p
        }
        return
      }
    } elseif (-not (Test-PortListening $p)) {
      $targetPort = $p
      break
    }
  }

  if (-not $targetPort) {
    throw "[Eclipse Stream] No free port found between $BasePort and $($BasePort + 20)."
  }

  $outLog = Join-Path $DataDir "server.out.log"
  $errLog = Join-Path $DataDir "server.err.log"

  $env:PORT = "$targetPort"
  $env:HOST = "0.0.0.0"
  $env:NODE_ENV = "production"

  Write-Host "[Eclipse Stream] Starting background app server on http://127.0.0.1:$targetPort..."
  $proc = Start-Process `
    -FilePath $NodeExe `
    -ArgumentList "node_modules/tsx/dist/cli.mjs", "server.ts" `
    -WorkingDirectory $InstallDir `
    -WindowStyle Hidden `
    -RedirectStandardOutput $outLog `
    -RedirectStandardError $errLog `
    -PassThru

  Set-Content -Path $pidFile -Value "$($proc.Id)" -NoNewline

  $ready = $false
  for ($i = 0; $i -lt 80; $i++) {
    if ($proc.HasExited) {
      $errDetail = if (Test-Path $errLog) { (Get-Content $errLog -Tail 15 -ErrorAction SilentlyContinue) -join "`n" } else { "" }
      throw "[Eclipse Stream] Server exited unexpectedly.`n$errDetail"
    }
    if (Test-EclipseHealth $targetPort) {
      $ready = $true
      break
    }
    Start-Sleep -Milliseconds 250
  }

  if (-not $ready) {
    throw "[Eclipse Stream] Server did not respond in time on http://127.0.0.1:$targetPort. Check $errLog"
  }

  Write-Host "[Eclipse Stream] Running at http://127.0.0.1:$targetPort"
  if (-not $Headless) {
    Open-EclipseAppWindow $targetPort
  }
}
