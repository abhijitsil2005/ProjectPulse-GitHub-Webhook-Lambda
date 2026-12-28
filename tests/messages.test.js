const { toMessage } = require('../src/messages');
const { parseMessage } = require('./fixtures/processor-contract');
const p = require('./fixtures/payloads');

test.each([
  ['pull_request', p.pullRequestOpened],
  ['pull_request', p.pullRequestMerged],
  ['pull_request_review', p.reviewApproved],
  ['installation', p.installationDeleted],
  ['installation_repositories', p.reposChanged],
])('a %s webhook becomes a message the processor accepts', (event, payload) => {
  const msg = toMessage(event, payload, 'delivery-1');
  expect(() => parseMessage(JSON.stringify(msg))).not.toThrow();
  expect(msg.installationId).toBe(12345678);
  expect(msg.deliveryId).toBe('delivery-1');
});

test('a pull request message carries only what ProjectPulse stores', () => {
  const msg = toMessage('pull_request', p.pullRequestOpened, 'd');
  expect(msg).toEqual({
    version: 1, source: 'webhook', deliveryId: 'd', installationId: 12345678, type: 'pull_request',
    repository: { id: 987654, fullName: 'acme-org/web' },
    pullRequest: {
      id: 1122334455, number: 42, title: 'Add login', body: 'Adds login', state: 'open', draft: false, merged: false,
      createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-02T10:00:00Z', mergedAt: null, closedAt: null,
      headRef: 'feature/login', baseRef: 'main', headSha: 'abc123', htmlUrl: 'https://github.com/acme-org/web/pull/42',
      author: 'dev1', labels: ['feature'], requestedReviewers: ['rev1'],
    },
  });
  expect(JSON.stringify(msg)).not.toMatch(/api\.github\.com|sender/);
});

test('a merged pull request and an approving review', () => {
  expect(toMessage('pull_request', p.pullRequestMerged).pullRequest).toMatchObject({ merged: true, state: 'closed', mergedAt: '2026-12-04T00:00:00Z' });
  expect(toMessage('pull_request_review', p.reviewApproved).review).toEqual({ reviewer: 'rev2', state: 'approved', submittedAt: '2026-12-03T09:00:00Z' });
});

test('a very long description is cut to 64 KB', () => {
  const payload = { ...p.pullRequestOpened, pull_request: { ...p.pullRequestOpened.pull_request, body: 'x'.repeat(100000) } };
  expect(toMessage('pull_request', payload).pullRequest.body).toHaveLength(65536);
});

test('events ProjectPulse does not use, or without an installation, give no message', () => {
  expect(toMessage('push', p.push)).toBeNull();
  expect(toMessage('pull_request', { ...p.pullRequestOpened, installation: undefined })).toBeNull();
});
