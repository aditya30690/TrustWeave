<#
TrustWeave TEMPORARY DEMONSTRATION HOSTING (not production hosting).

Runs the existing local FastAPI backend (existing Python environments and AI models, nothing is downloaded) and
publishes it through a free Cloudflare Quick Tunnel. https://trust-weave.vercel.app reaches it through Vercel's
same-origin /api proxy, so the HttpOnly session cookie and passkeys stay bound to trust-weave.vercel.app.
The API refuses every request that does not carry Vercel's ORIGIN_SECRET (backend/app/core/origin_gate.py).

The site works only while this laptop is on and this script's processes are running.

Usage (from E:\TrustWave):
  deploy\tunnel\start-demo.cmd        start backend + tunnel, point Vercel at the tunnel, wait until the site works
  deploy\tunnel\stop-demo.cmd         stop both
  powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 status
  powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 restart-tunnel    new tunnel after a network drop (site 530)
  powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 restart-backend   free memory / apply changes, keep the tunnel
  powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 secret   copy ORIGIN_SECRET to the clipboard
  powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 watch    start what is missing, then keep checking every
                                      minute and recover automatically (backend crash, tunnel deleted by Cloudflare)
  powershell -ExecutionPolicy Bypass -File deploy\tunnel\demo.ps1 install-autostart | remove-autostart
                                      run "watch" hidden when this Windows user signs in (Startup folder shortcut)
Options for start: -NoPush (do not commit/push frontend/vercel.json when the tunnel address changed)
#>
param(
    [ValidateSet('start', 'stop', 'status', 'secret', 'restart-backend', 'restart-tunnel', 'watch', 'install-autostart', 'remove-autostart')][string]$Command = 'status',
    [switch]$NoPush
)
$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$State = Join-Path $Root '.demo-tunnel'            # gitignored: secret, process ids, logs (all on E:)
$SecretFile = Join-Path $State 'origin_secret'
$HostFile = Join-Path $State 'tunnel_host'
$VercelJson = Join-Path $Root 'frontend\vercel.json'
$Python = Join-Path $Root 'backend\.venv\Scripts\python.exe'
$Site = 'https://trust-weave.vercel.app'
$Port = 8000

function Get-Cloudflared {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($p in @("${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe", "$env:ProgramFiles\cloudflared\cloudflared.exe", 'E:\Development_Cache\tools\cloudflared\cloudflared.exe')) {
        if (Test-Path $p) { return $p }
    }
    throw 'cloudflared is not installed. Install it to E:\Development_Cache\tools\cloudflared\cloudflared.exe.'
}

function Initialize-State {
    if (-not (Test-Path $State)) { New-Item -ItemType Directory -Path $State | Out-Null }
}

function Get-Secret {
    Initialize-State
    if (-not (Test-Path $SecretFile)) {
        $bytes = New-Object byte[] 32
        [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
        $hex = -join ($bytes | ForEach-Object { $_.ToString('x2') })
        [IO.File]::WriteAllText($SecretFile, $hex, (New-Object Text.UTF8Encoding $false))
        # Readable by the current Windows user only.
        & icacls $SecretFile /inheritance:r /grant:r "${env:USERNAME}:F" | Out-Null
        Write-Host 'Created a new ORIGIN_SECRET. Put it in Vercel (see "secret") before the site can work.'
    }
    return (Get-Content $SecretFile -Raw).Trim()
}

function Get-SavedProcess([string]$name) {
    $file = Join-Path $State "$name.pid"
    if (-not (Test-Path $file)) { return $null }
    $procId = [int](Get-Content $file -Raw)
    $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $proc) { return $null }
    # After a reboot Windows reuses process ids (for example for VS Code). Only trust the id when it is still the
    # program this script started (python / cloudflared) and that process began before the id file was written.
    $expected = @{ backend = 'python'; tunnel = 'cloudflared'; watch = 'powershell' }[$name]
    if ($expected -and $proc.ProcessName -ne $expected) { return $null }
    try {
        if ($proc.StartTime -gt (Get-Item $file).LastWriteTime.AddSeconds(5)) { return $null }
    } catch { }
    return $proc
}

function Stop-Saved([string]$name) {
    $file = Join-Path $State "$name.pid"
    $proc = Get-SavedProcess $name
    if ($proc) {
        & taskkill /PID $proc.Id /T /F | Out-Null   # /T also ends child processes (the VoiceGuard worker)
        Write-Host "Stopped $name (process $($proc.Id))."
    }
    if (Test-Path $file) { Remove-Item $file }
}

