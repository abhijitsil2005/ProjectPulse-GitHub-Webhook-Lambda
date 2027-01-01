const crypto = require('crypto');
const jose = require('jose');
const { handler } = require('../src/jira/handler');
const { hashCode } = require('../src/jira/linkCode');
const { safeApiBase } = require('../src/jira/fit');

const APP = 'ari:cloud:ecosystem::app/aaaaaaaa-1111-2222-3333-444444444444';
const INST = 'ari:cloud:ecosystem::installation/11111111-2222-3333-4444-555555555555';
const CLOUD = 'cccccccc-dddd-eeee-ffff-000000000000';
const API = `https://api.atlassian.com/ex/jira/${CLOUD}`;

let privateKey;
let keySet;
let otherKey;

beforeAll(async () => {
  process.env.FORGE_APP_ID = APP;
  const pair = await jose.generateKeyPair('RS256');
  privateKey = pair.privateKey;
  const jwk = { ...(await jose.exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  keySet = jose.createLocalJWKSet({ keys: [jwk] });
  otherKey = (await jose.generateKeyPair('RS256')).privateKey;
});

async function fit(o = {}, key = privateKey) {
  return new jose.SignJWT({
    app: { id: o.appId ?? APP, installationId: o.installationId ?? INST, tenantApiBaseUrl: o.api ?? API },
    context: { cloudId: CLOUD, siteUrl: 'https://acme.atlassian.net' },
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(o.iss ?? 'forge/invocation-token')
    .setAudience(o.aud ?? APP)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? '25s')
    .sign(key);
}

async function call(path, body, { token, system = 'sys-token', method = 'POST' } = {}) {
  const sent = [];
  const sweeps = [];
  const fetched = [];
  const fetchImpl = async (url, opts) => {
    fetched.push({ url, auth: opts.headers.authorization });
    return { ok: true, status: 200, json: async () => ({ id: '10042', key: 'PAY-123', fields: { summary: 'From REST', issuetype: { name: 'Bug' }, status: { name: 'Open', statusCategory: { key: 'new' } }, updated: '2026-12-31T10:00:00.000+0000' } }) };
  };
  const res = await handler({
    rawPath: path,
    requestContext: { http: { method } },
    headers: { authorization: `Bearer ${token ?? await fit()}`, ...(system ? { 'x-forge-oauth-system': system } : {}) },
    body: JSON.stringify(body),
  }, {}, { send: async m => { sent.push(m); }, startSweep: async j => { sweeps.push(j); }, keySet, fetch: fetchImpl });
  return { res, sent, sweeps, fetched, json: JSON.parse(res.body) };
}

const updated = {
  payload: {
    eventType: 'avi:jira:updated:issue',
    issue: { id: '10042', key: 'PAY-123', fields: { summary: 'Card PIN reset', description: 'secret text', issuetype: { name: 'Story' }, status: { name: 'In Review', statusCategory: { key: 'indeterminate' } }, parent: { key: 'PAY-100' }, updated: '2026-12-31T10:00:00.000+0000' } },
  },
};

describe('Forge token', () => {
  test.each([
    ['no token', 'x'],
    ['another app', async () => fit({ aud: 'ari:cloud:ecosystem::app/bbbbbbbb-1111-2222-3333-444444444444' })],
    ['a token claiming our audience but another app id', async () => fit({ appId: 'ari:cloud:ecosystem::app/bbbbbbbb-1111-2222-3333-444444444444' })],
    ['the wrong issuer', async () => fit({ iss: 'someone-else' })],
    ['a key Atlassian did not publish', async () => fit({}, otherKey)],
    ['an expired token', async () => fit({ exp: Math.floor(Date.now() / 1000) - 60 })],
  ])('rejects %s with 401 and queues nothing', async (_label, make) => {
    const token = typeof make === 'function' ? await make() : make;
    const { res, sent } = await call('/jira/events', updated, { token });
    expect(res.statusCode).toBe(401);
    expect(sent).toEqual([]);
  });

  test('only Atlassian API hosts are ever called', () => {
    expect(safeApiBase(API)).toBe(API);
    expect(safeApiBase('https://evil.example.com/ex/jira/x')).toBeNull();
    expect(safeApiBase('http://api.atlassian.com')).toBeNull();
    expect(safeApiBase('https://api.atlassian.com.evil.com')).toBeNull();
  });
});

describe('issue events', () => {
  test('an updated issue is queued with only the kept fields; the site comes from the token', async () => {
    const body = { ...updated, payload: { ...updated.payload, installationId: 'ari:cloud:ecosystem::installation/99999999-0000-0000-0000-000000000000' } };
    const { res, sent } = await call('/jira/events', body);
    expect(res.statusCode).toBe(200);
    expect(sent).toEqual([{
      version: 1, type: 'jira_issue', source: 'webhook', deliveryId: null, installationId: INST, cloudId: CLOUD,
      issue: { id: '10042', key: 'PAY-123', summary: 'Card PIN reset', issueType: 'Story', statusName: 'In Review', statusCategory: 'indeterminate', parentKey: 'PAY-100', updatedAt: '2026-12-31T10:00:00.000Z', deleted: false },
    }]);
    expect(JSON.stringify(sent)).not.toContain('secret text');
  });

  test('an event without the fields reads them from Jira with the app token', async () => {
    const { sent, fetched } = await call('/jira/events', { payload: { eventType: 'avi:jira:created:issue', issue: { id: '10042', key: 'PAY-123' } } });
    expect(fetched).toEqual([{ url: `${API}/rest/api/3/issue/10042?fields=summary,issuetype,status,parent,updated`, auth: 'Bearer sys-token' }]);
    expect(sent[0].issue).toMatchObject({ summary: 'From REST', issueType: 'Bug', statusCategory: 'new' });
  });

  test('a deleted issue is queued with its id and key only', async () => {
    const { sent } = await call('/jira/events', { payload: { eventType: 'avi:jira:deleted:issue', issue: { id: '10042', key: 'PAY-123', fields: { summary: 'x' } } } });
    expect(sent[0].issue).toEqual({ id: '10042', key: 'PAY-123', summary: null, issueType: null, statusName: null, statusCategory: null, parentKey: null, updatedAt: null, deleted: true });
  });

  test('other events are acknowledged and dropped', async () => {
    const { res, sent } = await call('/jira/events', { payload: { eventType: 'avi:jira:commented:issue' } });
    expect(res.statusCode).toBe(200);
    expect(sent).toEqual([]);
  });

  test('a queue failure answers 500 so Forge retries', async () => {
    const res = await handler({
      rawPath: '/jira/events', requestContext: { http: { method: 'POST' } },
      headers: { authorization: `Bearer ${await fit()}` }, body: JSON.stringify(updated),
    }, {}, { send: async () => { throw new Error('down'); }, keySet });
    expect(res.statusCode).toBe(500);
  });
});

describe('link and sweep', () => {
  test('a link code is queued as its hash only', async () => {
    const { res, sent } = await call('/jira/link', { code: 'ab12-cd34-ef56' });
    expect(res.statusCode).toBe(202);
    expect(sent).toEqual([{ version: 1, type: 'jira_link', source: 'webhook', installationId: INST, cloudId: CLOUD, siteUrl: 'https://acme.atlassian.net', codeHash: hashCode('AB12CD34EF56') }]);
    expect(JSON.stringify(sent)).not.toMatch(/AB12/i);
    expect(hashCode('AB12-CD34-EF56')).toBe('52954e5afac93f03fddc2eb8106b7855fe5f6855a88b44910a5f08eb81656a4b');
  });

  test('a code of the wrong length is refused', async () => {
    const { res, sent } = await call('/jira/link', { code: '123' });
    expect(res.statusCode).toBe(400);
    expect(sent).toEqual([]);
  });

  test('the hourly and daily sweeps start with the right window and the app token', async () => {
    const hourly = await call('/jira/sweep/hourly', {});
    expect(hourly.sweeps).toEqual([{ mode: 'jira', installationId: INST, cloudId: CLOUD, apiBaseUrl: API, token: 'sys-token', windowHours: 2 }]);
    const daily = await call('/jira/sweep/daily', {});
    expect(daily.sweeps[0].windowDays).toBe(90);
  });

  test('a sweep without an app token is refused', async () => {
    const { res, sweeps } = await call('/jira/sweep/hourly', {}, { system: null });
    expect(res.statusCode).toBe(400);
    expect(sweeps).toEqual([]);
  });

  test('only POST', async () => {
    expect((await call('/jira/events', {}, { method: 'GET' })).res.statusCode).toBe(405);
  });
});
