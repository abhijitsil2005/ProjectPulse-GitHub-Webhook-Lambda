// Checks the Forge Invocation Token (FIT) Atlassian sends with every call
// from the Agiteq ProjectPulse Jira app: signed by Atlassian's published
// keys, issued by forge/invocation-token, for our app only. Only a token
// that checks out says which Jira installation and site a call is for;
// nothing in the request body can.
const jose = require('jose');

const JWKS_URL = 'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json';
const ISSUER = 'forge/invocation-token';
const APP_ID_RE = /^ari:cloud:ecosystem::app\/[0-9a-f-]{36}$/;
const INSTALLATION_RE = /^ari:cloud:ecosystem::installation\/[0-9a-f-]{36}$/;
const CLOUD_ID_RE = /^[0-9a-f-]{36}$/;

let jwks = null;

class InvalidTokenError extends Error {
  constructor(reason) {
    super(`Invalid Forge token: ${reason}`);
    this.name = 'InvalidTokenError';
    this.reason = reason;
  }
}

function appId() {
  const id = process.env.FORGE_APP_ID || '';
  if (!APP_ID_RE.test(id)) throw new Error('FORGE_APP_ID is not set to the Forge app id');
  return id;
}

// Product API calls go only to Atlassian's own hosts, taken from the
// checked token, never from the request body.
function safeApiBase(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch (_) { return null; }
  const host = url.hostname.toLowerCase();
  const atlassian = host === 'api.atlassian.com' || host.endsWith('.atlassian.com') || host.endsWith('.atlassian.net');
  if (url.protocol !== 'https:' || !atlassian || url.username || url.password || url.port) return null;
  return url.toString().replace(/\/+$/, '');
}

/**
 * Returns { installationId, cloudId, siteUrl, apiBaseUrl } from a checked
 * token, or throws InvalidTokenError.
 */
async function verifyInvocationToken(authorization, { keySet } = {}) {
  const match = /^Bearer\s+(.+)$/i.exec(String(authorization || ''));
  if (!match) throw new InvalidTokenError('missing bearer token');
  const expected = appId();
  if (!keySet) jwks = jwks || jose.createRemoteJWKSet(new URL(JWKS_URL));
  let payload;
  try {
    ({ payload } = await jose.jwtVerify(match[1], keySet || jwks, { issuer: ISSUER, audience: expected }));
  } catch (err) {
    throw new InvalidTokenError(err.code || 'verification failed');
  }
  // Atlassian asks remotes to match app.id against a trusted value too.
  if (payload.app?.id !== expected) throw new InvalidTokenError('app id mismatch');
  const installationId = payload.app?.installationId;
  if (!INSTALLATION_RE.test(String(installationId || ''))) throw new InvalidTokenError('no installation id');
  const cloudId = payload.context?.cloudId
    || (payload.app?.installation?.contexts || []).find(c => c && c.cloudId)?.cloudId;
  if (!CLOUD_ID_RE.test(String(cloudId || ''))) throw new InvalidTokenError('no Jira site id');
  const siteUrl = typeof payload.context?.siteUrl === 'string' ? payload.context.siteUrl.replace(/\/+$/, '') : null;
  return {
    installationId,
    cloudId,
    siteUrl: siteUrl && /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.(?:atlassian\.net|jira\.com)$/.test(siteUrl) ? siteUrl : null,
    apiBaseUrl: safeApiBase(payload.app?.tenantApiBaseUrl || payload.app?.apiBaseUrl),
  };
}

module.exports = { verifyInvocationToken, InvalidTokenError, safeApiBase, ISSUER };
