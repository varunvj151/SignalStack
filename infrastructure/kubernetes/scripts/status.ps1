<#
.SYNOPSIS
  Shows SignalStack Kubernetes workloads, services, storage claims, and recent events.
#>
[CmdletBinding()]
param(
  [string]$Namespace = "signalstack"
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
  throw "Cannot connect to a Kubernetes cluster. Start Minikube first (minikube start --driver=docker --cpus=2 --memory=2560mb)."
}

Write-Host "=== Pods & Nodes ===" -ForegroundColor Cyan
kubectl get pods -n $Namespace -o wide

Write-Host "`n=== Deployments & StatefulSets ===" -ForegroundColor Cyan
kubectl get deployments,statefulsets -n $Namespace

Write-Host "`n=== Services & Endpoints ===" -ForegroundColor Cyan
kubectl get services,endpointslices -n $Namespace

Write-Host "`n=== PersistentVolumeClaims & Config ===" -ForegroundColor Cyan
kubectl get pvc,configmap,secret -n $Namespace

Write-Host "`n=== Recent Events ===" -ForegroundColor Cyan
kubectl get events -n $Namespace --sort-by=.lastTimestamp | Select-Object -Last 20
