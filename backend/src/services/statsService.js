// src/services/statsService.js
// Calculates rolling uptime and response-time statistics using MongoDB aggregation.

const mongoose = require('mongoose');
const MonitorCheck = require('../models/MonitorCheck');

const PERIOD_DURATIONS_MS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

const DEFAULT_STATS_PERIOD = '24h';

/**
 * Validates and resolves a period query parameter into { period, durationMs }.
 */
function parseStatsPeriod(rawPeriod) {
  if (rawPeriod === undefined) {
    return {
      period: DEFAULT_STATS_PERIOD,
      durationMs: PERIOD_DURATIONS_MS[DEFAULT_STATS_PERIOD],
    };
  }

  if (
    typeof rawPeriod !== 'string' ||
    !Object.prototype.hasOwnProperty.call(PERIOD_DURATIONS_MS, rawPeriod)
  ) {
    return { error: 'Invalid period: must be one of 24h, 7d, or 30d.' };
  }

  return {
    period: rawPeriod,
    durationMs: PERIOD_DURATIONS_MS[rawPeriod],
  };
}

function roundToTwoDecimals(value) {
  return Math.round(value * 100) / 100;
}

/**
 * Builds the MongoDB aggregation pipeline for project uptime and latency stats.
 */
function buildStatsPipeline(projectId, startDate, endDate) {
  // aggregate() does not auto-cast string IDs to ObjectId like find() does.
  const projectObjectId = new mongoose.Types.ObjectId(String(projectId));

  return [
    {
      $match: {
        project: projectObjectId,
        checkedAt: {
          $gte: startDate,
          $lte: endDate,
        },
      },
    },
    {
      $group: {
        _id: null,
        totalChecks: { $sum: 1 },
        successfulChecks: {
          $sum: {
            $cond: [{ $eq: ['$status', 'up'] }, 1, 0],
          },
        },
        failedChecks: {
          $sum: {
            $cond: [{ $eq: ['$status', 'down'] }, 1, 0],
          },
        },
        averageResponseTimeMs: {
          $avg: {
            $cond: [
              {
                $and: [
                  { $ne: ['$responseTimeMs', null] },
                  { $isNumber: '$responseTimeMs' },
                ],
              },
              '$responseTimeMs',
              null,
            ],
          },
        },
      },
    },
  ];
}

/**
 * Computes rolling monitoring statistics for a project over the given period.
 */
async function getProjectMonitoringStats(projectId, period = DEFAULT_STATS_PERIOD, now = new Date()) {
  const durationMs = PERIOD_DURATIONS_MS[period];
  const endDate = new Date(now.getTime());
  const startDate = new Date(endDate.getTime() - durationMs);

  const pipeline = buildStatsPipeline(projectId, startDate, endDate);
  const results = await MonitorCheck.aggregate(pipeline);
  const summary = Array.isArray(results) && results.length > 0 ? results[0] : null;

  if (!summary || summary.totalChecks === 0) {
    return {
      project: projectId,
      period,
      startTime: startDate.toISOString(),
      endTime: endDate.toISOString(),
      totalChecks: 0,
      successfulChecks: 0,
      failedChecks: 0,
      uptimePercentage: null,
      averageResponseTimeMs: null,
    };
  }

  const totalChecks = summary.totalChecks;
  const successfulChecks = summary.successfulChecks;
  const failedChecks = summary.failedChecks;
  const uptimePercentage = roundToTwoDecimals((successfulChecks / totalChecks) * 100);
  const averageResponseTimeMs =
    typeof summary.averageResponseTimeMs === 'number' &&
    Number.isFinite(summary.averageResponseTimeMs)
      ? roundToTwoDecimals(summary.averageResponseTimeMs)
      : null;

  return {
    project: projectId,
    period,
    startTime: startDate.toISOString(),
    endTime: endDate.toISOString(),
    totalChecks,
    successfulChecks,
    failedChecks,
    uptimePercentage,
    averageResponseTimeMs,
  };
}

module.exports = {
  PERIOD_DURATIONS_MS,
  DEFAULT_STATS_PERIOD,
  parseStatsPeriod,
  buildStatsPipeline,
  getProjectMonitoringStats,
};
