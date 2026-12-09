[CmdletBinding()]
param(
    [ValidateSet('local', 'production')]
    [string]$Mode = 'local',
    [switch]$ConsoleSms
)

$ErrorActionPreference = 'Stop'

$serverRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $serverRoot

# 本机部署可复制 .env.example 为 .env；显式传入的环境变量优先。
$kaimailaEnvFile = Join-Path $serverRoot '.env'
if (Test-Path -LiteralPath $kaimailaEnvFile) {
    foreach ($kaimailaLine in Get-Content -LiteralPath $kaimailaEnvFile) {
        $kaimailaTrimmed = $kaimailaLine.Trim()
        if (-not $kaimailaTrimmed -or $kaimailaTrimmed.StartsWith('#')) { continue }
        $kaimailaPair = $kaimailaTrimmed.Split('=', 2)
        if ($kaimailaPair.Length -ne 2) { continue }
        $kaimailaKey = $kaimailaPair[0].Trim()
        $kaimailaValue = $kaimailaPair[1].Trim()
        if ($kaimailaKey -and -not [Environment]::GetEnvironmentVariable($kaimailaKey)) {
            [Environment]::SetEnvironmentVariable($kaimailaKey, $kaimailaValue, 'Process')
        }
    }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw '未找到 Node.js，请先安装 Node.js 18+。'
}

if (-not $env:PORT) { $env:PORT = '3000' }
if (-not $env:HOST) { $env:HOST = '0.0.0.0' }
if (-not $env:KM_DATA_FILE) { $env:KM_DATA_FILE = './data/store.json' }
if (-not $env:KM_CLOUD) { $env:KM_CLOUD = '0' }
if ($Mode -eq 'production') { $env:KM_PRODUCTION = '1' }
else { $env:KM_PRODUCTION = '0' }
if (-not $env:KM_STRICT_UID) { $env:KM_STRICT_UID = '1' }
if (-not $env:KM_TEST_ECONOMY) { $env:KM_TEST_ECONOMY = '0' }
# 生产模式禁止继续使用本机 JSON；真正数据库适配器接入后由部署环境注入。
if (-not $env:KM_PERSISTENCE_ADAPTER) { $env:KM_PERSISTENCE_ADAPTER = 'local_json' }

function New-LocalSecret([int]$Bytes = 32) {
    $buffer = New-Object byte[] $Bytes
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($buffer)
    } finally {
        $rng.Dispose()
    }
    return (([BitConverter]::ToString($buffer) -replace '-', '').ToLowerInvariant())
}

function Get-OrCreateLocalSecret([string]$Path) {
    if (Test-Path -LiteralPath $Path) {
        $existing = (Get-Content -LiteralPath $Path -Raw).Trim()
        if ($existing.Length -ge 24 -and $existing -notmatch 'replace-with|请替换|随机字符串') {
            return $existing
        }
    }
    $created = New-LocalSecret
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Path) | Out-Null
    [IO.File]::WriteAllText($Path, $created + [Environment]::NewLine, [Text.Encoding]::UTF8)
    return $created
}

$kaimailaProduction = $Mode -eq 'production'
if (-not $env:KM_IDENTITY_PEPPER -or $env:KM_IDENTITY_PEPPER.Length -lt 16 -or $env:KM_IDENTITY_PEPPER -match 'replace-with|请替换|随机字符串') {
    if ($kaimailaProduction) {
        throw '未配置 KM_IDENTITY_PEPPER。请设置一个至少 16 位的随机服务端密钥；它绝不能进入 APK。'
    }
    $env:KM_IDENTITY_PEPPER = Get-OrCreateLocalSecret (Join-Path $serverRoot 'data\.local-identity-pepper')
    Write-Host '本机模式：使用 server/data/.local-identity-pepper，重启后保持登录身份。'
}
if (-not $env:KM_ORG_ID) { $env:KM_ORG_ID = 'kaimaila' }
$kaimailaAdminTokenInvalid = -not $env:KM_ADMIN_TOKEN -or $env:KM_ADMIN_TOKEN.Length -lt 24 -or $env:KM_ADMIN_TOKEN -match 'replace-with|请替换|随机字符串'
if (-not $env:KM_ADMIN_PRINCIPALS -and $kaimailaAdminTokenInvalid) {
    if ($kaimailaProduction) {
        throw '未配置 KM_ADMIN_TOKEN 或 KM_ADMIN_PRINCIPALS。真人管理后台默认拒绝未认证请求。'
    }
    $env:KM_ADMIN_TOKEN = Get-OrCreateLocalSecret (Join-Path $serverRoot 'data\.local-admin-token')
    Write-Host '本机模式后台令牌已写入 server/data/.local-admin-token；不会打印到启动日志。'
}
if ($env:KM_ADMIN_TOKEN -and ($env:KM_ADMIN_TOKEN.Length -lt 24 -or $env:KM_ADMIN_TOKEN -match 'replace-with|请替换|随机字符串')) {
    throw 'KM_ADMIN_TOKEN 过短或仍是占位符，请换成至少 24 位随机令牌。'
}
if ($env:KM_ADMIN_PRINCIPALS) {
    try {
        $kaimailaPrincipals = @($env:KM_ADMIN_PRINCIPALS | ConvertFrom-Json)
        if ($kaimailaPrincipals.Count -eq 0) { throw '管理员角色列表为空' }
        foreach ($kaimailaPrincipal in $kaimailaPrincipals) {
            $kaimailaToken = [string]$kaimailaPrincipal.token
            if ($kaimailaToken.Length -lt 24 -or $kaimailaToken -match 'replace-with|请替换|随机字符串') {
                throw '管理员角色令牌过短或仍是占位符'
            }
        }
    } catch {
        throw 'KM_ADMIN_PRINCIPALS 无效：每个角色都必须配置至少 24 位随机 token。'
    }
}
if ($ConsoleSms) {
    if ($kaimailaProduction) { throw '生产模式禁止 console 短信；请使用合规短信供应商。' }
    $env:KM_SMS_MODE = 'console'
    $env:KM_SMS_DEV_MODE = '1'
}
if ($kaimailaProduction -and ($env:KM_SMS_MODE -eq 'console' -or $env:KM_SMS_DEV_MODE -eq '1')) {
    throw '生产模式禁止 console 短信和开发验证码；请配置合规短信供应商，或显式关闭生产模式。'
}

$kaimailaPreflightMode = if ($kaimailaProduction) { '--production' } else { '--local' }
node preflight.js $kaimailaPreflightMode
if ($LASTEXITCODE -ne 0) {
    throw "上线前检查未通过（$kaimailaPreflightMode）。本机开发可设置 KM_PRODUCTION=0；生产发布前必须补齐失败项。"
}

# PostgreSQL 生产候选必须再通过真实数据库演练；不自动执行 schema，
# 也不允许只靠 KM_PG_SCHEMA_READY/KM_PG_APPLICATION_ATOMIC_FLOWS 伪装就绪。
if ($kaimailaProduction -and $env:KM_PERSISTENCE_ADAPTER -in @('postgres', 'postgresql')) {
    node postgres_rehearsal.js
    if ($LASTEXITCODE -ne 0) {
        throw 'PostgreSQL 真实演练未通过，拒绝启动生产服务。请先完成 schema、主库、事务、幂等和锁演练。'
    }
}

Write-Host "开麦啦本机服务端启动中：$($env:HOST):$($env:PORT)"
Write-Host "数据快照：$($env:KM_DATA_FILE)"
Write-Host "安全日志：$serverRoot\data\security-events.jsonl"
node server.js
