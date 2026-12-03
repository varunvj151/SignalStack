const Incident = require('../models/Incident');

const EXECUTION_ID_HISTORY_LIMIT = 24;

function normalizeExecutionId(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

function hasRecordedExecution(incidentDoc, executionId) {
  if (!incidentDoc || !executionId) {
    return false;
  }
  if (incidentDoc.lastExecutionId === executionId) {
    return true;
  }
  return (
    Array.isArray(incidentDoc.recentExecutionIds) &&
    incidentDoc.recentExecutionIds.includes(executionId)
  );
}

/**
 * Update an open incident when a check fails, or create one if none exists.
 * Supports atomic MongoDB transactions via `options.session` and execution-level
 * idempotency via `options.executionId` so retried checks cannot double-increment failureCount.
 *
 * @param {*} IncidentModel
 * @param {*} projectId
 * @param {Date} checkedAt
 * @param {string|null} errorType
 * @param {{session?: *, executionId?: string|null}} [options]
 * @returns {Promise<{action: string, incident: object}>}
 */
async function handleDownCheck(IncidentModel, projectId, checkedAt, errorType, options = {}) {
  const { session = null, executionId = null } = options;
  const openFilter = { project: projectId, status: 'open' };
  const findOptions = session ? { session } : undefined;
  const updateOptions = session ? { returnDocument: 'after', session } : { returnDocument: 'after' };

  const filterWithIdempotency = executionId
    ? {
        ...openFilter,
        lastExecutionId: { $ne: executionId },
        recentExecutionIds: { $nin: [executionId] },
      }
    : openFilter;

  const failureUpdate = {
    $inc: { failureCount: 1 },
    $set: {
      lastCheckedAt: checkedAt,
      lastErrorType: errorType,
      ...(executionId ? { lastExecutionId: executionId } : {}),
    },
    ...(executionId
      ? {
          $push: {
            recentExecutionIds: {
              $each: [executionId],
              $slice: -EXECUTION_ID_HISTORY_LIMIT,
            },
          },
        }
      : {}),
  };

  const existingUpdated = await IncidentModel.findOneAndUpdate(
    filterWithIdempotency,
    failureUpdate,
    updateOptions
  );

  if (existingUpdated) {
    return { action: 'updated', incident: existingUpdated };
  }

  if (executionId && typeof IncidentModel.findOne === 'function') {
    const existingOpen = findOptions
      ? await IncidentModel.findOne(openFilter, null, findOptions)
      : await IncidentModel.findOne(openFilter);

    if (existingOpen && hasRecordedExecution(existingOpen, executionId)) {
      return { action: 'noop', incident: existingOpen };
    }
  }

  const createPayload = {
    project: projectId,
    status: 'open',
    startedAt: checkedAt,
    resolvedAt: null,
    lastCheckedAt: checkedAt,
    failureCount: 1,
    durationMs: null,
    lastErrorType: errorType,
    ...(executionId
      ? {
          lastExecutionId: executionId,
          recentExecutionIds: [executionId],
        }
      : {}),
  };

  try {
    const rawCreated = session
      ? await IncidentModel.create([createPayload], { session })
      : await IncidentModel.create(createPayload);
    const created = Array.isArray(rawCreated) ? rawCreated[0] : rawCreated;

    return { action: 'created', incident: created };
  } catch (error) {
    // Inside a MongoDB transaction, any server error (including 11000) aborts the transaction;
    // propagate so the caller's transaction handler rolls back cleanly instead of writing to an aborted session.
    if (session) {
      throw error;
    }

    // Outside transactions: handle concurrent creation races against the partial unique index via retry.
    if (error && error.code === 11000) {
      const retried = await IncidentModel.findOneAndUpdate(
        filterWithIdempotency,
        failureUpdate,
        updateOptions
      );

      if (retried) {
        return { action: 'updated', incident: retried };
      }

      if (executionId && typeof IncidentModel.findOne === 'function') {
        const racedOpen = await IncidentModel.findOne(openFilter);
        if (racedOpen && hasRecordedExecution(racedOpen, executionId)) {
          return { action: 'noop', incident: racedOpen };
        }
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
 * @param {{session?: *, executionId?: string|null}} [options]
 * @returns {Promise<{action: string, incident: object|null}>}
 */
async function handleUpCheck(IncidentModel, projectId, checkedAt, options = {}) {
  const { session = null, executionId = null } = options;
  const openFilter = { project: projectId, status: 'open' };
  const openIncident = session
    ? await IncidentModel.findOne(openFilter, null, { session })
    : await IncidentModel.findOne(openFilter);

  if (!openIncident) {
    return { action: 'noop', incident: null };
  }

  if (executionId && hasRecordedExecution(openIncident, executionId)) {
    return { action: 'noop', incident: openIncident };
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
        ...(executionId ? { lastExecutionId: executionId } : {}),
      },
      ...(executionId
        ? {
            $push: {
              recentExecutionIds: {
                $each: [executionId],
                $slice: -EXECUTION_ID_HISTORY_LIMIT,
              },
            },
          }
        : {}),
    },
    session ? { returnDocument: 'after', session } : { returnDocument: 'after' }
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
 * @param {{project: *, status: string, checkedAt: Date|string, errorType?: string|null, executionId?: string|null}} check
 * @param {{IncidentModel?: *, session?: *, executionId?: string|null}} [deps]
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
  const session = deps.session || null;
  const executionId = normalizeExecutionId(deps.executionId ?? check.executionId);
  const errorType = check.errorType ?? null;

  if (check.status === 'down') {
    return handleDownCheck(IncidentModel, check.project, checkedAt, errorType, {
      session,
      executionId,
    });
  }

  if (check.status === 'up') {
    return handleUpCheck(IncidentModel, check.project, checkedAt, {
      session,
      executionId,
    });
  }

  throw new Error('Unsupported monitor check status for incident processing');
}

/**
 * Isolate incident persistence errors from non-transactional callers so checks
 * continue unaffected, while rethrowing cleanly inside active MongoDB transactions
 * so the caller's session can abort and roll back atomically.
 *
 * @param {*} check
 * @param {{IncidentModel?: *, session?: *, executionId?: string|null, propagateErrors?: boolean}} [deps]
 * @returns {Promise<{action: string, incident: object|null}>}
 */
async function safeProcessCheckForIncident(check, deps = {}) {
  try {
    return await processCheckForIncident(check, deps);
  } catch (error) {
    if (deps.session || deps.propagateErrors) {
      throw error;
    }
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
