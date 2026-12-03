// src/config/database.js
// Responsible for establishing, verifying, and closing the MongoDB connection.

const mongoose = require('mongoose');

let cachedReplicaSetSupport = null;

function isExternalSchedulerConfigured(env = process.env) {
  if (
    typeof env.MONITOR_SCHEDULER_MODE === 'string' &&
    env.MONITOR_SCHEDULER_MODE.trim().toLowerCase() === 'external'
  ) {
    return true;
  }

  if (typeof env.ENABLE_INTERNAL_SCHEDULER === 'string') {
    const flag = env.ENABLE_INTERNAL_SCHEDULER.trim().toLowerCase();
    if (flag === 'false' || flag === '0' || flag === 'no' || flag === 'off') {
      return true;
    }
  }

  return false;
}

/**
 * Queries the active MongoDB connection topology to determine whether multi-document
 * ACID transactions (replica set / mongos) are supported.
 */
async function isReplicaSetTopology(connection = mongoose.connection) {
  if (!connection || connection.readyState !== 1) {
    return false;
  }

  if (connection.db && typeof connection.db.admin === 'function') {
    try {
      const admin = connection.db.admin();
      const info = await admin.command({ hello: 1 });
      if (info && (info.setName || info.msg === 'isdbgrid')) {
        return true;
      }
      return false;
    } catch {
      try {
        const admin = connection.db.admin();
        const legacyInfo = await admin.command({ isMaster: 1 });
        return Boolean(legacyInfo && (legacyInfo.setName || legacyInfo.msg === 'isdbgrid'));
      } catch {
        // Fall back cleanly to driver topology inspection if admin command is unavailable.
      }
    }
  }

  const client = typeof connection.getClient === 'function' ? connection.getClient() : connection.client;
  const topologyType = client?.topology?.description?.type;
  return (
    topologyType === 'ReplicaSetWithPrimary' ||
    topologyType === 'ReplicaSetNoPrimary' ||
    topologyType === 'Sharded'
  );
}

function getCachedReplicaSetSupport() {
  return cachedReplicaSetSupport === true;
}

function setCachedReplicaSetSupport(value) {
  cachedReplicaSetSupport = value === null ? null : Boolean(value);
}

function keyMatches(indexKey, expectedEntries) {
  if (!indexKey || typeof indexKey !== 'object') {
    return false;
  }
  const actualKeys = Object.keys(indexKey);
  if (actualKeys.length !== expectedEntries.length) {
    return false;
  }
  return expectedEntries.every(([field, order], idx) => actualKeys[idx] === field && indexKey[field] === order);
}

/**
 * Explicitly creates missing indexes for application models (without blindly dropping
 * existing indexes via syncIndexes()) and verifies critical uniqueness guarantees
 * directly via collection.listIndexes().
 */
async function ensureAndVerifyRequiredIndexes(connection = mongoose.connection) {
  if (!connection || connection.readyState !== 1) {
    throw new Error('Cannot verify MongoDB indexes while database is disconnected.');
  }

  // Lazy-require models here so index rules apply only after MongoDB connection is active.
  const User = require('../models/User');
  const Project = require('../models/Project');
  const MonitorCheck = require('../models/MonitorCheck');
  const Incident = require('../models/Incident');
  const Deployment = require('../models/Deployment');
  const SchedulerLock = require('../models/SchedulerLock');
  const MonitorCycleRun = require('../models/MonitorCycleRun');

  const models = [
    User,
    Project,
    MonitorCheck,
    Incident,
    Deployment,
    SchedulerLock,
    MonitorCycleRun,
  ];

  for (const Model of models) {
    if (Model && typeof Model.createIndexes === 'function') {
      await Model.createIndexes();
    }
  }

  const lockIndexes = await SchedulerLock.collection.listIndexes().toArray();
  const hasLockUniqueIndex = lockIndexes.some(
    (idx) => idx.unique === true && keyMatches(idx.key, [['lockKey', 1]])
  );
  if (!hasLockUniqueIndex) {
    throw new Error('Required unique index { lockKey: 1 } is missing on SchedulerLock.');
  }

  const checkIndexes = await MonitorCheck.collection.listIndexes().toArray();
  const hasCheckExecutionUniqueIndex = checkIndexes.some(
    (idx) =>
      idx.unique === true &&
      keyMatches(idx.key, [
        ['project', 1],
        ['executionId', 1],
      ]) &&
      idx.partialFilterExpression?.executionId?.$type === 'string'
  );
  if (!hasCheckExecutionUniqueIndex) {
    throw new Error(
      'Required unique partial index { project: 1, executionId: 1 } is missing on MonitorCheck.'
    );
  }

  const incidentIndexes = await Incident.collection.listIndexes().toArray();
  const hasOpenIncidentUniqueIndex = incidentIndexes.some(
    (idx) =>
      idx.unique === true &&
      keyMatches(idx.key, [['project', 1]]) &&
      idx.partialFilterExpression?.status === 'open'
  );
  if (!hasOpenIncidentUniqueIndex) {
    throw new Error(
      'Required unique partial open-incident index { project: 1 } is missing on Incident.'
    );
  }

  return {
    lockUniqueIndex: true,
    checkExecutionUniqueIndex: true,
    openIncidentUniqueIndex: true,
  };
}

/**
 * Connects to MongoDB using process.env.MONGODB_URI, ensures and verifies critical unique
 * indexes, and enforces replica-set transaction availability for production external scheduling.
 *
 * @returns {Promise<typeof mongoose>}
 */
async function connectDatabase() {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error(
      'MONGODB_URI environment variable is not set. ' +
        'Create a backend/.env file based on backend/.env.example.'
    );
  }

  try {
    const connection = await mongoose.connect(uri);
    const conn = connection.connection || mongoose.connection;
    console.log(`MongoDB connected successfully (host: ${conn.host})`);

    await ensureAndVerifyRequiredIndexes(conn);

    const replicaSetSupported = await isReplicaSetTopology(conn);
    setCachedReplicaSetSupport(replicaSetSupported);

    if (
      isExternalSchedulerConfigured(process.env) &&
      process.env.NODE_ENV === 'production' &&
      !replicaSetSupported
    ) {
      await mongoose.disconnect();
      setCachedReplicaSetSupport(null);
      throw new Error(
        'Production external scheduler mode requires a MongoDB replica set for ACID transactions.'
      );
    }

    return connection;
  } catch (error) {
    console.error(`MongoDB initialization error: ${error.message}`);
    if (mongoose.connection && mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => {});
    }
    setCachedReplicaSetSupport(null);
    throw error;
  }
}

/**
 * Closes the active Mongoose/MongoDB connection cleanly during shutdown.
 *
 * @returns {Promise<void>}
 */
async function disconnectDatabase() {
  setCachedReplicaSetSupport(null);
  if (mongoose.connection && mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('MongoDB disconnected cleanly.');
  }
}

module.exports = {
  connectDatabase,
  disconnectDatabase,
  isReplicaSetTopology,
  ensureAndVerifyRequiredIndexes,
  isExternalSchedulerConfigured,
  getCachedReplicaSetSupport,
  setCachedReplicaSetSupport,
};
