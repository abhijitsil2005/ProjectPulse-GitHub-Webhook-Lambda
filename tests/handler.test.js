const crypto = require('crypto');
const { handler } = require('../src/handler');
const { verifySignature } = require('../src/signature');
const { getWebhookSecret, clearCache } = require('../src/secrets');
const p = require('./fixtures/payloads');

const SECRET = 'whsec-test';
const sign = (body, secret = SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

function request(githubEvent, payload, { secret = SECRET, method = 'POST', base64 = false, signature } = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return {
    requestContext: { http: { method } },
    headers: {
      'x-github-event': githubEvent,
      'x-github-delivery': 'delivery-1',
      'x-hub-signature-256': signature ?? sign(body, secret),
      'content-type': 'application/json',
    },
    body: base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: base64,
  };
}

function deps() {
  const sent = [];
  return { sent, send: async m => { sent.push(m); }, getSecret: async () => SECRET };
}

test('a signed pull request webhook is queued and answered 202', async () => {
  const d = deps();
  const res = await handler(request('pull_request', p.pullRequestOpened), {}, d);
  expect(res.statusCode).toBe(202);
  expect(d.sent).toHaveLength(1);
  expect(d.sent[0]).toMatchObject({ type: 'pull_request', installationId: 12345678, deliveryId: 'delivery-1' });
});

test('base64 bodies from API Gateway are checked on the original bytes', async () => {
  const d = deps();
  const res = await handler(request('pull_request', p.pullRequestOpened, { base64: true }), {}, d);
  expect(res.statusCode).toBe(202);
  expect(d.sent).toHaveLength(1);
});

test.each([
  ['a wrong secret', { secret: 'other' }],
  ['no signature', { signature: '' }],
  ['a sha1 signature', { signature: 'sha1=abc' }],
])('%s is refused with 401 and nothing is queued', async (_n, opts) => {
  const d = deps();
  const res = await handler(request('pull_request', p.pullRequestOpened, opts), {}, d);
  expect(res.statusCode).toBe(401);
  expect(d.sent).toHaveLength(0);
});

test('a body changed after signing is refused', async () => {
  const d = deps();
  const req = request('pull_request', p.pullRequestOpened);
  req.body = req.body.replace('Add login', 'Add logout');
  expect((await handler(req, {}, d)).statusCode).toBe(401);
});

test('ping answers 200; unused events answer 202 without queueing', async () => {
  const d = deps();
  expect((await handler(request('ping', { zen: 'hi' }), {}, d)).statusCode).toBe(200);
  expect((await handler(request('push', p.push), {}, d)).statusCode).toBe(202);
  expect(d.sent).toHaveLength(0);
});

test('installation events are queued for the processor', async () => {
  const d = deps();
  await handler(request('installation', p.installationDeleted), {}, d);
  await handler(request('installation_repositories', p.reposChanged), {}, d);
  expect(d.sent.map(m => m.type)).toEqual(['installation', 'installation_repositories']);
});

test('only POST, not empty, not oversized', async () => {
  const d = deps();
  expect((await handler(request('pull_request', p.pullRequestOpened, { method: 'GET' }), {}, d)).statusCode).toBe(405);
  expect((await handler({ ...request('pull_request', ''), body: '' }, {}, d)).statusCode).toBe(400);
  const big = 'x'.repeat(5 * 1024 * 1024 + 1);
  expect((await handler(request('pull_request', big), {}, d)).statusCode).toBe(413);
});

test('a queue failure answers 500 so GitHub shows the delivery as failed', async () => {
  const d = deps();
  d.send = async () => { throw new Error('SQS down'); };
  expect((await handler(request('pull_request', p.pullRequestOpened), {}, d)).statusCode).toBe(500);
});

test('a missing secret answers 500 and checks nothing', async () => {
  const d = deps();
  d.getSecret = async () => { throw new Error('denied'); };
  expect((await handler(request('pull_request', p.pullRequestOpened), {}, d)).statusCode).toBe(500);
  expect(d.sent).toHaveLength(0);
});

test('verifySignature is strict', () => {
  const body = Buffer.from('{}');
  expect(verifySignature(body, sign('{}'), SECRET)).toBe(true);
  expect(verifySignature(body, sign('{}'), '')).toBe(false);
  expect(verifySignature(body, sign('{}').slice(0, -1), SECRET)).toBe(false);
  expect(verifySignature(body, undefined, SECRET)).toBe(false);
});

test('the secret is read once and kept for 5 minutes', async () => {
  clearCache();
  let calls = 0;
  const fetchSecret = async () => { calls += 1; return 's'; };
  await getWebhookSecret({ now: 0, fetchSecret });
  await getWebhookSecret({ now: 60_000, fetchSecret });
  expect(calls).toBe(1);
  await getWebhookSecret({ now: 5 * 60_000 + 1, fetchSecret });
  expect(calls).toBe(2);
});
