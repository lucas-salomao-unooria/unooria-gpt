<#
.SYNOPSIS
    Inicializa o Backend (FastAPI + Claude Agent SDK) e o Frontend (Next.js) do Gerador de Missões.
.DESCRIPTION
    Remove chaves de API pagas por token do ambiente para garantir autenticação exclusiva
    via assinatura (subscription) do Claude Code CLI, inicia o servidor FastAPI na porta 8000
    e o servidor Next.js na porta 3000.
#>

[CmdletBinding()]
param(
    [switch]$SeparateWindows
)

$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $RootDir "backend"
$FrontendDir = Join-Path $RootDir "frontend"

Write-Host "=== Unooria GPT (PostgreSQL + Claude Agent SDK) ===" -ForegroundColor Cyan

# Garante uso exclusivo da assinatura Claude (sem API key)
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue

# Verifica/inicia PostgreSQL no Docker Desktop se disponível
if (Get-Command "docker" -ErrorAction SilentlyContinue) {
    $pgExists = docker ps -a --filter "name=^postgres-unooria$" --format "{{.Names}}" 2>$null
    if (-not $pgExists) {
        Write-Host "[Postgres] Criando container postgres-unooria na porta 5433..." -ForegroundColor Yellow
        docker run -d --name postgres-unooria --restart unless-stopped `
            -e POSTGRES_USER=unooria -e POSTGRES_PASSWORD=unooria_dev_password -e POSTGRES_DB=unooria_gpt `
            -p 127.0.0.1:5433:5432 -v unooria_pgdata:/var/lib/postgresql/data postgres:17-alpine | Out-Null
    } else {
        $pgRunning = docker ps --filter "name=^postgres-unooria$" --format "{{.Names}}" 2>$null
        if (-not $pgRunning) {
            Write-Host "[Postgres] Iniciando container postgres-unooria..." -ForegroundColor Yellow
            docker start postgres-unooria | Out-Null
        }
    }
}

# Verifica ferramentas necessárias
foreach ($cmd in @("uv", "node", "npm")) {
    if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) {
        Write-Error "Ferramenta obrigatória não encontrada no PATH: $cmd"
        exit 1
    }
}

$ClaudeCmd = Get-Command "claude" -ErrorAction SilentlyContinue
if (-not $ClaudeCmd -and -not (Test-Path "$env:USERPROFILE\.local\bin\claude.exe")) {
    Write-Warning "Claude Code CLI não encontrado no PATH padrão. Verifique se 'claude' está instalado."
}

if (-not (Test-Path (Join-Path $BackendDir ".venv"))) {
    Write-Host "[Backend] Sincronizando dependências Python via uv..." -ForegroundColor Yellow
    Push-Location $BackendDir
    try {
        uv sync
    }
    finally {
        Pop-Location
    }
}

if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
    Write-Host "[Frontend] Instalando dependências Node.js via npm..." -ForegroundColor Yellow
    Push-Location $FrontendDir
    try {
        npm install
    }
    finally {
        Pop-Location
    }
}

if ($SeparateWindows) {
    Write-Host "Iniciando Backend (http://localhost:8000) e Frontend (http://localhost:3000) em janelas separadas..." -ForegroundColor Green
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue; Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue; Set-Location '$BackendDir'; uv run uvicorn app.main:app --host 127.0.0.1 --port 8000"
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "Set-Location '$FrontendDir'; npm run dev -- --port 3000"
    exit 0
}

$BackendProc = $null
$FrontendProc = $null

try {
    Write-Host "[1/2] Iniciando Backend FastAPI em http://127.0.0.1:8000 ..." -ForegroundColor Green
    $BackendProc = Start-Process -FilePath "uv" `
        -ArgumentList "run", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000" `
        -WorkingDirectory $BackendDir `
        -NoNewWindow `
        -PassThru

    Write-Host "[2/2] Iniciando Frontend Next.js em http://localhost:3000 ..." -ForegroundColor Green
    $NpmExe = (Get-Command "npm.cmd" -ErrorAction SilentlyContinue).Source
    if (-not $NpmExe) { $NpmExe = "npm" }

    $FrontendProc = Start-Process -FilePath $NpmExe `
        -ArgumentList "run", "dev", "--", "--port", "3000" `
        -WorkingDirectory $FrontendDir `
        -NoNewWindow `
        -PassThru

    Write-Host ""
    Write-Host "Sistema em execução!" -ForegroundColor Cyan
    Write-Host "  - Interface Web (Gemini UI): http://localhost:3000" -ForegroundColor White
    Write-Host "  - API Backend (FastAPI):     http://127.0.0.1:8000/docs" -ForegroundColor White
    Write-Host ""
    Write-Host "Pressione Ctrl+C para encerrar ambos os servidores." -ForegroundColor DarkGray

    while ($true) {
        if ($BackendProc.HasExited) {
            Write-Warning "O processo do Backend foi encerrado (código $($BackendProc.ExitCode))."
            break
        }
        if ($FrontendProc.HasExited) {
            Write-Warning "O processo do Frontend foi encerrado (código $($FrontendProc.ExitCode))."
            break
        }
        Start-Sleep -Seconds 1
    }
}
finally {
    Write-Host ""
    Write-Host "Encerrando servidores..." -ForegroundColor Yellow
    if ($FrontendProc -and -not $FrontendProc.HasExited) {
        Stop-Process -Id $FrontendProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($BackendProc -and -not $BackendProc.HasExited) {
        Stop-Process -Id $BackendProc.Id -Force -ErrorAction SilentlyContinue
    }
    Write-Host "Servidores encerrados." -ForegroundColor Green
}
