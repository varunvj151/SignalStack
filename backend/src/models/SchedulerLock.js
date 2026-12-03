const mongoose = require('mongoose');

const schedulerLockSchema = new mongoose.Schema(
  {
    lockKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    holderId: {
      type: String,
      default: null,
      trim: true,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    leaseGeneration: {
      type: Number,
      default: 0,
      min: 0,
    },
    writeSequence: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastCompletedAt: {
      type: Date,
      default: null,
    },
    lastExecutionId: {
      type: String,
      default: null,
      trim: true,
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

const SchedulerLock =
  mongoose.models.SchedulerLock || mongoose.model('SchedulerLock', schedulerLockSchema);

module.exports = SchedulerLock;
