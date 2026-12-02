const Deployment = require('../models/Deployment');
const { TERMINAL_STATUSES } = require('../config/deploymentConstants');
const Project = require('../models/Project');
const { WebhookError } = require('./webhookAdapters');

function toSafeDeployment(deployment) {
  if (!deployment) {
    return null;
  }

  return {
    id: deployment._id,
    project: deployment.project,
    provider: deployment.provider,
    deploymentId: deployment.deploymentId,
    deploymentUrl: deployment.deploymentUrl ?? null,
    environment: deployment.environment,
    status: deployment.status,
    commitSha: deployment.commitSha ?? null,
    startedAt: deployment.startedAt ?? null,
    completedAt: deployment.completedAt ?? null,
    failureMessage: deployment.failureMessage ?? null,
    eventReceivedAt: deployment.eventReceivedAt,
  };
}

function sameOptionalValue(a, b) {
  return (a ?? null) === (b ?? null);
}

function hasMeaningfulChange(existing, event) {
  if (existing.status !== event.status) {
    return true;
  }
  if (event.deploymentUrl && !sameOptionalValue(existing.deploymentUrl, event.deploymentUrl)) {
    return true;
  }
  if (event.commitSha && !sameOptionalValue(existing.commitSha, event.commitSha)) {
    return true;
  }
  if (event.failureMessage && !sameOptionalValue(existing.failureMessage, event.failureMessage)) {
    return true;
  }
  return false;
}

async function applyUpdateToExisting(DeploymentModel, existing, event, receivedAt) {
  if (
    event.deliveryId &&
    (existing.lastDeliveryId === event.deliveryId ||
      (Array.isArray(existing.processedDeliveryIds) &&
        existing.processedDeliveryIds.includes(event.deliveryId)))
  ) {
    return { action: 'duplicate', deployment: existing };
  }

  // Never allow stale queued/in_progress retries to revert an already completed deployment.
  if (TERMINAL_STATUSES.has(existing.status) && !TERMINAL_STATUSES.has(event.status)) {
    return { action: 'duplicate', deployment: existing };
  }

  const changed = hasMeaningfulChange(existing, event);
  if (!changed) {
    if (event.deliveryId) {
      await DeploymentModel.findOneAndUpdate(
        { _id: existing._id },
        {
          $set: { lastDeliveryId: event.deliveryId },
          $push: { processedDeliveryIds: { $each: [event.deliveryId], $slice: -20 } },
        },
        { returnDocument: 'after' }
      );
    }
    return { action: 'duplicate', deployment: existing };
  }

  const nextSet = {
    status: event.status,
    eventReceivedAt: receivedAt,
  };

  if (event.deploymentUrl) {
    nextSet.deploymentUrl = event.deploymentUrl;
  }
  if (event.commitSha) {
    nextSet.commitSha = event.commitSha;
  }
  if (event.status === 'failed' && event.failureMessage) {
    nextSet.failureMessage = event.failureMessage;
  } else if (event.status === 'succeeded') {
    nextSet.failureMessage = null;
  }
  if (!existing.startedAt && (event.startedAt || event.status === 'in_progress')) {
    nextSet.startedAt = event.startedAt || receivedAt;
  }
  if (TERMINAL_STATUSES.has(event.status)) {
    nextSet.completedAt = event.completedAt || existing.completedAt || receivedAt;
  }

  const updateDoc = { $set: nextSet };
  if (event.deliveryId) {
    nextSet.lastDeliveryId = event.deliveryId;
    updateDoc.$push = { processedDeliveryIds: { $each: [event.deliveryId], $slice: -20 } };
  }

  const updated = await DeploymentModel.findOneAndUpdate(
    { _id: existing._id },
    updateDoc,
    { returnDocument: 'after', runValidators: true }
  );

  return { action: 'updated', deployment: updated || existing };
}

/**
 * Validates project existence in MongoDB, derives owner server-side from the
 * verified Project record, and persists or idempotently updates the Deployment.
 */
async function processDeploymentWebhookEvent(event, deps = {}) {
  const ProjectModel = deps.ProjectModel || Project;
  const DeploymentModel = deps.DeploymentModel || Deployment;
  const receivedAt = deps.now ? new Date(deps.now) : new Date();

  const project = await ProjectModel.findById(event.projectId);
  if (!project) {
    throw new WebhookError('Target project not found.', 404, 'PROJECT_NOT_FOUND');
  }

  const filter = {
    project: project._id,
    provider: event.provider,
    deploymentId: event.deploymentId,
  };

  const existing = await DeploymentModel.findOne(filter);
  if (existing) {
    const result = await applyUpdateToExisting(DeploymentModel, existing, event, receivedAt);
    return {
      ...result,
      ownerId: project.owner,
    };
  }

  const startedAt =
    event.startedAt || (event.status === 'in_progress' || TERMINAL_STATUSES.has(event.status) ? receivedAt : null);
  const completedAt = TERMINAL_STATUSES.has(event.status) ? event.completedAt || receivedAt : null;

  try {
    const created = await DeploymentModel.create({
      project: project._id,
      owner: project.owner,
      provider: event.provider,
      deploymentId: event.deploymentId,
      deploymentUrl: event.deploymentUrl ?? null,
      environment: event.environment,
      status: event.status,
      commitSha: event.commitSha ?? null,
      startedAt,
      completedAt,
      failureMessage: event.failureMessage ?? null,
      lastDeliveryId: event.deliveryId ?? null,
      processedDeliveryIds: event.deliveryId ? [event.deliveryId] : [],
      eventReceivedAt: receivedAt,
    });

    return {
      action: 'created',
      deployment: created,
      ownerId: project.owner,
    };
  } catch (error) {
    // Handle concurrent webhook delivery races against the unique index safely.
    if (error && error.code === 11000) {
      const raced = await DeploymentModel.findOne(filter);
      if (raced) {
        const result = await applyUpdateToExisting(DeploymentModel, raced, event, receivedAt);
        return {
          ...result,
          ownerId: project.owner,
        };
      }
    }
    throw error;
  }
}

module.exports = {
  toSafeDeployment,
  processDeploymentWebhookEvent,
};
