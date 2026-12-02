<#
.SYNOPSIS
  Removes SignalStack workloads from Kubernetes.

.DESCRIPTION
  By default, preserves MongoDB PersistentVolumeClaims, Secrets, and the Namespace
  so persisted database data is NOT accidentally destroyed.
  Pass -IncludeStorage (with confirmation or -Force) to delete PVCs, Secret, and Namespace.
#>
[CmdletBinding()]
param(
  [string]$Namespace = "signalstack",
  [switch]$IncludeStorage,
  [switch]$Force
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command "kubectl" -ErrorAction SilentlyContinue)) {
  throw "Required tool 'kubectl' was not found on PATH."
}

$prevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Continue"
kubectl cluster-info 2>$null 1>$null
$clusterExit = $LASTEXITCODE
$ErrorActionPreference = $prevErrorAction
if ($clusterExit -ne 0) {
  throw "Cannot connect to a Kubernetes cluster."
}

$KubeRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

Write-Host "==> Deleting Deployments, StatefulSet, Services, and ConfigMaps in '$Namespace'..." -ForegroundColor Yellow
kubectl delete -f (Join-Path $KubeRoot "frontend\deployment.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "frontend\service.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "frontend\nginx-configmap.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "backend\deployment.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "backend\service.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "mongodb\statefulset.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "mongodb\service.yaml") --ignore-not-found
kubectl delete -f (Join-Path $KubeRoot "configmap.yaml") --ignore-not-found

if (-not $IncludeStorage) {
  Write-Host "`nWorkloads removed cleanly. MongoDB PersistentVolumeClaims, Secrets, and Namespace '$Namespace' were preserved." -ForegroundColor Green
  Write-Host "Run with -IncludeStorage to permanently wipe stored MongoDB data and the namespace." -ForegroundColor Cyan
  exit 0
}

if (-not $Force) {
  Write-Host "`nWARNING: -IncludeStorage will permanently delete MongoDB PVCs, Secrets, and Namespace '$Namespace'!" -ForegroundColor Red
  $confirmation = Read-Host "Type DELETE to confirm permanent data removal"
  if ($confirmation -ne "DELETE") {
    Write-Host "Aborted storage deletion. PVCs were left untouched." -ForegroundColor Yellow
    exit 1
  }
}

Write-Host "==> Deleting PVCs, Secrets, and Namespace '$Namespace'..." -ForegroundColor Red
kubectl delete pvc --all -n $Namespace --ignore-not-found
kubectl delete secret signalstack-secret -n $Namespace --ignore-not-found
kubectl delete namespace $Namespace --ignore-not-found

Write-Host "Full Kubernetes cleanup complete." -ForegroundColor Green
