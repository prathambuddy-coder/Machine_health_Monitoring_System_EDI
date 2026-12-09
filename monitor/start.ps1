param([int]$Port=8765,[int]$VonPort=8766,[string]$BindHost='127.0.0.1',[string]$DeviceKey='',[switch]$NoZen)
$ErrorActionPreference='Stop'
$projectRoot=Split-Path -Parent $PSScriptRoot
$runtime=Join-Path $projectRoot '.venv/Scripts/python.exe'
Push-Location $projectRoot
$modelHost=$null
$zenBridge=$null
try {
    if (!(Test-Path 'monitor/frontend/dist/index.html')) {
        npm.cmd ci --prefix monitor/frontend
        if ($LASTEXITCODE) { throw 'Frontend dependency installation failed' }
        npm.cmd run build --prefix monitor/frontend
        if ($LASTEXITCODE) { throw 'Dashboard build failed' }
    }
    if (!$env:VON_BASE_URL) {
        $checkpoint=Get-ChildItem 'monitor/data/hf/hub/models--wfzyx--von/snapshots' -Directory -ErrorAction SilentlyContinue |
            Where-Object { (Test-Path (Join-Path $_.FullName 'option_marker.pt')) -and (Test-Path (Join-Path $_.FullName 'model.safetensors')) -and (Test-Path (Join-Path $_.FullName 'config.json')) } | Select-Object -First 1
            
        if ($checkpoint) {
            $env:VON_CHECKPOINT_DIR=$checkpoint.FullName
            $env:VON_DEVICE='cpu'
            $env:OMP_NUM_THREADS='4'
            $modelHost=Start-Process -FilePath $runtime -ArgumentList '-m','uvicorn','von.server:app','--host','127.0.0.1','--port',$VonPort -PassThru -WindowStyle Hidden
            $env:VON_BASE_URL="http://127.0.0.1:$VonPort"
        }
    }
    if ($DeviceKey) {
        $env:DEVICE_API_KEY=$DeviceKey
    }
    if (!$NoZen -and (Test-Path 'monitor/frontend/zen-bridge.mjs')) {
        $env:RELAY_URL="http://127.0.0.1:$Port"
        $zenBridge=Start-Process -FilePath 'node' -ArgumentList 'monitor/frontend/zen-bridge.mjs','--headless' -PassThru -WindowStyle Hidden
    }
    & $runtime -m uvicorn monitor.app:app --host $BindHost --port $Port
} finally {
    if ($zenBridge -and !$zenBridge.HasExited) { Stop-Process -Id $zenBridge.Id }
    if ($modelHost -and !$modelHost.HasExited) { Stop-Process -Id $modelHost.Id }
    Pop-Location
}

