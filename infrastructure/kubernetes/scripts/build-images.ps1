<#
.SYNOPSIS
  Builds SignalStack backend and frontend images for local Kubernetes and loads them into Minikube.

.PARAMETER Tag
  Image tag to build and load (default: "k8s"). Use e.g. -Tag "v2" when testing rolling updates.

.PARAMETER SkipMinikubeLoad
  Build Docker images locally without calling `minikube image load`.
#>
[CmdletBinding()]
param(
  [string]$Tag = "k8s",
  [switch]$SkipMinikubeLoad
)

$ErrorActionPreference = "Stop"

function Require-Command {
  param([string]$Name, [string]$InstallHint)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Required tool '$Name' was not found on PATH. $InstallHint"
  }
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"

Require-Command -Name "docker" -InstallHint "Install and start Docker Desktop first."

$prevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Continue"
docker info 2>$null 1>$null
$dockerExit = $LASTEXITCODE
$ErrorActionPreference = $prevErrorAction
if ($dockerExit -ne 0) {
  throw "Docker daemon is not reachable. Start Docker Desktop before running this script."
}

$BackendImage = "signalstack-backend:$Tag"
$FrontendImage = "signalstack-frontend:$Tag"

function Invoke-DockerBuild {
  param(
    [string[]]$BuildArgs,
    [string]$Label
  )

  Write-Host "==> Building $Label..." -ForegroundColor Cyan
  $prevErrorAction = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  docker build @BuildArgs
  $exitCode = $LASTEXITCODE
  $ErrorActionPreference = $prevErrorAction

  if ($exitCode -ne 0) {
    Write-Host "BuildKit failed for $Label; retrying with DOCKER_BUILDKIT=0 (Windows OneDrive compatibility)..." -ForegroundColor Yellow
    $prevBk = $env:DOCKER_BUILDKIT
    $env:DOCKER_BUILDKIT = "0"
    try {
      docker build @BuildArgs
      $exitCode = $LASTEXITCODE
    } finally {
      if ($null -eq $prevBk) { Remove-Item Env:DOCKER_BUILDKIT -ErrorAction SilentlyContinue }
      else { $env:DOCKER_BUILDKIT = $prevBk }
    }
  }

  if ($exitCode -ne 0) {
    throw "Docker build failed for $Label."
  }
}

Invoke-DockerBuild -Label "backend image: $BackendImage" -BuildArgs @("-t", $BackendImage, $BackendDir)
Invoke-DockerBuild -Label "frontend image for Kubernetes reverse-proxy mode: $FrontendImage" -BuildArgs @(
  "--build-arg", "VITE_API_BASE_URL=/",
  "--build-arg", "VITE_SOCKET_URL=/",
  "-t", $FrontendImage,
  $FrontendDir
)

if ($SkipMinikubeLoad) {
  Write-Host "Skipping Minikube image load (-SkipMinikubeLoad set)." -ForegroundColor Yellow
  exit 0
}

$MinikubeCmd = "minikube"
if (-not (Get-Command $MinikubeCmd -ErrorAction SilentlyContinue)) {
  foreach ($candidate in @(
    "C:\Program Files\Kubernetes\Minikube\minikube.exe",
    "C:\minikube\minikube.exe"
  )) {
    if (Test-Path $candidate) {
      $MinikubeCmd = $candidate
      break
    }
  }
}
Require-Command -Name $MinikubeCmd -InstallHint "Install Minikube (e.g. winget install Kubernetes.minikube) and start it with: minikube start --driver=docker --cpus=2 --memory=2560mb"

$minikubeRunning = $false
$prevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$hostState = & $MinikubeCmd status --format='{{.Host}}' 2>$null
$minikubeExit = $LASTEXITCODE
$ErrorActionPreference = $prevErrorAction
if ($minikubeExit -eq 0 -and $hostState -eq "Running") {
  $minikubeRunning = $true
}

if (-not $minikubeRunning) {
  throw "Minikube cluster is not running. Start it first: minikube start --driver=docker --cpus=2 --memory=2560mb"
}

Write-Host "==> Loading $BackendImage into Minikube..." -ForegroundColor Cyan
& $MinikubeCmd image load $BackendImage
if ($LASTEXITCODE -ne 0) { throw "Failed to load $BackendImage into Minikube." }

Write-Host "==> Loading $FrontendImage into Minikube..." -ForegroundColor Cyan
& $MinikubeCmd image load $FrontendImage
if ($LASTEXITCODE -ne 0) { throw "Failed to load $FrontendImage into Minikube." }

# Load mongo:8 from the host Docker cache if available so offline/slow pulls don't stall StatefulSet startup.
$prevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Continue"
docker image inspect mongo:8 2>$null 1>$null
$mongoInspectExit = $LASTEXITCODE
$ErrorActionPreference = $prevErrorAction
if ($mongoInspectExit -eq 0) {
  Write-Host "==> Loading cached mongo:8 image into Minikube..." -ForegroundColor Cyan
  & $MinikubeCmd image load mongo:8
}

Write-Host "`nDone! Verify images inside Minikube with:" -ForegroundColor Green
Write-Host "  minikube image ls | Select-String signalstack"
