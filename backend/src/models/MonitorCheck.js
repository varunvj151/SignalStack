// src/models/MonitorCheck.js
// Mongoose schema and model storing individual monitoring health-check results.
//
// Security note: Only safe, bounded error categories (errorType) and numeric
// telemetry are stored — never raw network error messages, stack traces,
// resolved internal IPs, or response bodies.

const mongoose = require('mongoose');

const ALLOWED_ERROR_TYPES = [
  'dns_error',
  'timeout',
  'connection_error',
  'http_error',
  'request_error',
  null,
];

const monitorCheckSchema = new mongoose.Schema(
  {
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: [true, 'Project reference is required'],
      index: true,
    },
    checkedAt: {
      type: Date,
      required: [true, 'checkedAt timestamp is required'],
      default: Date.now,
    },
    status: {
      type: String,
      required: [true, 'Health status is required'],
      enum: {
        values: ['up', 'down'],
        message: 'Status must be either up or down',
      },
    },
    statusCode: {
      type: Number,
      default: null,
      min: [100, 'HTTP status code must be at least 100'],
      max: [599, 'HTTP status code must not exceed 599'],
    },
    responseTimeMs: {
      type: Number,
      default: null,
      min: [0, 'Response time must be non-negative'],
    },
    isReachable: {
      type: Boolean,
      required: [true, 'isReachable flag is required'],
    },
    errorType: {
      type: String,
      enum: {
        values: ALLOWED_ERROR_TYPES,
        message: 'Invalid errorType category',
      },
      default: null,
    },
    executionId: {
      type: String,
      default: null,
      trim: true,
      maxlength: [128, 'Execution identifier must not exceed 128 characters'],
      set: (value) => {
        if (typeof value !== 'string') {
          return null;
        }
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      },
    },
  },
  {
    timestamps: false,
  }
);

// Supports fast newest-first history queries per project.
monitorCheckSchema.index({ project: 1, checkedAt: -1 });

// Guarantees at most one persisted check per project per scheduled executionId
// while excluding legacy documents and manual checks (executionId: null).
monitorCheckSchema.index(
  { project: 1, executionId: 1 },
  {
    unique: true,
    partialFilterExpression: { executionId: { $type: 'string' } },
  }
);

const MonitorCheck =
  mongoose.models.MonitorCheck || mongoose.model('MonitorCheck', monitorCheckSchema);

module.exports = MonitorCheck;
