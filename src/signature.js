// GitHub signs every webhook with the app's webhook secret: the
// X-Hub-Signature-256 header is "sha256=" + HMAC-SHA256 of the raw body.
// The comparison is constant-time, and it runs on the exact bytes GitHub
// sent, before anything parses them.
const crypto = require('crypto');

function verifySignature(rawBody, header, secret) {
  if (!secret || typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
  const given = Buffer.from(header);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

module.exports = { verifySignature };
