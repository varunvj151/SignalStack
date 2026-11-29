// src/utils/urlValidator.js
// Shared HTTP/HTTPS URL validation helper used by both the Project Mongoose
// schema and projectController so validation rules stay consistent.

/**
 * Checks whether a value is a trimmed, non-empty HTTP or HTTPS URL.
 *
 * Rejects missing values, non-strings, embedded whitespace, and unsafe or
 * non-HTTP schemes such as ftp:, file:, or javascript:.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isValidHttpUrl(value) {
  if (typeof value !== 'string') {
    return false;
  }

  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.length > 2048) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    const isHttpProtocol = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const hasValidHostname = Boolean(parsed.hostname) && parsed.hostname !== '.' && parsed.hostname !== '..';
    return isHttpProtocol && hasValidHostname;
  } catch {
    return false;
  }
}

module.exports = { isValidHttpUrl };
