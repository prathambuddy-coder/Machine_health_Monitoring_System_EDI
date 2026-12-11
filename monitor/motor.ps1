param(
    [ValidateSet('F', 'S', 'start', 'stop')]
    [string]$Action = 'F',
    [string]$ComPort = ''
)
$ErrorActionPreference = 'Stop'

$cmd = if ($Action -in @('F', 'start')) { 'F' } else { 'S' }

if (-not $ComPort) {
    $dev = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match 'CP210x.*\((COM\d+)\)' -or $_.Name -match 'USB.*UART.*\((COM\d+)\)' } |
        Select-Object -First 1
    if ($dev -and $dev.Name -match '\((COM\d+)\)') {
        $ComPort = $Matches[1]
    }
}

if (-not $ComPort) {
    Write-Host '[Motor] ESP32 USB serial port not found (skipping serial command).'
    exit 0
}

Write-Host "[Motor] Sending '$cmd' to ESP32 on $ComPort..."
$port = New-Object System.IO.Ports.SerialPort $ComPort, 115200, None, 8, One
$port.ReadTimeout = 400
$port.DtrEnable = $false
$port.RtsEnable = $false
try {
    $port.Open()
    Start-Sleep -Milliseconds 200
    $port.WriteLine($cmd)
    $deadline = (Get-Date).AddSeconds(2.5)
    while ((Get-Date) -lt $deadline) {
        try {
            $line = $port.ReadLine()
            if ($line -match 'Motor command accepted') {
                Write-Host "[Motor] $line"
                break
            }
        } catch {}
    }
} finally {
    if ($port.IsOpen) { $port.Close() }
}
