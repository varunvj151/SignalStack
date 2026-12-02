/**
 * Manages the active Socket.IO server reference and emits authenticated,
 * strictly whitelisted real-time monitoring events to owner rooms.
 *
 * Kept free of imports from server.js, socket.js, models, or controllers so
 * schedulers and route handlers can import it without circular dependencies.
 */

let ioInstance = null;

/**
 * Registers the active Socket.IO server instance.
 *
 * @param {*} io
 */
function setSocketServer(io) {
  if (io && typeof io.to === 'function') {
    ioInstance = io;
  }
}

/**
 * Clears the registered Socket.IO server reference (e.g., on shutdown).
 */
function clearSocketServer() {
  ioInstance = null;
}

/**
 * Returns the active Socket.IO server instance, or null if uninitialized.
 *
 * @returns {*}
 */
function getSocketServer() {
  return ioInstance;
}

/**
 * Normalizes a string, number, ObjectId, or populated `{ _id }` reference
 * into a non-empty identifier string, or null when invalid.
 *
 * @param {*} value
 * @returns {string|null}
 */
function normalizeEntityId(value) {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  if (typeof value === 'object') {
    if (typeof value.toHexString === 'function') {
      const hex = value.toHexString();
      return typeof hex === 'string' && hex.trim().length > 0 ? hex.trim() : null;
    }

    if (value._id !== undefined && value._id !== value) {
      return normalizeEntityId(value._id);
    }

    if (typeof value.toString === 'function') {
      const str = value.toString();
      if (str && str !== '[object Object]') {
        const trimmed = str.trim();
        return trimmed.length > 0 ? trimmed : null;
      }
    }
  }

  return null;
}

/**
 * Builds the canonical private room name for an authenticated user.
 *
 * @param {*} userId
 * @returns {string|null}
 */
function getUserRoom(userId) {
  const normalizedId = normalizeEntityId(userId);
  if (!normalizedId || /[\s:]/.test(normalizedId)) {
    return null;
  }
  return `user:${normalizedId}`;
}

function toIsoTimestamp(value) {
  if (!value) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Emits an event strictly to the owner's private room, isolating Socket.IO
 * unavailability or transport errors from callers.
 */
function safeEmitToUser(ownerId, eventName, payload) {
  if (!ioInstance) {
    return false;
  }

  const room = getUserRoom(ownerId);
  if (!room) {
    return false;
  }

  try {
    ioInstance.to(room).emit(eventName, payload);
    return true;
  } catch (error) {
    console.error(
      `Realtime event emission failed (${eventName}): ${error.name || 'Error'}`
    );
    return false;
  }
}

/**
 * Emits `monitor:check-completed` after a MonitorCheck record is persisted.
 *
 * @param {*} ownerId
 * @param {object} check
 * @returns {boolean}
 */
function emitCheckCompleted(ownerId, check) {
  if (!check || typeof check !== 'object') {
    return false;
  }

  const projectId = normalizeEntityId(check.project ?? check.projectId);
  if (!projectId || !check.status) {
    return false;
  }

  const payload = {
    projectId,
    status: check.status,
    statusCode: check.statusCode ?? null,
    responseTimeMs: check.responseTimeMs ?? null,
    isReachable: Boolean(check.isReachable),
    errorType: check.errorType ?? null,
    checkedAt: toIsoTimestamp(check.checkedAt),
  };

  return safeEmitToUser(ownerId, 'monitor:check-completed', payload);
}

/**
 * Emits `incident:opened` after a new open Incident record is created.
 *
 * @param {*} ownerId
 * @param {object} incident
 * @returns {boolean}
 */
function emitIncidentOpened(ownerId, incident) {
  if (!incident || typeof incident !== 'object') {
    return false;
  }

  const incidentId = normalizeEntityId(
    incident._id ?? incident.id ?? incident.incidentId
  );
  const projectId = normalizeEntityId(incident.project ?? incident.projectId);
  if (!incidentId || !projectId) {
    return false;
  }

  const payload = {
    incidentId,
    projectId,
    startedAt: toIsoTimestamp(incident.startedAt),
    status: incident.status,
    failureCount: Number(incident.failureCount),
    lastErrorType: incident.lastErrorType ?? null,
  };

  return safeEmitToUser(ownerId, 'incident:opened', payload);
}

/**
 * Emits `incident:resolved` after an open Incident record is resolved.
 *
 * @param {*} ownerId
 * @param {object} incident
 * @returns {boolean}
 */
function emitIncidentResolved(ownerId, incident) {
  if (!incident || typeof incident !== 'object') {
    return false;
  }

  const incidentId = normalizeEntityId(
    incident._id ?? incident.id ?? incident.incidentId
  );
  const projectId = normalizeEntityId(incident.project ?? incident.projectId);
  if (!incidentId || !projectId) {
    return false;
  }

  const payload = {
    incidentId,
    projectId,
    startedAt: toIsoTimestamp(incident.startedAt),
    resolvedAt: toIsoTimestamp(incident.resolvedAt),
    durationMs: incident.durationMs ?? 0,
    status: incident.status,
    failureCount: Number(incident.failureCount),
  };

  return safeEmitToUser(ownerId, 'incident:resolved', payload);
}

/**
 * Dispatches real-time incident lifecycle events based on the outcome of
 * `safeProcessCheckForIncident` / `processCheckForIncident`.
 * Repeated failures updating an existing open incident (`action === 'updated'`)
 * intentionally emit nothing here.
 *
 * @param {*} ownerId
 * @param {{action?: string, incident?: object|null}|null} incidentResult
 * @returns {boolean}
 */
function emitIncidentLifecycleEvent(ownerId, incidentResult) {
  if (!incidentResult || !incidentResult.incident) {
    return false;
  }

  if (incidentResult.action === 'created') {
    return emitIncidentOpened(ownerId, incidentResult.incident);
  }

  if (incidentResult.action === 'resolved') {
    return emitIncidentResolved(ownerId, incidentResult.incident);
  }

  return false;
}

/**
 * Emits `deployment:updated` strictly to the project owner's private room
 * with sanitized, whitelisted fields only (never raw payloads or secrets).
 *
 * @param {*} ownerId
 * @param {object} deployment
 * @returns {boolean}
 */
function emitDeploymentUpdated(ownerId, deployment) {
  if (!deployment || typeof deployment !== 'object') {
    return false;
  }

  const recordId = normalizeEntityId(deployment._id ?? deployment.id);
  const projectId = normalizeEntityId(deployment.project ?? deployment.projectId);
  if (!recordId || !projectId || !deployment.deploymentId || !deployment.status) {
    return false;
  }

  const payload = {
    id: recordId,
    projectId,
    provider: deployment.provider || 'generic',
    deploymentId: String(deployment.deploymentId),
    environment: deployment.environment || 'production',
    status: deployment.status,
    deploymentUrl: deployment.deploymentUrl ?? null,
    commitSha: deployment.commitSha ?? null,
    startedAt: toIsoTimestamp(deployment.startedAt),
    completedAt: toIsoTimestamp(deployment.completedAt),
    failureMessage: deployment.failureMessage ?? null,
    eventReceivedAt: toIsoTimestamp(deployment.eventReceivedAt),
  };

  return safeEmitToUser(ownerId, 'deployment:updated', payload);
}

module.exports = {
  setSocketServer,
  clearSocketServer,
  getSocketServer,
  normalizeEntityId,
  getUserRoom,
  emitCheckCompleted,
  emitIncidentOpened,
  emitIncidentResolved,
  emitIncidentLifecycleEvent,
  emitDeploymentUpdated,
};
