const mongoose = require('mongoose');

/**
 * Keep incident error categories aligned with MonitorCheck error types.
 */
const ALLOWED_ERROR_TYPES = [
  'dns_error',
  'timeout',
  'connection_error',
  'http_error',
  'request_error',
  null,
];

const incidentSchema = new mongoose.Schema(
  {
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: [true, 'Project reference is required'],
    },
    status: {
      type: String,
      enum: {
        values: ['open', 'resolved'],
        message: 'Status must be either open or resolved',
      },
      required: [true, 'Incident status is required'],
      default: 'open',
    },
    startedAt: {
      type: Date,
      required: [true, 'Incident start timestamp is required'],
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
    lastCheckedAt: {
      type: Date,
      required: [true, 'Last checked timestamp is required'],
    },
    failureCount: {
      type: Number,
      default: 1,
      min: [1, 'Failure count must be at least 1'],
    },
    durationMs: {
      type: Number,
      default: null,
      min: [0, 'Duration cannot be negative'],
    },
    lastErrorType: {
      type: String,
      enum: {
        values: ALLOWED_ERROR_TYPES,
        message: 'Invalid error type',
      },
      default: null,
    },
    lastExecutionId: {
      type: String,
      default: null,
      trim: true,
      maxlength: [128, 'Execution identifier must not exceed 128 characters'],
    },
    recentExecutionIds: {
      type: [String],
      default: [],
    },
  },
  {
    timestamps: false,
  }
);

// Guarantee at most one open incident per project at the database level while
// allowing any number of historical resolved incidents for the same project.
incidentSchema.index(
  { project: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'open' },
  }
);

// Support paginated newest-first incident history queries per project.
incidentSchema.index({ project: 1, startedAt: -1 });

const Incident = mongoose.model('Incident', incidentSchema);

module.exports = Incident;
module.exports.ALLOWED_ERROR_TYPES = ALLOWED_ERROR_TYPES;
