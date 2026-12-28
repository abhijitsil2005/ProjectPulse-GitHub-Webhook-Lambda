# Agiteq ProjectPulse GitHub sync: ingest

The Agiteq ProjectPulse GitHub App's webhook address points here. For each
delivery this Lambda checks GitHub's signature, keeps the events ProjectPulse
uses, and puts a small message on the live queue for the processor
(ProjectPulse-DBWriter-Lambda). It answers GitHub in milliseconds.

```
GitHub ──webhook──▶ this Lambda ──▶ live queue ──▶ processor ──▶ ProjectPulse database
```

## What it does

| Request | Answer |
| --- | --- |
| Not a POST | 405 |
| Empty, or over 5 MB | 400 / 413 |
| Signature missing or wrong (`X-Hub-Signature-256`, HMAC-SHA256 of the raw body) | 401, nothing queued |
| `ping` | 200 |
| `pull_request`, `pull_request_review`, `installation`, `installation_repositories` | queued, 202 |
| Any other event | 202, nothing queued |
| Queue write fails | 500, so GitHub shows the delivery as failed and it can be redelivered |

Messages hold only what ProjectPulse stores (format:
ProjectPulse-DBWriter-Lambda `docs/message-contract.md`). The tests check
every message against a copy of the processor's own contract
(`tests/fixtures/processor-contract.js`).

It never touches the database and holds no GitHub token. The company is
never decided here: the processor looks it up from the installation.

## Deploy

Deploy the processor stack first; it owns the queues.

```
npm ci
export WEBHOOK_SECRET_ARN=arn:aws:secretsmanager:us-east-1:...:secret:projectpulse/github-app-webhook-secret-...
npx serverless deploy --stage live
```

Then, on the GitHub App's settings page, set the webhook URL to the printed
endpoint followed by `/github/webhook`, and press Redeliver on a recent
delivery under Advanced to test it.

## Tests

```
npm test
```
