# Relay server integrations

Both features are opt-in. The standalone server keeps its existing local defaults when neither is configured.

## Share a reviewed failure

Open a failed run or batch and choose **Draft issue**. Review the title, description, target, revision, expected result and observed result when available. Remove anything you would not want the recipient to see. Relay masks common credential patterns, and only sends the edited title and body. Captures, log files and private workspace links stay local. You can always copy a draft.

To enable delivery, a server operator sets `RELAY_ISSUE_DELIVERY_FILE` to an absolute path outside the project. Keep the file private to the server account. On Unix, create it with mode `0600` and use a regular file owned by that account. Configure only the providers you need, with at most one target per provider.

```json
{
  "organizationId": "local",
  "projectId": "default",
  "providers": [
    {
      "provider": "github",
      "destination": "acme/mobile",
      "credential": "REPLACE_WITH_REPOSITORY_TOKEN"
    },
    {
      "provider": "linear",
      "destination": "bda052c2-89c1-42a5-b9f4-4ca082640c53",
      "credential": "REPLACE_WITH_PERSONAL_API_KEY"
    },
    {
      "provider": "jira",
      "destination": "acme/SHOP",
      "email": "qa@example.com",
      "issueTypeId": "10005",
      "credential": "REPLACE_WITH_ATLASSIAN_API_TOKEN"
    },
    {
      "provider": "slack",
      "destination": "C0123456789",
      "credential": "REPLACE_WITH_BOT_TOKEN"
    }
  ]
}
```

Give [GitHub Issues](https://docs.github.com/en/rest/issues/issues#create-an-issue) write access to the selected repository, use a [Linear personal key](https://linear.app/developers/graphql) with issue creation permission for that team, or invite the Slack bot with [chat:write](https://docs.slack.dev/reference/methods/chat.postMessage/) to the channel. The credential fields contain the actual values. Relay never sends those values to the UI. Run trusted test code only on the same OS account as the server.

For [Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/), use the site name and project key. The example targets project `SHOP` at `https://acme.atlassian.net`. Set `issueTypeId` to a type that allows creating an issue with only a summary and description. Use the [Atlassian account email and API token](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/) for an account with Browse Projects and Create Issues permissions. Use a token compatible with the site REST API. Gateway-only tokens and custom hostnames are unsupported. The email address, issue type ID and token stay on the server.

After launching Relay with the file path set, **Settings → Integrations** shows the configured destinations for a workspace administrator. The server checks the organization, project, actor and selected destination on each send. Choose a destination in the draft dialog and explicitly create the issue or send the message. No provider request happens during discovery, preview or copy.

Relay stores a digest of each sent draft and its provider reference in the server state directory. Repeating an identical draft for the same source and destination returns the stored reference. Edited drafts can create new issues. If a send cannot be confirmed, check the provider directly before retrying. Duplicate attempts are blocked for ten minutes after an uncertain result.

### Check a linked issue

To check an issue, reopen **Draft issue** on its original run or batch. **Linked issues** lists the latest 20 confirmed issues per configured tracker, scoped to that organization, project, source and destination. Choose **Refresh status** to read the selected GitHub, Linear or Jira issue using the configured account. The account also needs permission to read that issue. A failed refresh leaves the previous status and check time visible. Slack messages have no issue status.

Relay stores a hash of the source and destination alongside the receipt, plus the last successful status and check time. Older receipts without a source link become visible when the exact same draft is submitted again. Relay does not poll providers, import comments, or update external issues.

## Signed access tokens

Give the Relay server a private, operator-owned JSON file outside the project.
On Unix, use mode `0600`. Supply the exact provider issuer and HTTPS signing key
endpoint from trusted provider metadata. Replace the example identities with
approved subject IDs and their project roles.

```json
{
  "issuer": "https://id.example.com/",
  "jwksUri": "https://id.example.com/keys",
  "audience": "relay-api",
  "clientId": "relay-client",
  "requiredScope": "relay:access",
  "organizationId": "acme",
  "subjects": [{ "subject": "user:ada", "actorKind": "human", "projectRoles": { "web": "viewer" } }]
}
```

```bash
RELAY_REDACTION_MODE=on pnpm --filter @relay/server start -- --oidc-config /absolute/path/to/relay-identity.json
```

Use TLS at the frontend proxy. With this flag, protected routes require a bearer
token even on loopback. Only explicitly mapped subjects are admitted. Use
`actorKind` of `human` or `agent`. The subject must be stable and unique to the
configured issuer. Restart after changing mappings. An additional static bearer
token requires explicit scope even on loopback.

The server accepts [RFC 9068 access tokens](https://www.rfc-editor.org/rfc/rfc9068.html)
signed with RS256 or ES256. The [jose verifier](https://github.com/panva/jose/blob/main/docs/jwt/verify/functions/jwtVerify.md)
checks signature, token type, issuer, audience and time bounds. Relay checks the
configured client ID and required scope, and limits token age to one hour. The
server caches public signing keys for up to five minutes. It does not perform
revocation introspection. ID tokens, opaque tokens and proof-bound access tokens
are unsupported by this adapter. Embedding hosts can supply a custom `externalIdentityVerifier` to `startServer` instead.
