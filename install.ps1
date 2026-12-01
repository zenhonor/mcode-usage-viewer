<#
.SYNOPSIS
    Install or update the mcode-usage-viewer plugin for MiniMax Code desktop.

.DESCRIPTION
    Copies the plugin package (plugin/) into ~/.minimax/plugins/mcode-usage-viewer.
    When this script sits inside a checkout, that local plugin/ directory is used;
    otherwise the repository is shallow-cloned into a temporary directory.
    Re-running it overwrites same-named files, which is how updates are applied.

.PARAMETER Source
    Plugin package root (a directory containing .minimax-plugin\plugin.json).

.PARAMETER Destination
    Install target. Defaults to $env:USERPROFILE\.minimax\plugins\mcode-usage-viewer.

.PARAMETER RepoUrl
    Repository cloned when no local package is available.

.PARAMETER Branch
    Branch cloned. Defaults to main.

.EXAMPLE
    irm https://raw.githubusercontent.com/zenhonor/mcode-usage-viewer/main/install.ps1 | iex

.EXAMPLE
    .\install.ps1 -Destination 'D:\mcode-plugins\mcode-usage-viewer'
#>
[CmdletBinding()]
param(
    [string]$Source,
    [string]$Destination,
    [string]$RepoUrl = 'https://github.com/zenhonor/mcode-usage-viewer.git',
    [string]$Branch = 'main'
)

$ErrorActionPreference = 'Stop'
$pluginId = 'mcode-usage-viewer'

function Test-PluginRoot {
    param([string]$Path)
    if (-not $Path) { return $false }
    return (Test-Path -LiteralPath (Join-Path $Path '.minimax-plugin\plugin.json') -PathType Leaf)
}

function Copy-PluginTree {
    param([string]$From, [string]$To)
    if (-not (Test-Path -LiteralPath $To)) {
        New-Item -ItemType Directory -Force -Path $To | Out-Null
    }
    $copied = 0
    foreach ($file in (Get-ChildItem -LiteralPath $From -Recurse -File)) {
        $rel = $file.FullName.Substring($From.Length) -replace '^[\\/]+', ''
        $relUnix = $rel -replace '\\', '/'
        # .minimax-plugin/types is a cache produced by development previews
        if ($relUnix -eq '.minimax-plugin/types' -or $relUnix -like '.minimax-plugin/types/*') { continue }
        # never carry a marker from the source tree; this install writes its own
        if ($relUnix -eq '.minimax-plugin/install.json') { continue }
        $target = Join-Path $To $rel
        $targetDir = Split-Path -Parent $target
        if (-not (Test-Path -LiteralPath $targetDir)) {
            New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
        }
        Copy-Item -LiteralPath $file.FullName -Destination $target -Force
        $copied++
    }
    return $copied
}

if (-not $Destination) {
    $Destination = Join-Path $env:USERPROFILE ".minimax\plugins\$pluginId"
}

$tempRoot = $null
$sourceDir = $null
try {
    if ($Source) {
        if (-not (Test-PluginRoot $Source)) {
            throw "SourcePath is not a plugin package root (.minimax-plugin\plugin.json missing): $Source"
        }
        $sourceDir = (Resolve-Path -LiteralPath $Source).Path
    }
    elseif ($PSScriptRoot -and (Test-PluginRoot (Join-Path $PSScriptRoot 'plugin'))) {
        $sourceDir = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'plugin')).Path
    }
    else {
        if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
            throw 'git is required to clone the repository; alternatively download the repository archive and copy plugin/ yourself.'
        }
        $tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("mcode-usage-viewer-" + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
        $repoPath = Join-Path $tempRoot 'repo'
        Write-Host "-> cloning $RepoUrl ($Branch)"
        $log = Join-Path $tempRoot 'clone.log'
        $proc = Start-Process -FilePath 'git' -NoNewWindow -Wait -PassThru `
            -ArgumentList @('clone', '--depth', '1', '--branch', $Branch, $RepoUrl, $repoPath) `
            -RedirectStandardOutput $log -RedirectStandardError "$log.err"
        if ($proc.ExitCode -ne 0) {
            throw "git clone failed (exit $($proc.ExitCode)); check git and network access to GitHub."
        }
        $sourceDir = Join-Path $repoPath 'plugin'
        if (-not (Test-PluginRoot $sourceDir)) {
            throw 'the clone has no plugin/ package.'
        }
    }

    Write-Host "-> source:      $sourceDir"
    Write-Host "-> destination: $Destination"

    $count = Copy-PluginTree -From $sourceDir -To $Destination

    if (-not (Test-Path -LiteralPath (Join-Path $Destination '.minimax-plugin\plugin.json') -PathType Leaf)) {
        throw "install incomplete, $Destination\.minimax-plugin\plugin.json is missing."
    }

    # Marker for the in-app updater: this copy was placed by the install script,
    # so updates are allowed to replace it. UTF-8 without BOM.
    $markerDir = Join-Path $Destination '.minimax-plugin'
    New-Item -ItemType Directory -Force -Path $markerDir | Out-Null
    $marker = Join-Path $markerDir 'install.json'
    $markerJson = @{
        schemaVersion = 1
        installedAt   = (Get-Date).ToUniversalTime().ToString('o')
        source        = 'install.ps1'
    } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($marker, $markerJson, (New-Object System.Text.UTF8Encoding($false)))

    $nodeState = 'not found (Node.js >= 22.5 is required)'
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $nodeVersion = ((& node --version) -join '').Trim()
        $nodeState = $nodeVersion
        $digits = $nodeVersion.TrimStart('v')
        if ($digits -match '^(\d+)\.(\d+)') {
            $major = [int]$Matches[1]
            $minor = [int]$Matches[2]
            if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 5)) {
                $nodeState = "$nodeVersion  (too old, upgrade to >= 22.5)"
            }
        }
    }

    Write-Host "-> files:       $count"
    Write-Host "-> node:        $nodeState"
    Write-Host ''
    Write-Host 'Done. Reopen a local session in MiniMax Code to see the status band.'
    Write-Host 'If the plugin does not show up, restart the desktop app.'
}
finally {
    if ($tempRoot -and (Test-Path -LiteralPath $tempRoot)) {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
