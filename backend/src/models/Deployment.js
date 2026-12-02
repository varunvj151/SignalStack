const mongoose = require('mongoose');
const { isValidHttpUrl } = require('../utils/urlValidator');
const {
  ALLOWED_PROVIDERS,
  ALLOWED_ENVIRONMENTS,
  ALLOWED_STATUSES,
  TERMINAL_STATUSES,
} = require('../config/deploymentConstants');

function isValidOptionalUrl(value) {
  if (value === null || value === undefined) {
    return true;
  }
  return isValidHttpUrl(value);
}

function isValidOptionalCommitSha(value) {
  if (value === null || value === undefined) {
    return true;
  }
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{4,64}$/.test(value);
}

const deploymentSchema = new mongoose.Schema(
  {
    project: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: [true, 'Project reference is required'],
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Owner reference is required'],
    },
    provider: {
      type: String,
      required: [true, 'Provider is required'],
      enum: {
        values: ALLOWED_PROVIDERS,
        message: 'Unsupported deployment provider',
      },
      default: 'generic',
      trim: true,
      lowercase: true,
    },
    deploymentId: {
      type: String,
      required: [true, 'Deployment identifier is required'],
      trim: true,
      minlength: [1, 'Deployment identifier must not be empty'],
      maxlength: [128, 'Deployment identifier must not exceed 128 characters'],
    },
    deploymentUrl: {
      type: String,
      default: null,
      trim: true,
      maxlength: [2048, 'Deployment URL must not exceed 2048 characters'],
      validate: {
        validator: isValidOptionalUrl,
        message: 'Deployment URL must be a valid HTTP or HTTPS URL',
      },
    },
    environment: {
      type: String,
      required: [true, 'Deployment environment is required'],
      enum: {
        values: ALLOWED_ENVIRONMENTS,
        message: 'Deployment environment must be production, preview, staging, or development',
      },
      default: 'production',
      trim: true,
      lowercase: true,
    },
    status: {
      type: String,
      required: [true, 'Deployment status is required'],
      enum: {
        values: ALLOWED_STATUSES,
        message: 'Deployment status must be queued, in_progress, succeeded, failed, or canceled',
      },
    },
    commitSha: {
      type: String,
      default: null,
      trim: true,
      maxlength: [64, 'Commit identifier must not exceed 64 characters'],
      validate: {
        validator: isValidOptionalCommitSha,
        message: 'Commit identifier format is invalid',
      },
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    failureMessage: {
      type: String,
      default: null,
      trim: true,
      maxlength: [500, 'Failure message must not exceed 500 characters'],
    },
    lastDeliveryId: {
      type: String,
      default: null,
      trim: true,
      maxlength: [128, 'Delivery identifier must not exceed 128 characters'],
    },
    processedDeliveryIds: {
      type: [String],
      default: [],
    },
    eventReceivedAt: {
      type: Date,
      required: [true, 'Event received timestamp is required'],
      default: Date.now,
    },
  },
  {
    timestamps: false,
  }
);

// Prevent duplicate Deployment records for the same project + provider + deploymentId,
// allowing clean idempotent status updates across the deployment lifecycle.
deploymentSchema.index(
  { project: 1, provider: 1, deploymentId: 1 },
  { unique: true }
);

// Support ownership-verified paginated deployment feeds (newest first).
deploymentSchema.index({ project: 1, owner: 1, eventReceivedAt: -1, _id: -1 });

// Support status and environment filtered queries per project.
deploymentSchema.index({ project: 1, status: 1, environment: 1, eventReceivedAt: -1 });

// Support duplicate webhook delivery ID detection.
deploymentSchema.index({ project: 1, processedDeliveryIds: 1 });

const Deployment =
  mongoose.models.Deployment || mongoose.model('Deployment', deploymentSchema);

module.exports = Deployment;
module.exports.ALLOWED_PROVIDERS = ALLOWED_PROVIDERS;
module.exports.ALLOWED_ENVIRONMENTS = ALLOWED_ENVIRONMENTS;
module.exports.ALLOWED_STATUSES = ALLOWED_STATUSES;
module.exports.TERMINAL_STATUSES = TERMINAL_STATUSES;
