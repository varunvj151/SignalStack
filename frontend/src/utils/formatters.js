const ERROR_TYPE_LABELS = {
  dns_error: 'DNS resolution failed',
  timeout: 'Request timed out',
  connection_error: 'Connection refused / failed',
  http_error: 'HTTP error status (4xx/5xx)',
  request_error: 'Network / TLS request error',
};

export function formatTimestamp(value) {
  if (!value) {
    return 'Never';
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Invalid timestamp';
  }
  return date.toLocaleString();
}

export function formatResponseTimeMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return 'N/A';
  }
  return `${Math.round(ms)} ms`;
}

export function formatUptimePercentage(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'N/A';
  }
  return `${value}%`;
}

export function formatDurationMs(durationMs) {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return 'Ongoing';
  }

  const totalSeconds = Math.floor(durationMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) {
    return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  }

  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
}

export function formatErrorType(errorType) {
  if (!errorType) {
    return null;
  }
  return ERROR_TYPE_LABELS[errorType] || errorType;
}

/**
 * Formats an explicit human-readable distinction between server HTTP errors
 * (isReachable === true, HTTP 4xx/5xx) and unreachable network/DNS/TLS/timeout failures.
 */
export function describeCheckOutcome(check) {
  if (!check) {
    return 'Not yet checked';
  }

  if (check.status === 'up') {
    const code = check.statusCode != null ? `HTTP ${check.statusCode}` : 'OK';
    return `Server reachable (${code})`;
  }

  if (check.isReachable) {
    const code = check.statusCode != null ? `HTTP ${check.statusCode}` : 'HTTP error';
    return `Server responded with ${code} (application marked DOWN)`;
  }

  const reason = formatErrorType(check.errorType) || 'Network failure';
  return `Server could not be reached (${reason})`;
}
