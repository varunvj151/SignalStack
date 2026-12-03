const mongoose = require('mongoose');

const CYCLE_RUN_STATUSES = [
  'running',
  'completed',
  'partial_failure',
  'aborted',
  'failed',
];

const CYCLE_RUN_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days retention on operational run logs only

const monitorCycleRunSchema = new mongoose.Schema(
  {
    runKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 160,
    },
    executionId: {
      type: String,
      default: null,
      trim: true,
      maxlength: 128,
    },
    mode: {
      type: String,
      enum: ['internal', 'external'],
      required: true,
      default: 'external',
    },
    holderId: {
      type: String,
      default: null,
      trim: true,
    },
    leaseGeneration: {
      type: Number,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: CYCLE_RUN_STATUSES,
      required: true,
      default: 'running',
    },
    totalProjects: {
      type: Number,
      default: 0,
      min: 0,
    },
    persistedChecks: {
      type: Number,
      default: 0,
      min: 0,
    },
    reusedChecks: {
      type: Number,
      default: 0,
      min: 0,
    },
    downChecksPersisted: {
      type: Number,
      default: 0,
      min: 0,
    },
    internalFailures: {
      type: Number,
      default: 0,
      min: 0,
    },
    unprocessedProjects: {
      type: Number,
      default: 0,
      min: 0,
    },
    abortedReason: {
      type: String,
      default: null,
      trim: true,
    },
    startedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: false,
  }
);

monitorCycleRunSchema.index({ executionId: 1 }, { partialFilterExpression: { executionId: { $type: 'string' } } });
monitorCycleRunSchema.index({ startedAt: 1 }, { expireAfterSeconds: CYCLE_RUN_TTL_SECONDS });

const MonitorCycleRun =
  mongoose.models.MonitorCycleRun || mongoose.model('MonitorCycleRun', monitorCycleRunSchema);

module.exports = MonitorCycleRun;
module.exports.CYCLE_RUN_STATUSES = CYCLE_RUN_STATUSES;
module.exports.CYCLE_RUN_TTL_SECONDS = CYCLE_RUN_TTL_SECONDS;
