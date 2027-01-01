// The one-time link code rule, kept in step with the ProjectPulse app
// (services/jiraLinkCode.js): upper case, letters and digits only, then
// SHA-256. Only the hash leaves this Lambda.
const crypto = require('crypto');

function normalizeCode(code) {
  return String(code || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}

function hashCode(code) {
  return crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');
}

module.exports = { normalizeCode, hashCode };
