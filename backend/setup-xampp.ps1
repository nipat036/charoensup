param(
    [string]$MysqlExe = "",
    [string]$DatabaseUser = "root",
    [string]$DatabasePassword = ""
)

$ErrorActionPreference = "Stop"

$backendDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$schemaPath = Join-Path $backendDir "schema.sql"

if (-not $MysqlExe) {
    $candidates = @(
        "C:\xampp\mysql\bin\mysql.exe",
        "C:\xampp\mysql\bin\mariadb.exe",
        "C:\xamppp\mysql\bin\mysql.exe",
        "C:\xamppp\mysql\bin\mariadb.exe",
        "D:\xampp\mysql\bin\mysql.exe",
        "D:\xampp\mysql\bin\mariadb.exe"
    )
    $MysqlExe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

if (-not $MysqlExe) {
    throw "mysql.exe/mariadb.exe was not found. Install XAMPP or specify -MysqlExe."
}

$passwordArgs = @()
if ($DatabasePassword) {
    $passwordArgs = @("-p$DatabasePassword")
}

$tcp = Test-NetConnection 127.0.0.1 -Port 3306 -InformationLevel Quiet
if (-not $tcp) {
    throw "MySQL is not listening at 127.0.0.1:3306. Start MySQL in the XAMPP Control Panel."
}

Get-Content -LiteralPath $schemaPath -Raw |
    & $MysqlExe "-h127.0.0.1" "-P3306" "-u$DatabaseUser" @passwordArgs

if ($LASTEXITCODE -ne 0) {
    throw "schema.sql import failed (exit code $LASTEXITCODE)"
}

Write-Host "Created or verified the charoensup database and all tables."