function Get-HttpStatus([string]$url, [hashtable]$headers = @{}) {
    try {
        $r = Invoke-WebRequest -Uri $url -Headers $headers -UseBasicParsing -TimeoutSec 20
        return @{ Code = [int]$r.StatusCode; Type = [string]$r.Headers['Content-Type'] }
    } catch [System.Net.WebException] {
        if ($_.Exception.Response) {
            return @{ Code = [int]$_.Exception.Response.StatusCode; Type = [string]$_.Exception.Response.ContentType }
        }
        return @{ Code = 0; Type = '' }
    }
}

function Test-LiveSite {
    # Signed out, /api/auth/me must answer 401 JSON from the backend (not the HTML page, not 403, not 5xx).
    $r = Get-HttpStatus "$Site/api/auth/me"
    if ($r.Code -eq 401 -and $r.Type -like '*json*') { return 'ok' }
    if ($r.Code -eq 403) { return 'forbidden' }
    if ($r.Code -eq 200 -and $r.Type -like '*html*') { return 'old-frontend' }
    return "http-$($r.Code)"
}

function Update-VercelTarget([string]$tunnelHost) {
    $text = [IO.File]::ReadAllText($VercelJson)
    $new = [regex]::Replace($text, '("dest"\s*:\s*"https://)[^/"]+(/(?:api|health))', "`${1}$tunnelHost`${2}")
    if ($new -eq $text) { return $false }
    [IO.File]::WriteAllText($VercelJson, $new, (New-Object Text.UTF8Encoding $false))
    return $true
}

function Start-Backend {
    $secret = Get-Secret

    # Production settings for this process tree only. They override backend/.env (environment variables win), so the
    # same database, keys and email account are used, but cookies, CORS and passkeys are bound to the live site.
    $env:APP_ENV = 'production'
    $env:DEBUG = 'false'
    $env:SESSION_COOKIE_SECURE = 'true'
    $env:ALLOWED_ORIGINS = $Site
    $env:FRONTEND_URL = $Site
    $env:WEBAUTHN_RP_ID = 'trust-weave.vercel.app'
    $env:WEBAUTHN_ORIGIN = $Site
    $env:ORIGIN_SECRET = $secret
    $env:PYTHONUTF8 = '1'
    # VoiceGuard (small) runs on the CPU so it never competes with Smaug/UnivFD for a small laptop GPU.
    $env:VOICEGUARD_DEVICE = 'cpu'
    # Free Smaug/UnivFD after 15 idle minutes so the laptop keeps memory for other programs.
    $env:MODEL_IDLE_UNLOAD_MINUTES = '15'
    $env:TEMP = 'E:\Development_Cache\temp'; $env:TMP = $env:TEMP

    Write-Host 'Starting the backend (existing environment and models)...'
    $backend = Start-Process -FilePath $Python -WorkingDirectory (Join-Path $Root 'backend') -WindowStyle Hidden -PassThru `
        -ArgumentList '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', "$Port", '--no-proxy-headers' `
        -RedirectStandardOutput (Join-Path $State 'backend.out.log') -RedirectStandardError (Join-Path $State 'backend.log')
    Set-Content (Join-Path $State 'backend.pid') $backend.Id
    Remove-Item Env:ORIGIN_SECRET

    $deadline = (Get-Date).AddSeconds(180)
    while ((Get-HttpStatus "http://127.0.0.1:$Port/health").Code -ne 200) {
        if ($backend.HasExited -or (Get-Date) -gt $deadline) {
            Get-Content (Join-Path $State 'backend.log') -Tail 25
            Stop-Saved 'backend'
            throw 'The backend did not start (log above, full log in .demo-tunnel\backend.log).'
        }
        Start-Sleep -Seconds 2
    }
    Write-Host 'Backend is up on 127.0.0.1 only.'
}

