// Reads the webhook secret from Secrets Manager and keeps it for 5 minutes,
// so a burst of webhooks doesn't call Secrets Manager for each one, and a
// rotated secret is picked up within 5 minutes.
const TTL_MS = 5 * 60 * 1000;
let cached = null;
let client = null;

async function getWebhookSecret({ now = Date.now(), fetchSecret } = {}) {
  if (cached && cached.expires > now) return cached.value;
  const value = await (fetchSecret || defaultFetch)(process.env.WEBHOOK_SECRET_ARN);
  cached = { value, expires: now + TTL_MS };
  return value;
}

async function defaultFetch(arn) {
  if (!arn) throw new Error('WEBHOOK_SECRET_ARN is not set');
  const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
  client = client || new SecretsManagerClient({});
  const out = await client.send(new GetSecretValueCommand({ SecretId: arn }));
  return out.SecretString;
}

function clearCache() {
  cached = null;
}

module.exports = { getWebhookSecret, clearCache };
