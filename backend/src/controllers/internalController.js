const crypto = require('crypto');
const mongoose = require('mongoose');
const MonitorCycleRun = require('../models/MonitorCycleRun');
const { triggerMonitoringCycle, parseSchedulerMode } = require('../services/monitoringScheduler');

function timingSafeSecretEquals(expectedSecret, providedSecret) {
  if (typeof expectedSecret !== 'string' || typeof providedSecret !== 'string') {
    return false;
  }

  // Hash both values to fixed 32-byte SHA-256 digests so timingSafeEqual never leaks secret length.
  const expectedDigest = crypto.createHash('sha256').update(expectedSecret, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(providedSecret, 'utf8').digest();
  return crypto.timingSafeEqual(expectedDigest, providedDigest);
}

function parseExecutionId(req) {
  const rawHeader = req.get('X-Monitor-Execution-Id');
  const rawBodyId = req.body && typeof req.body === 'object' ? req.body.executionId : undefined;
  const candidate = rawHeader ?? rawBodyId;
  if (candidate === undefined || candidate === null || candidate === '') {
    return { value: null };
  }
  if (typeof candidate !== 'string') {
    return { error: 'Invalid execution identifier.' };
  }
  const trimmed = candidate.trim();
  if (!trimmed) {
    return { value: null };
  }
  if (trimmed.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(trimmed)) {
    return { error: 'Invalid execution identifier format.' };
  }
  return { value: trimmed };
}

function authenticateInternalSecret(req, res) {
  const configuredSecret = process.env.MONITOR_TRIGGER_SECRET;
  if (typeof configuredSecret !== 'string' || configuredSecret.trim().length === 0) {
    res.status(503).json({
      success: false,
      message: 'External monitor trigger is not configured.',
    });
    return false;
  }

  const providedSecret = req.get('X-Monitor-Secret');
  if (
    typeof providedSecret !== 'string' ||
    providedSecret.trim().length === 0 ||
    !timingSafeSecretEquals(configuredSecret.trim(), providedSecret.trim())
  ) {
    res.status(401).json({
      success: false,
      message: 'Unauthorized monitor trigger request.',
    });
    return false;
  }

  return true;
}

/**
 * Protected internal trigger endpoint (`POST /api/internal/monitor-cycle`) used by
 * external schedulers such as Cloudflare Workers Cron on free-tier deployments.
 */
async function triggerMonitorCycle(req, res) {
  if (!authenticateInternalSecret(req, res)) {
    return undefined;
  }

  const execIdResult = parseExecutionId(req);
  if (execIdResult.error) {
    return res.status(400).json({
      success: false,
      message: execIdResult.error,
    });
  }

  if (mongoose.connection && mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: 'Monitoring database connection is not ready.',
    });
  }

  try {
    const result = await triggerMonitoringCycle({
      executionId: execIdResult.value,
    });

    if (!result.accepted) {
      if (result.reason === 'duplicate') {
        return res.status(200).json({
          success: true,
          message: 'Scheduled execution already processed.',
          data: {
            accepted: false,
            completed: true,
            duplicate: true,
            status: 'duplicate',
          },
        });
      }

      if (result.reason === 'database_unavailable' || result.reason === 'transactions_unsupported') {
        return res.status(503).json({
          success: false,
          message: 'Monitoring database safety guarantees are currently unavailable.',
          data: {
            accepted: false,
            completed: false,
            status: result.reason,
          },
        });
      }

      if (result.reason === 'stopped') {
        return res.status(503).json({
          success: false,
          message: 'Monitoring scheduler is shutting down.',
        });
      }

      return res.status(409).json({
        success: false,
        message: 'A monitoring cycle is already running.',
        data: {
          accepted: false,
          completed: false,
          status: 'cycle_in_progress',
        },
      });
    }

    // Observe background execution failures safely without crashing the process.
    if (result.completionPromise && typeof result.completionPromise.catch === 'function') {
      result.completionPromise.catch((error) => {
        console.error(
          `Async monitoring cycle failed: ${error ? error.name || 'Error' : 'Unknown'}`
        );
      });
    }

    return res.status(202).json({
      success: true,
      message: 'Monitoring cycle accepted.',
      data: {
        accepted: true,
        completed: false,
        status: 'accepted',
        mode: parseSchedulerMode(),
        executionId: result.executionId || null,
        acceptedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error(
      `Internal monitor trigger error: ${error ? error.name || 'Error' : 'Unknown'}`
    );
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
  }
}

/**
 * Protected internal read-only lookup (`GET /api/internal/monitor-cycles/:executionId`)
 * separating async trigger acceptance (`202`) from durable cycle completion state.
 */
async function getMonitorCycleStatus(req, res) {
  if (!authenticateInternalSecret(req, res)) {
    return undefined;
  }

  const rawId = req.params?.executionId;
  if (
    typeof rawId !== 'string' ||
    rawId.trim().length === 0 ||
    rawId.trim().length > 128 ||
    !/^[a-zA-Z0-9._:-]+$/.test(rawId.trim())
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid execution identifier format.',
    });
  }

  if (mongoose.connection && mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: 'Monitoring database connection is not ready.',
    });
  }

  try {
    const executionId = rawId.trim();
    const run = await MonitorCycleRun.findOne({ executionId }).sort({ startedAt: -1 });
    if (!run) {
      return res.status(404).json({
        success: false,
        message: 'Monitoring cycle execution not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        executionId: run.executionId,
        status: run.status,
        totalProjects: run.totalProjects,
        persistedChecks: run.persistedChecks,
        reusedChecks: run.reusedChecks,
        downChecksPersisted: run.downChecksPersisted,
        internalFailures: run.internalFailures,
        unprocessedProjects: run.unprocessedProjects,
        abortedReason: run.abortedReason || null,
        startedAt: run.startedAt,
        completedAt: run.completedAt || null,
      },
    });
  } catch (error) {
    console.error(
      `Internal monitor cycle status error: ${error ? error.name || 'Error' : 'Unknown'}`
    );
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
  }
}

module.exports = {
  timingSafeSecretEquals,
  triggerMonitorCycle,
  getMonitorCycleStatus,
};