function Open-Tunnel {
    # Opens a new Quick Tunnel to the running backend, waits until its address is published, points Vercel at it.
    Write-Host 'Opening the Cloudflare Quick Tunnel...'
    $log = Join-Path $State 'tunnel.log'
    if (Test-Path $log) { Remove-Item $log }
    $tunnel = Start-Process -FilePath (Get-Cloudflared) -WindowStyle Hidden -PassThru `
        -ArgumentList 'tunnel', '--no-autoupdate', '--url', "http://127.0.0.1:$Port" `
        -RedirectStandardOutput (Join-Path $State 'tunnel.out.log') -RedirectStandardError $log
    Set-Content (Join-Path $State 'tunnel.pid') $tunnel.Id

    $tunnelHost = $null
    $deadline = (Get-Date).AddSeconds(90)
    while (-not $tunnelHost) {
        if ($tunnel.HasExited -or (Get-Date) -gt $deadline) {
            if (Test-Path $log) { Get-Content $log -Tail 20 }
            Stop-Saved 'tunnel'
            throw 'The tunnel did not open (log above).'
        }
        Start-Sleep -Seconds 2
        if (Test-Path $log) {
            $m = Select-String -Path $log -Pattern 'https://([a-z0-9-]+\.trycloudflare\.com)' | Select-Object -First 1
            if ($m) { $tunnelHost = $m.Matches[0].Groups[1].Value }
        }
    }
    Set-Content $HostFile $tunnelHost
    Write-Host "Tunnel: https://$tunnelHost (refuses everything except Vercel's requests and /health)"

    # A new Quick Tunnel name is often unknown to DNS for 5-15 minutes (cloudflared issue #1835). Ask Cloudflare's
    # authoritative nameservers directly (no cache to poison) and only point Vercel at the name once it exists.
    Write-Host 'Waiting for Cloudflare to publish the tunnel address (usually 5-15 minutes)...'
    $nameServers = (Resolve-DnsName -Name 'trycloudflare.com' -Type NS -DnsOnly | Where-Object { $_.NameHost }).NameHost
    $deadline = (Get-Date).AddMinutes(25)
    $published = $false
    while (-not $published) {
        foreach ($ns in $nameServers) {
            try {
                if (Resolve-DnsName -Name $tunnelHost -Type A -Server $ns -DnsOnly -NoHostsFile -ErrorAction Stop) { $published = $true; break }
            } catch { }
        }
        if ($published) { break }
        if ($tunnel.HasExited -or (Get-Date) -gt $deadline) {
            Stop-Saved 'tunnel'
            throw 'Cloudflare did not publish the tunnel address in 25 minutes. Run restart-tunnel.'
        }
        Start-Sleep -Seconds 20
    }
    Write-Host 'Tunnel address is published.'

    if (Update-VercelTarget $tunnelHost) {
        if ($NoPush) {
            Write-Host 'frontend/vercel.json now points at the new tunnel. Commit and push it to update the site (-NoPush given).'
            return
        }
        Write-Host 'The tunnel address changed: committing frontend/vercel.json and pushing so Vercel redeploys...'
        Push-Location $Root
        try {
            & git commit -m "Demo hosting: route the API through the current Cloudflare tunnel" -- frontend/vercel.json | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'git commit failed.' }
            & git push origin main | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'git push failed.' }
        } finally { Pop-Location }
    }

    Write-Host "Waiting for $Site to reach the backend (Vercel redeploy takes 1-3 minutes)..."
    $deadline = (Get-Date).AddMinutes(8)
    do {
        $live = Test-LiveSite
        if ($live -eq 'ok') { break }
        Start-Sleep -Seconds 15
    } while ((Get-Date) -lt $deadline)
    switch ($live) {
        'ok' { Write-Host "READY: $Site is using this laptop's backend. Keep this laptop on and awake." }
        'forbidden' { Write-Host 'The site reaches the backend but is refused: ORIGIN_SECRET in Vercel is missing or different. Run "secret", update it in Vercel, then Redeploy.' }
        'old-frontend' { Write-Host 'Vercel is still serving an old build. Check the deployment in Vercel (it may have failed the localhost check).' }
        default { Write-Host "The live check answered $live. Run status for details." }
    }
}

function Write-WatchLog([string]$message) {
    $log = Join-Path $State 'watch.log'
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 256KB) { Move-Item $log "$log.old" -Force }   # bounded size
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $message"
    Add-Content -Path $log -Value $line
    Write-Host $line
}

function Test-TunnelDeleted {
    # When Cloudflare deletes a Quick Tunnel (network drop, sleep, or Cloudflare-side cleanup) cloudflared keeps
    # running and only logs "Unauthorized: Tunnel not found" while every request gets 502/530. The address cannot
    # come back; only a new tunnel helps.
    $log = Join-Path $State 'tunnel.log'
    if (-not (Test-Path $log)) { return $false }
    return [bool](Get-Content $log -Tail 4 | Select-String -SimpleMatch 'Tunnel not found')
}

function Test-TunnelHealth {
    if (-not (Test-Path $HostFile)) { return $false }
    $tunnelHost = (Get-Content $HostFile -Raw).Trim()
    return (Get-HttpStatus "https://$tunnelHost/health").Code -eq 200
}

