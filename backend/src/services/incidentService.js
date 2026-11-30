const Incident = require('../models/Incident');

/**
 * Update an open incident when a check fails, or create one if none exists.
 * Handles concurrent creation races against the partial unique index via
 * MongoDB duplicate-key retry.
 *
 * @param {*} IncidentModel
 * @param {*} projectId
 * @param {Date} checkedAt
 * @param {string|null} errorType
 * @returns {Promise<{action: string, incident: object}>}
 */
async function handleDownCheck(IncidentModel, projectId, checkedAt, errorType) {
  const openFilter = { project: projectId, status: 'open' };
  const failureUpdate = {
    $inc: { failureCount: 1 },
    $set: {
      lastCheckedAt: checkedAt,
      lastErrorType: errorType,
    },
  };

  const existingUpdated = await IncidentModel.findOneAndUpdate(
    openFilter,
    failureUpdate,
    { returnDocument: 'after' }
  );

  if (existingUpdated) {
    return { action: 'updated', incident: existingUpdated };
  }

  try {
    const created = await IncidentModel.create({
      project: projectId,
      status: 'open',
      startedAt: checkedAt,
      resolvedAt: null,
      lastCheckedAt: checkedAt,
      failureCount: 1,
      durationMs: null,
      lastErrorType: errorType,
    });

    return { action: 'created', incident: created };
  } catch (error) {
    // Another concurrent check created the open incident first; merge this failure into it.
    if (error && error.code === 11000) {
      const retried = await IncidentModel.findOneAndUpdate(
        openFilter,
        failureUpdate,
        { returnDocument: 'after' }
      );

      if (retried) {
        return { action: 'updated', incident: retried };
      }
    }

    throw error;
  }
}

/**
 * Resolve an existing open incident when a check succeeds, computing its
 * downtime duration from startedAt to checkedAt.
 *
 * @param {*} IncidentModel
 * @param {*} projectId
 * @param {Date} checkedAt
 * @returns {Promise<{action: string, incident: object|null}>}
 */
async function handleUpCheck(IncidentModel, projectId, checkedAt) {
  const openIncident = await IncidentModel.findOne({
    project: projectId,
    status: 'open',
  });

  if (!openIncident) {
    return { action: 'noop', incident: null };
  }

  const startedAt = new Date(openIncident.startedAt);
  const durationMs = Number.isNaN(startedAt.getTime())
    ? 0
    : Math.max(0, checkedAt.getTime() - startedAt.getTime());

  // Guard the update with status: 'open' so concurrent up-checks cannot double-resolve.
  const resolved = await IncidentModel.findOneAndUpdate(
    { _id: openIncident._id, status: 'open' },
    {
      $set: {
        status: 'resolved',
        resolvedAt: checkedAt,
        lastCheckedAt: checkedAt,
        durationMs,
      },
    },
    { returnDocument: 'after' }
  );

  if (!resolved) {
    return { action: 'noop', incident: null };
  }

  return { action: 'resolved', incident: resolved };
}

/**
 * Process a saved MonitorCheck record to detect new outages, increment failure
 * counts on ongoing outages, or resolve recovered outages.
 *
 * @param {{project: *, status: string, checkedAt: Date|string, errorType?: string|null}} check
 * @param {{IncidentModel?: *}} [deps]
 * @returns {Promise<{action: string, incident: object|null}>}
 */
async function processCheckForIncident(check, deps = {}) {
  if (!check || !check.project) {
    throw new Error('Monitor check with project reference is required');
  }

  const checkedAt = check.checkedAt ? new Date(check.checkedAt) : new Date();
  if (Number.isNaN(checkedAt.getTime())) {
    throw new Error('Monitor check requires a valid checkedAt timestamp');
  }

  const IncidentModel = deps.IncidentModel || Incident;
  const errorType = check.errorType ?? null;

  if (check.status === 'down') {
    return handleDownCheck(IncidentModel, check.project, checkedAt, errorType);
  }

  if (check.status === 'up') {
    return handleUpCheck(IncidentModel, check.project, checkedAt);
  }

  throw new Error('Unsupported monitor check status for incident processing');
}

/**
 * Isolate incident persistence errors from callers so monitoring checks and
 * scheduled background cycles never fail due to incident tracking issues.
 *
 * @param {*} check
 * @param {{IncidentModel?: *}} [deps]
 * @returns {Promise<{action: string, incident: object|null}>}
 */
async function safeProcessCheckForIncident(check, deps = {}) {
  try {
    return await processCheckForIncident(check, deps);
  } catch (error) {
    console.error(
      `Incident processing failed for project ${check && check.project}: ${error.name || 'Error'}`
    );
    return { action: 'error', incident: null };
  }
}

module.exports = {
  processCheckForIncident,
  safeProcessCheckForIncident,
};
