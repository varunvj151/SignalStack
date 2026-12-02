const ALLOWED_PROVIDERS = ['generic'];
const ALLOWED_ENVIRONMENTS = ['production', 'preview', 'staging', 'development'];
const ALLOWED_STATUSES = ['queued', 'in_progress', 'succeeded', 'failed', 'canceled'];
const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'canceled']);

module.exports = {
  ALLOWED_PROVIDERS,
  ALLOWED_ENVIRONMENTS,
  ALLOWED_STATUSES,
  TERMINAL_STATUSES,
};