function Test-Internet {
    # True when Cloudflare's tunnel service name resolves (cheap; no request is sent to the service itself).
    try { return [bool](Resolve-DnsName -Name 'api.trycloudflare.com' -DnsOnly -QuickTimeout -ErrorAction Stop) } catch { return $false }
}

function Watch-Demo {
    # Automatic recovery for the demo hosting. Checks every minute:
    #  - backend: process alive and local /health = 200; after 3 failed checks in a row it restarts the backend only
    #    (the tunnel and its address stay);
    #  - tunnel: process alive, not deleted by Cloudflare, and https://<tunnel>/health = 200; after 3 failed checks
    #    (or at once when the process is gone or Cloudflare deleted the tunnel) it opens a new tunnel. Only that
    #    changes the address and pushes frontend/vercel.json (one Vercel deployment). At most one new tunnel every
    #    15 minutes and 4 in 6 hours, so an internet outage cannot cause a series of deployments.
    #  - The live site is checked too, but its failure alone never restarts anything (it may be Vercel itself).
    Initialize-State
    $other = Get-SavedProcess 'watch'
    if ($other -and $other.Id -ne $PID) { Write-Host "The watchdog is already running (process $($other.Id))."; return }
    Set-Content (Join-Path $State 'watch.pid') $PID
    Write-WatchLog 'Watchdog started.'
    $backendFails = 0; $tunnelFails = 0; $liveFails = 0
    $tunnelRestarts = New-Object System.Collections.Generic.List[datetime]
    while ($true) {
        try {
            $b = Get-SavedProcess 'backend'
            if ($b -and (Get-HttpStatus "http://127.0.0.1:$Port/health").Code -eq 200) { $backendFails = 0 } else { $backendFails++ }
            if (-not $b -or $backendFails -ge 3) {
                if (-not $b -and (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)) {
                    Write-WatchLog "Port $Port is used by another program (a development backend?); not starting the demo backend."
                } else {
                    Write-WatchLog $(if ($b) { 'Backend stopped answering /health 3 times: restarting the backend only.' } else { 'Backend is not running: starting it.' })
                    Stop-Saved 'backend'; Start-Sleep -Seconds 3
                    Start-Backend
                    Write-WatchLog 'Backend is up.'
                }
                $backendFails = 0
            } else {
                $t = Get-SavedProcess 'tunnel'
                $deleted = $t -and (Test-TunnelDeleted)
                if ($t -and -not $deleted -and (Test-TunnelHealth)) { $tunnelFails = 0 } else { $tunnelFails++ }
                if (-not $t -or $deleted -or $tunnelFails -ge 3) {
                    $now = Get-Date
                    $tunnelRestarts.RemoveAll([Predicate[datetime]] { param($d) $d -lt $now.AddHours(-6) }) | Out-Null
                    $reason = if (-not $t) { 'the tunnel is not running' } elseif ($deleted) { 'Cloudflare deleted the tunnel' } else { 'the tunnel failed 3 checks' }
                    if ($tunnelRestarts.Count -and $now -lt $tunnelRestarts[$tunnelRestarts.Count - 1].AddMinutes(15)) {
                        Write-WatchLog "Tunnel problem ($reason); waiting: the last new tunnel is less than 15 minutes old."
                    } elseif ($tunnelRestarts.Count -ge 4) {
                        Write-WatchLog "Tunnel problem ($reason); 4 new tunnels in 6 hours already, not opening another. Check the internet connection, then run restart-tunnel."
                    } elseif (-not (Test-Internet)) {
                        # Typical right after signing in: Wi-Fi is not connected yet. Not counted as an attempt, so the
                        # tunnel opens as soon as the connection is up instead of after the 15-minute pause.
                        Write-WatchLog "Tunnel problem ($reason); no internet connection yet, waiting."
                    } else {
                        Write-WatchLog "Opening a new tunnel: $reason."
                        $tunnelRestarts.Add($now)
                        Stop-Saved 'tunnel'
                        Open-Tunnel
                        Write-WatchLog ('New tunnel: https://' + (Get-Content $HostFile -Raw).Trim() + '; live site check: ' + (Test-LiveSite))
                        $tunnelFails = 0; $liveFails = 0
                    }
                } else {
                    $live = Test-LiveSite
                    if ($live -eq 'ok') {
                        if ($liveFails -ge 3) { Write-WatchLog 'Live site works again.' }
                        $liveFails = 0
                    } elseif ((++$liveFails) -eq 3) {
                        Write-WatchLog "Backend and tunnel work, but the live site answers $live (Vercel deployment or ORIGIN_SECRET). Not restarting anything."
                    }
                }
            }
        } catch {
            Write-WatchLog "Recovery step failed: $($_.Exception.Message) (next try in a minute)."
        }
        Start-Sleep -Seconds 60
    }
}

