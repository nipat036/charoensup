$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = Join-Path $root "backend"

$mysqlPort = Test-NetConnection 127.0.0.1 -Port 3306 -InformationLevel Quiet
if (-not $mysqlPort) {
    throw "MySQL is not running. Start MySQL in XAMPP, then run this script again."
}

$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "3306"
$env:DB_NAME = "charoensup"
$env:DB_USER = "root"
$env:DB_PASSWORD = ""

if (-not $env:ADMIN_USERNAME) {
    $env:ADMIN_USERNAME = "admin"
}
if (-not $env:ADMIN_PASSWORD) {
    $secureAdminPassword = Read-Host "Admin password" -AsSecureString
    $env:ADMIN_PASSWORD = [Net.NetworkCredential]::new("", $secureAdminPassword).Password
}
if (-not $env:SESSION_SECRET) {
    $bytes = New-Object byte[] 48
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $env:SESSION_SECRET = [Convert]::ToBase64String($bytes)
}

Set-Location $backend
python -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
