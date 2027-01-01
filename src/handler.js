// Agiteq ProjectPulse GitHub sync: ingest.
//
// The GitHub App's webhook address points here (API Gateway HTTP API). For
// each delivery this Lambda:
//   1. rejects anything but a POST of a reasonable size
//   2. checks GitHub's signature on the raw body (401 if it fails)
//   3. keeps the events ProjectPulse uses and turns each into a small
//      message (src/messages.js)
//   4. puts the message on the live queue and answers 202
//
// It never touches the database and holds no GitHub token. GitHub expects
// an answer within 10 seconds; this does one queue write. If the queue
// write fails it answers 500, so the delivery shows as failed in GitHub
// and can be redelivered from the app's Advanced settings page.
const { verifySignature } = require('./signature');
const { getWebhookSecret } = require('./secrets');
const { toMessage } = require('./messages');
const logger = require('./logger');

const MAX_BYTES = 5 * 1024 * 1024;
const USED_EVENTS = new Set(['pull_request', 'pull_request_review', 'installation', 'installation_repositories']);

let sqs = null;

// Atlassian's cloud app security requirements ask for HSTS with a max-age of
// at least a year, plus the usual headers that stop a browser sniffing or
// framing an API response.
const SECURITY_HEADERS = {
  'content-type': 'application/json',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

function respond(statusCode, body) {
  return { statusCode, headers: SECURITY_HEADERS, body: JSON.stringify(body) };
}

function header(event, name) {
  const headers = event.headers || {};
  // API Gateway HTTP APIs lower-case header names; be safe either way.
  return headers[name] ?? headers[name.toLowerCase()] ?? Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
}

async function defaultSend(message) {
  const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
  sqs = sqs || new SQSClient({});
  await sqs.send(new SendMessageCommand({
    QueueUrl: process.env.LIVE_QUEUE_URL,
    MessageBody: JSON.stringify(message),
  }));
}

exports.handler = async (event, _context, deps = {}) => {
  const send = deps.send || defaultSend;
  const secretFor = deps.getSecret || (() => getWebhookSecret());

  const method = event.requestContext?.http?.method || event.httpMethod;
  if (method !== 'POST') return respond(405, { error: 'Method not allowed' });

  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64') : Buffer.from(event.body || '', 'utf8');
  if (!raw.length) return respond(400, { error: 'Empty body' });
  if (raw.length > MAX_BYTES) return respond(413, { error: 'Payload too large' });

  const githubEvent = header(event, 'x-github-event');
  const deliveryId = header(event, 'x-github-delivery');

  let secret;
  try {
    secret = await secretFor();
  } catch (err) {
    logger.error('webhook_secret_unavailable', { error: err.message });
    return respond(500, { error: 'Not ready' });
  }
  if (!verifySignature(raw, header(event, 'x-hub-signature-256'), secret)) {
    logger.warn('webhook_bad_signature', { deliveryId, githubEvent });
    return respond(401, { error: 'Invalid signature' });
  }

  if (githubEvent === 'ping') return respond(200, { ok: true });
  if (!USED_EVENTS.has(githubEvent)) return respond(202, { ok: true, ignored: githubEvent || 'unknown' });

  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch (_) {
    return respond(400, { error: 'Invalid JSON' });
  }

  const message = toMessage(githubEvent, payload, deliveryId);
  if (!message) return respond(202, { ok: true, ignored: githubEvent });

  try {
    await send(message);
  } catch (err) {
    logger.error('queue_send_failed', { deliveryId, githubEvent, error: err.message });
    return respond(500, { error: 'Could not queue the event' });
  }
  logger.info('webhook_queued', {
    deliveryId,
    githubEvent,
    action: payload.action,
    installationId: message.installationId,
    type: message.type,
  });
  return respond(202, { ok: true });
};