function Get-StartupShortcut { Join-Path ([Environment]::GetFolderPath('Startup')) 'TrustWeave demo watchdog.lnk' }

function Start-Demo {
    Initialize-State
    if ((Get-SavedProcess 'backend') -or (Get-SavedProcess 'tunnel')) {
        Write-Host 'The demo is already running. Use stop-demo first to restart it.'; Show-Status; return
    }
    if (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue) {
        throw "Port $Port is already in use (is a development backend running?). Stop it first."
    }
    if (-not (Test-Path $Python)) { throw "Backend environment not found: $Python" }
    Start-Backend

    Open-Tunnel
}

function Stop-Demo {
    Initialize-State
    Stop-Saved 'watch'   # first, or it would start everything again
    Stop-Saved 'tunnel'
    Stop-Saved 'backend'
    Write-Host 'Demo stopped. The website stays online but sign-in and analysis are unavailable until the next start.'
}

function Show-Status {
    Initialize-State
    $b = Get-SavedProcess 'backend'; $t = Get-SavedProcess 'tunnel'; $w = Get-SavedProcess 'watch'
    Write-Host ('Watchdog: ' + $(if ($w) { "running (process $($w.Id)), log .demo-tunnel\watch.log" } else { 'not running (automatic recovery is off)' }))
    Write-Host ('Backend : ' + $(if ($b) { "running (process $($b.Id))" } else { 'stopped' }))
    Write-Host ('Tunnel  : ' + $(if ($t) { "running (process $($t.Id))" } else { 'stopped' }))
    if (Test-Path $HostFile) { Write-Host ('Address : https://' + (Get-Content $HostFile -Raw).Trim()) }
    if ($b) { Write-Host ('Local   : /health -> ' + (Get-HttpStatus "http://127.0.0.1:$Port/health").Code) }
    $live = Test-LiveSite
    Write-Host ('Live    : ' + $live)
    if ($t -and (Test-TunnelDeleted)) { Write-Host 'Cloudflare deleted this Quick Tunnel (cloudflared keeps running but serves nothing). Run restart-tunnel.' }
    elseif ($live -eq 'http-530' -or $live -eq 'http-502') { Write-Host 'Cloudflare cannot reach the tunnel. Run restart-tunnel.' }
}

switch ($Command) {
    'start' { Start-Demo }
    'stop' { Stop-Demo }
    'status' { Show-Status }
    'restart-tunnel' {
        # A Quick Tunnel is deleted by Cloudflare after a network drop ("Tunnel not found", site answers 530) and
        # its address cannot come back. This opens a new one and keeps the backend running.
        Initialize-State
        if (-not (Get-SavedProcess 'backend')) { throw 'The backend is not running. Use start-demo instead.' }
        Stop-Saved 'tunnel'
        Open-Tunnel
    }
    'restart-backend' {
        # Restarts only the backend (frees model memory, applies code changes); the tunnel and its address stay.
        Initialize-State
        Stop-Saved 'backend'
        Start-Sleep -Seconds 3
        Start-Backend
        Show-Status
    }
    'watch' { Watch-Demo }
    'install-autostart' {
        # One shortcut in this user's Startup folder (no scheduled task, no administrator rights, nothing else changed).
        $lnk = Get-StartupShortcut
        $shell = New-Object -ComObject WScript.Shell
        $s = $shell.CreateShortcut($lnk)
        $s.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
        $s.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" watch"
        $s.WorkingDirectory = $Root
        $s.WindowStyle = 7
        $s.Save()
        Write-Host "Created $lnk. The watchdog starts hidden when you sign in to Windows. Remove it with remove-autostart."
    }
    'remove-autostart' {
        $lnk = Get-StartupShortcut
        if (Test-Path $lnk) { Remove-Item $lnk; Write-Host "Removed $lnk." } else { Write-Host 'No autostart shortcut was installed.' }
    }
    'secret' {
        $secret = Get-Secret
        Set-Clipboard -Value $secret
        Write-Host "ORIGIN_SECRET copied to the clipboard ($($secret.Length) characters). In Vercel: project trust-weave >"
        Write-Host 'Settings > Environment Variables > Add: Key ORIGIN_SECRET, paste the value, environment Production, Save.'
        Write-Host 'Never put it in GitHub, in a VITE_ variable or in chat.'
    }
}
