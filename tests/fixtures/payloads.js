// Trimmed GitHub webhook payloads, in the shape GitHub sends them.
const installation = { id: 12345678 };
const repository = { id: 987654, full_name: 'acme-org/web', private: true };

const pr = {
  id: 1122334455,
  number: 42,
  title: 'Add login',
  body: 'Adds login',
  state: 'open',
  draft: false,
  merged: false,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-02T10:00:00Z',
  merged_at: null,
  closed_at: null,
  head: { ref: 'feature/login', sha: 'abc123', repo: { full_name: 'acme-org/web' } },
  base: { ref: 'main', repo: { full_name: 'acme-org/web' } },
  html_url: 'https://github.com/acme-org/web/pull/42',
  url: 'https://api.github.com/repos/acme-org/web/pulls/42',
  user: { login: 'dev1', id: 1 },
  labels: [{ name: 'feature', color: 'fff' }],
  requested_reviewers: [{ login: 'rev1' }],
};

module.exports = {
  pullRequestOpened: { action: 'opened', number: 42, pull_request: pr, repository, installation, sender: { login: 'dev1' } },
  pullRequestMerged: {
    action: 'closed',
    pull_request: { ...pr, state: 'closed', merged: true, merged_at: '2026-12-04T00:00:00Z', closed_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z' },
    repository,
    installation,
  },
  reviewApproved: {
    action: 'submitted',
    review: { id: 1, user: { login: 'rev2' }, state: 'APPROVED', submitted_at: '2026-12-03T09:00:00Z', body: 'lgtm' },
    pull_request: pr,
    repository,
    installation,
  },
  installationDeleted: { action: 'deleted', installation: { ...installation, account: { login: 'acme-org' } } },
  reposChanged: {
    action: 'added',
    installation,
    repositories_added: [{ id: 1, full_name: 'acme-org/api' }],
    repositories_removed: [{ id: 2, full_name: 'acme-org/old' }],
  },
  push: { ref: 'refs/heads/main', installation, repository },
};
