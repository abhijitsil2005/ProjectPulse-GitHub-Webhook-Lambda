// Turns a GitHub App webhook into the small message the processor reads
// (ProjectPulse-DBWriter-Lambda docs/message-contract.md, version 1).
//
// Only the fields ProjectPulse stores are copied. Tokens, URLs other than
// the pull request's own page, and the rest of GitHub's payload are left
// behind, so the queue never holds more than the database will.

const MAX_BODY = 65536;

function repo(r) {
  return r ? { id: r.id, fullName: r.full_name } : null;
}

function pullRequest(pr) {
  return {
    id: pr.id,
    number: pr.number,
    title: pr.title ?? null,
    body: typeof pr.body === 'string' ? pr.body.slice(0, MAX_BODY) : null,
    state: pr.state,
    draft: Boolean(pr.draft),
    merged: Boolean(pr.merged || pr.merged_at),
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    mergedAt: pr.merged_at ?? null,
    closedAt: pr.closed_at ?? null,
    headRef: pr.head?.ref ?? null,
    baseRef: pr.base?.ref ?? null,
    headSha: pr.head?.sha ?? null,
    htmlUrl: pr.html_url ?? null,
    author: pr.user?.login ?? null,
    labels: (pr.labels || []).map(l => l.name).filter(Boolean),
    requestedReviewers: (pr.requested_reviewers || []).map(u => u.login).filter(Boolean),
  };
}

/**
 * Returns the message for one webhook, or null when ProjectPulse has no use
 * for the event (it's acknowledged and dropped).
 */
function toMessage(event, payload, deliveryId) {
  const installationId = payload?.installation?.id;
  if (!installationId) return null;
  const base = { version: 1, source: 'webhook', deliveryId: deliveryId || null, installationId };

  if (event === 'pull_request' && payload.pull_request) {
    return {
      ...base,
      type: 'pull_request',
      repository: repo(payload.repository),
      pullRequest: pullRequest(payload.pull_request),
    };
  }

  if (event === 'pull_request_review' && payload.pull_request && payload.review) {
    return {
      ...base,
      type: 'pull_request',
      repository: repo(payload.repository),
      pullRequest: pullRequest(payload.pull_request),
      review: {
        reviewer: payload.review.user?.login ?? null,
        state: String(payload.review.state || '').toLowerCase(),
        submittedAt: payload.review.submitted_at ?? null,
      },
    };
  }

  if (event === 'installation') {
    return { ...base, type: 'installation', action: payload.action };
  }

  if (event === 'installation_repositories') {
    return {
      ...base,
      type: 'installation_repositories',
      added: (payload.repositories_added || []).map(repo),
      removed: (payload.repositories_removed || []).map(repo),
    };
  }

  return null;
}

module.exports = { toMessage };
