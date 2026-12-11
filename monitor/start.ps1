param(
    [int]$Port = 8765,
    [int]$VonPort = 8766,
    [string]$BindHost = '127.0.0.1',
    [string]$DeviceKey = '',
    [switch]$FreshSession,
    [switch]$NoZen,
    [switch]$StartMotor,
    [switch]$OpenBrowser
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $projectRoot '.venv/Scripts/python.exe'
Push-Location $projectRoot
$modelHost = $null
$zenBridge = $null
try {
    if ($FreshSession) {
        if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port) {
            throw "Port $Port is already in use. Close the running monitor before starting a fresh session."
        }
        $sessionDir = Join-Path $PSScriptRoot ("data/run-" + [guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $sessionDir | Out-Null
        $env:MONITOR_DATA = $sessionDir
        $env:DATABASE_URL = 'sqlite:///' + (Join-Path $sessionDir 'monitor.sqlite').Replace('\', '/')
        $env:MONITOR_SKIP_DEMO_SEED = '1'
        $env:RELAY_ZEN_KEY_FILE = Join-Path $sessionDir 'zen-bridge.key'
        [IO.File]::WriteAllText($env:RELAY_ZEN_KEY_FILE, [guid]::NewGuid().ToString('N'))
    }
    if (!(Test-Path 'monitor/frontend/dist/index.html')) {
        npm.cmd ci --prefix monitor/frontend
        if ($LASTEXITCODE) { throw 'Frontend dependency installation failed' }
        npm.cmd run build --prefix monitor/frontend
        if ($LASTEXITCODE) { throw 'Dashboard build failed' }
    }
    if (!$env:VON_BASE_URL) {
        $checkpoint = Get-ChildItem 'monitor/data/hf/hub/models--wfzyx--von/snapshots' -Directory -ErrorAction SilentlyContinue |
            Where-Object { (Test-Path (Join-Path $_.FullName 'option_marker.pt')) -and (Test-Path (Join-Path $_.FullName 'model.safetensors')) -and (Test-Path (Join-Path $_.FullName 'config.json')) } | Select-Object -First 1
        if ($checkpoint) {
            $env:VON_CHECKPOINT_DIR = $checkpoint.FullName
            $env:VON_DEVICE = 'cpu'
            $env:OMP_NUM_THREADS = '4'
            $modelHost = Start-Process -FilePath $runtime -ArgumentList '-m', 'uvicorn', 'von.server:app', '--host', '127.0.0.1', '--port', $VonPort -PassThru -WindowStyle Hidden
            $env:VON_BASE_URL = "http://127.0.0.1:$VonPort"
        }
    }
    if (!$DeviceKey -and !$env:DEVICE_API_KEY -and (Test-Path 'monitor/firmware/secrets.h')) {
        $match = Select-String -Path 'monitor/firmware/secrets.h' -Pattern '^\s*#define\s+DEVICE_API_KEY\s+"([^"]+)"' | Select-Object -First 1
        if ($match) { $DeviceKey = $match.Matches[0].Groups[1].Value }
    }
    if ($DeviceKey) {
        $env:DEVICE_API_KEY = $DeviceKey
    }
    if (!$NoZen -and (Test-Path 'monitor/frontend/zen-bridge.mjs')) {
        $env:RELAY_URL = "http://127.0.0.1:$Port"
        $zenBridge = Start-Process -FilePath 'node' -ArgumentList 'monitor/frontend/zen-bridge.mjs', '--headless' -PassThru -WindowStyle Hidden
    }
    if ($StartMotor -and (Test-Path 'monitor/motor.ps1')) {
        & powershell -NoProfile -ExecutionPolicy Bypass -File 'monitor/motor.ps1' -Action F
    }
    if ($OpenBrowser) {
        Start-Job -ScriptBlock {
            param($url)
            for ($i = 0; $i -lt 30; $i++) {
                Start-Sleep -Milliseconds 500
                try {
                    Invoke-RestMethod "$url/api/system/status" -TimeoutSec 2 | Out-Null
                    Start-Process $url
                    return
                } catch {}
            }
        } -ArgumentList "http://127.0.0.1:$Port" | Out-Null
    }
    & $runtime -m uvicorn monitor.app:app --host $BindHost --port $Port
} finally {
    if ($zenBridge -and !$zenBridge.HasExited) { Stop-Process -Id $zenBridge.Id }
    if ($modelHost -and !$modelHost.HasExited) { Stop-Process -Id $modelHost.Id }
    Pop-Location
}
