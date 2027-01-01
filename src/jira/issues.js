// Turns a Jira issue (from a Forge event or Jira's REST API) into the
// jira_issue message the processor reads (ProjectPulse-DBWriter-Lambda
// docs/message-contract.md). Only key, summary, type, status, parent and
// updated time are copied; descriptions, comments and attachments stay in
// Jira.
const FIELDS = 'summary,issuetype,status,parent,updated';

function isoTime(value) {
  if (!value) return null;
  const t = new Date(value);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

function hasFields(issue) {
  const f = issue?.fields;
  return Boolean(f && typeof f.summary === 'string' && f.issuetype?.name && f.status?.name && f.updated);
}

function toIssueMessage({ installationId, cloudId, source, deliveryId = null }, issue, { deleted = false } = {}) {
  if (!issue || issue.id == null || !issue.key) return null;
  const f = issue.fields || {};
  return {
    version: 1,
    type: 'jira_issue',
    source,
    deliveryId,
    installationId,
    cloudId,
    issue: {
      id: String(issue.id),
      key: String(issue.key),
      summary: deleted ? null : (f.summary ?? null),
      issueType: deleted ? null : (f.issuetype?.name ?? null),
      statusName: deleted ? null : (f.status?.name ?? null),
      statusCategory: deleted ? null : (f.status?.statusCategory?.key ?? null),
      parentKey: deleted ? null : (f.parent?.key ?? null),
      updatedAt: deleted ? null : isoTime(f.updated),
      deleted,
    },
  };
}

// Reads the kept fields of one issue with the app's short-lived system
// token. The token is used for this one call and never logged or stored.
async function fetchIssue({ apiBaseUrl, token, issueId, fetchImpl = fetch }) {
  if (!apiBaseUrl || !token) return null;
  const url = `${apiBaseUrl}/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=${FIELDS}`;
  const res = await fetchImpl(url, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(3000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Jira answered ${res.status}`);
  return res.json();
}

module.exports = { toIssueMessage, fetchIssue, hasFields, isoTime, FIELDS };
