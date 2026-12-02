const { getWebhookAdapter, WebhookError } = require('../services/webhookAdapters');
const {
  toSafeDeployment,
  processDeploymentWebhookEvent,
} = require('../services/deploymentService');
const realtimeService = require('../services/realtimeService');

async function handleDeploymentWebhook(req, res) {
  const providerName = req.params?.provider || 'generic';
  const adapter = getWebhookAdapter(providerName);

  if (!adapter) {
    return res.status(400).json({
      success: false,
      message: 'Unsupported deployment webhook provider.',
    });
  }

  if (!Buffer.isBuffer(req.body)) {
    return res.status(400).json({
      success: false,
      message: 'Webhook request must use Content-Type: application/json with a valid body.',
    });
  }

  try {
    // 1. Verify HMAC signature and timestamp window on exact raw bytes BEFORE parsing JSON.
    const normalizedEvent = adapter.parseAndVerify({
      headers: req.headers,
      rawBody: req.body,
      secret: process.env.WEBHOOK_SECRET,
    });

    // 2. Verify Project exists in MongoDB and persist idempotently (owner comes from Project).
    const result = await processDeploymentWebhookEvent(normalizedEvent);

    const safeDeployment = toSafeDeployment(result.deployment);

    // 3. Emit sanitized Socket.IO update strictly to the verified project owner's room.
    if (result.action === 'created' || result.action === 'updated') {
      realtimeService.emitDeploymentUpdated(result.ownerId, result.deployment);
    }

    if (result.action === 'duplicate') {
      return res.status(200).json({
        success: true,
        message: 'Duplicate deployment webhook event ignored.',
        data: {
          duplicate: true,
          deployment: safeDeployment,
        },
      });
    }

    const statusCode = result.action === 'created' ? 201 : 200;
    return res.status(statusCode).json({
      success: true,
      message:
        result.action === 'created'
          ? 'Deployment event recorded.'
          : 'Deployment event updated.',
      data: {
        duplicate: false,
        deployment: safeDeployment,
      },
    });
  } catch (error) {
    if (error instanceof WebhookError) {
      return res.status(error.statusCode).json({
        success: false,
        message: error.message,
      });
    }

    if (error && error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: 'Invalid deployment event data.',
      });
    }

    // Never log webhook signatures, headers, or secret values.
    console.error('Deployment webhook processing error:', error ? error.name || 'Error' : 'Unknown');
    return res.status(500).json({
      success: false,
      message: 'An unexpected error occurred. Please try again later.',
    });
  }
}

module.exports = {
  handleDeploymentWebhook,
};
