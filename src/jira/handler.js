// Agiteq ProjectPulse Jira sync: ingest. The Agiteq ProjectPulse Jira app
// (a Forge app, in the ProjectPulse repo's forge-app folder) calls these
// routes through Forge Remote:
//
//   POST /jira/events        Jira issue created / updated / deleted
//   POST /jira/link          a Jira admin pasted a ProjectPulse link code
//   POST /jira/sweep/hourly  scheduled catch-up: issues changed in 2 hours
//   POST /jira/sweep/daily   scheduled deep pass: issues changed in 90 days
//
// Every call must carry a Forge Invocation Token that Atlassian signed for
// our app; the installation and Jira site come only from that token. This
// Lambda never touches the database. It turns each call into a small
// message on the live queue (the processor writes it), or hands a sweep to
// the sweep Lambda. Forge allows 5 seconds per call and retries a failure
// up to 4 times, 60 seconds apart.
const { verifyInvocationToken, InvalidTokenError } = require('./fit');
const { hashCode, normalizeCode } = require('./linkCode');
const { toIssueMessage, fetchIssue, hasFields } = require('./issues');
const logger = require('../logger');

const MAX_BYTES = 256 * 1024;
const ISSUE_EVENTS = {
  'avi:jira:created:issue': 'upsert',
  'avi:jira:updated:issue': 'upsert',
  'avi:jira:deleted:issue': 'delete',
};
const SWEEPS = { '/jira/sweep/hourly': { windowHours: 2 }, '/jira/sweep/daily': { windowDays: 90 } };

let sqs = null;
let lambda = null;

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
  return headers[name] ?? Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
}

async function defaultSend(message) {
  const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
  sqs = sqs || new SQSClient({});
  await sqs.send(new SendMessageCommand({ QueueUrl: process.env.LIVE_QUEUE_URL, MessageBody: JSON.stringify(message) }));
}

// Hands a sweep to the sweep Lambda without waiting for it (an
// asynchronous invoke, which Lambda keeps encrypted). The app token rides
// in that event because the sweep needs it to read Jira; it's valid for at
// least 2 hours and is never logged or saved.
async function defaultStartSweep(job) {
  const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
  lambda = lambda || new LambdaClient({});
  await lambda.send(new InvokeCommand({
    FunctionName: process.env.JIRA_SWEEP_FUNCTION_NAME,
    InvocationType: 'Event',
    Payload: Buffer.from(JSON.stringify(job)),
  }));
}

function parseBody(event) {
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64') : Buffer.from(event.body || '', 'utf8');
  if (raw.length > MAX_BYTES) return { error: respond(413, { error: 'Payload too large' }) };
  if (!raw.length) return { body: {} };
  try {
    return { body: JSON.parse(raw.toString('utf8')) };
  } catch (_) {
    return { error: respond(400, { error: 'Invalid JSON' }) };
  }
}

async function handleIssueEvent({ site, body, systemToken, send, fetchImpl }) {
  // Forge wraps the event in { payload: ... }; accept it bare too.
  const ev = body && typeof body.payload === 'object' ? body.payload : body;
  const eventType = ev?.eventType;
  if (eventType && /^avi:forge:uninstalled:app$/.test(eventType)) {
    await send({ version: 1, type: 'jira_uninstall', source: 'webhook', installationId: site.installationId });
    return respond(200, { ok: true });
  }
  const kind = ISSUE_EVENTS[eventType];
  if (!kind) return respond(200, { ok: true, ignored: eventType || 'unknown' });

  const base = { installationId: site.installationId, cloudId: site.cloudId, source: 'webhook' };
  let issue = ev.issue;
  if (kind === 'upsert' && !hasFields(issue) && issue?.id != null) {
    // The event didn't carry the fields ProjectPulse keeps; read them.
    issue = await fetchIssue({ apiBaseUrl: site.apiBaseUrl, token: systemToken, issueId: issue.id, fetchImpl });
    if (!issue) return respond(200, { ok: true, ignored: 'issue_not_found' });
  }
  const message = toIssueMessage(base, issue, { deleted: kind === 'delete' });
  if (!message) return respond(200, { ok: true, ignored: 'no_issue' });
  await send(message);
  logger.info('jira_event_queued', { eventType, installationId: site.installationId, key: message.issue.key });
  return respond(200, { ok: true });
}

async function handleLink({ site, body, send }) {
  const code = normalizeCode(body?.code);
  if (code.length !== 12) return respond(400, { error: 'That doesn\'t look like a ProjectPulse link code. Make a new one in ProjectPulse, Admin → Jira.' });
  await send({
    version: 1,
    type: 'jira_link',
    source: 'webhook',
    installationId: site.installationId,
    cloudId: site.cloudId,
    siteUrl: site.siteUrl,
    codeHash: hashCode(code),
  });
  logger.info('jira_link_queued', { installationId: site.installationId });
  return respond(202, {
    ok: true,
    message: 'Code sent. Your Jira site shows in ProjectPulse under Admin → Jira within a minute if the code was valid.',
  });
}

async function handleSweep({ site, path, systemToken, startSweep }) {
  if (!systemToken) return respond(400, { error: 'No app token on this call' });
  if (!site.apiBaseUrl) return respond(400, { error: 'No Jira address on this call' });
  await startSweep({
    mode: 'jira',
    installationId: site.installationId,
    cloudId: site.cloudId,
    apiBaseUrl: site.apiBaseUrl,
    token: systemToken,
    ...SWEEPS[path],
  });
  logger.info('jira_sweep_started', { installationId: site.installationId, ...SWEEPS[path] });
  return respond(202, { ok: true });
}

exports.handler = async (event, _context, deps = {}) => {
  const send = deps.send || defaultSend;
  const startSweep = deps.startSweep || defaultStartSweep;
  const method = event.requestContext?.http?.method || event.httpMethod;
  const path = event.rawPath || event.requestContext?.http?.path || event.path || '';
  if (method !== 'POST') return respond(405, { error: 'Method not allowed' });

  let site;
  try {
    site = await verifyInvocationToken(header(event, 'authorization'), { keySet: deps.keySet });
  } catch (err) {
    if (err instanceof InvalidTokenError) {
      logger.warn('jira_bad_token', { path, reason: err.reason });
      return respond(401, { error: 'Invalid token' });
    }
    logger.error('jira_token_check_failed', { path, error: err.message });
    return respond(500, { error: 'Not ready' });
  }

  const parsed = parseBody(event);
  if (parsed.error) return parsed.error;
  const systemToken = header(event, 'x-forge-oauth-system') || null;

  try {
    if (path === '/jira/events') {
      return await handleIssueEvent({ site, body: parsed.body, systemToken, send, fetchImpl: deps.fetch });
    }
    if (path === '/jira/link') return await handleLink({ site, body: parsed.body, send });
    if (SWEEPS[path]) return await handleSweep({ site, path, systemToken, startSweep });
    return respond(404, { error: 'Not found' });
  } catch (err) {
    // A 500 makes Forge retry the call later.
    logger.error('jira_call_failed', { path, installationId: site.installationId, error: err.message });
    return respond(500, { error: 'Could not take the call' });
  }
};
