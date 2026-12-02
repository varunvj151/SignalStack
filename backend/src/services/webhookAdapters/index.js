const genericAdapter = require('./genericAdapter');

const ADAPTERS = {
  generic: genericAdapter,
};

function getWebhookAdapter(providerName = 'generic') {
  if (typeof providerName !== 'string') {
    return null;
  }
  const key = providerName.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ADAPTERS, key) ? ADAPTERS[key] : null;
}

module.exports = {
  ADAPTERS,
  getWebhookAdapter,
  WebhookError: genericAdapter.WebhookError,
};
