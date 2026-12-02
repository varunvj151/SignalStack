<#
.SYNOPSIS
  Deploys SignalStack Kubernetes manifests (namespace, ConfigMap, MongoDB StatefulSet, Backend, Frontend).

.PARAMETER Namespace
  Kubernetes namespace (default: "signalstack").

.PARAMETER JwtSecret
  Optional JWT signing secret to create `signalstack-secret` if it does not already exist in the cluster.
  If omitted and neither `signalstack-secret` nor `secret.local.yaml` exists, the script stops cleanly
  without deploying an insecure placeholder secret.

.PARAMETER WebhookSecret
  Optional HMAC webhook verification secret stored in `signalstack-secret` alongside `JWT_SECRET`.

.PARAMETER SkipWait
  Skip waiting for rollout readiness after applying manifests.
#>
[CmdletBinding()]
param(
  [string]$Namespace = "signalstack",
  [string]$JwtSecret = "",
  [string]$WebhookSecret = "",
  [switch]$SkipWait
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command "kubectl" -ErrorAction SilentlyContinue)) {
  throw "Required tool 'kubectl' was not found on PATH."
}

$KubeRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$NamespaceManifest = Join-Path $KubeRoot "namespace.yaml"
$LocalSecretFile = Join-Path $KubeRoot "secret.local.yaml"

Write-Host "==> Verifying Kubernetes cluster connectivity..." -ForegroundColor Cyan
$prevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Continue"
kubectl cluster-info 2>$null 1>$null
$clusterExit = $LASTEXITCODE
$ErrorActionPreference = $prevErrorAction
if ($clusterExit -ne 0) {
  throw "Cannot connect to a Kubernetes cluster. Start Minikube first (minikube start --driver=docker --cpus=2 --memory=2560mb)."
}

Write-Host "==> Ensuring namespace '$Namespace' exists..." -ForegroundColor Cyan
kubectl apply -f $NamespaceManifest
if ($LASTEXITCODE -ne 0) { throw "Failed to apply namespace manifest." }

$prevErrorAction = $ErrorActionPreference
$ErrorActionPreference = "Continue"
kubectl get secret signalstack-secret -n $Namespace 2>$null 1>$null
$secretExists = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevErrorAction

if (-not $secretExists) {
  if (-not [string]::IsNullOrWhiteSpace($JwtSecret)) {
    Write-Host "==> Creating signalstack-secret from -JwtSecret..." -ForegroundColor Cyan
    $secretArgs = @("create", "secret", "generic", "signalstack-secret", "-n", $Namespace, "--from-literal=JWT_SECRET=$JwtSecret")
    if (-not [string]::IsNullOrWhiteSpace($WebhookSecret)) {
      $secretArgs += "--from-literal=WEBHOOK_SECRET=$WebhookSecret"
    }
    kubectl @secretArgs
    if ($LASTEXITCODE -ne 0) { throw "Failed to create signalstack-secret." }
  } elseif (Test-Path $LocalSecretFile) {
    Write-Host "==> Applying gitignored secret.local.yaml..." -ForegroundColor Cyan
    kubectl apply -f $LocalSecretFile
    if ($LASTEXITCODE -ne 0) { throw "Failed to apply secret.local.yaml." }
  } else {
    Write-Host ""
    Write-Host "ERROR: Kubernetes Secret 'signalstack-secret' is missing in namespace '$Namespace'." -ForegroundColor Red
    Write-Host "Create it safely first (never commit secret values), then re-run this script:" -ForegroundColor Yellow
    Write-Host "  kubectl create secret generic signalstack-secret -n $Namespace --from-literal=JWT_SECRET=`"YOUR_JWT_SECRET`" --from-literal=WEBHOOK_SECRET=`"YOUR_WEBHOOK_SECRET`""
    Write-Host "Or pass -JwtSecret `"YOUR_JWT_SECRET`" -WebhookSecret `"YOUR_WEBHOOK_SECRET`" to deploy.ps1."
    exit 1
  }
} else {
  Write-Host "==> Existing secret 'signalstack-secret' detected in namespace '$Namespace'." -ForegroundColor Green
}

Write-Host "==> Applying SignalStack Kustomize manifests..." -ForegroundColor Cyan
kubectl apply -k $KubeRoot
if ($LASTEXITCODE -ne 0) { throw "Failed to apply Kubernetes manifests." }

if (-not $SkipWait) {
  Write-Host "==> Waiting for MongoDB StatefulSet..." -ForegroundColor Cyan
  kubectl rollout status statefulset/signalstack-mongo -n $Namespace --timeout=180s
  if ($LASTEXITCODE -ne 0) { throw "MongoDB StatefulSet did not become ready in time." }

  Write-Host "==> Waiting for Backend Deployment..." -ForegroundColor Cyan
  kubectl rollout status deployment/signalstack-backend -n $Namespace --timeout=180s
  if ($LASTEXITCODE -ne 0) { throw "Backend Deployment did not become ready in time." }

  Write-Host "==> Waiting for Frontend Deployment..." -ForegroundColor Cyan
  kubectl rollout status deployment/signalstack-frontend -n $Namespace --timeout=120s
  if ($LASTEXITCODE -ne 0) { throw "Frontend Deployment did not become ready in time." }
}

Write-Host "`n==> Current cluster state in namespace '$Namespace':" -ForegroundColor Green
kubectl get pods,svc,pvc -n $Namespace

Write-Host "`nAccess SignalStack in your browser:" -ForegroundColor Cyan
Write-Host "  Option 1 (Minikube service tunnel, Docker driver on Windows):"
Write-Host "    minikube service signalstack-frontend -n $Namespace"
Write-Host "  Option 2 (Fixed localhost port matching default CORS_ORIGIN):"
Write-Host "    kubectl port-forward -n $Namespace svc/signalstack-frontend 5173:80"
Write-Host "    Then open: http://localhost:5173"
