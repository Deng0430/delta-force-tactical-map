param([switch]$OpenBrowser)

$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$viteEntry = Join-Path $projectRoot 'node_modules\vite\bin\vite.js'

try {
    $nodeCommand = Get-Command node -ErrorAction Stop
    if (-not (Test-Path -LiteralPath $viteEntry -PathType Leaf)) {
        throw '缺少前端依赖。请在本目录执行 npm install，再重新启动。'
    }
    Set-Location -LiteralPath $projectRoot
    Write-Host '三角洲战术地图（2D + 3D）' -ForegroundColor Cyan
    Write-Host '自动选择可用端口，访问地址以下方 Local 显示为准。'
    Write-Host '保持此窗口打开；按 Ctrl+C 可停止服务。'
    $viteArguments = @($viteEntry, '--host', '127.0.0.1', '--port', '5174')
    if ($OpenBrowser) { $viteArguments += '--open' }
    & $nodeCommand.Source @viteArguments
    exit $LASTEXITCODE
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
