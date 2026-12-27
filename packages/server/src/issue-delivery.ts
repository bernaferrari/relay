import { privateServerConfig } from "./private-server-config.js";
import { openReceipts, receiptDigest, type Scope } from "./issue-receipts.js";
import { collaborationStateRoot } from "@relay/core";
import {
  issueDeliveryInputSchemas,
  redactIssueText,
  type IssueDelivery,
  type IssueDestination,
  type IssueReceipt,
} from "@relay/protocol";
import { HttpError } from "./http.js";
export type Provider = { target: IssueDestination; credential: string; issueTypeId?: string };

/** Credentials stay in a private server-side file, outside inherited child environments. */
export async function issueProviders(
  scope: Scope,
  path = process.env.RELAY_ISSUE_DELIVERY_FILE,
): Promise<Provider[]> {
  if (!path) return [];
  try {
    const config = await privateServerConfig(path);
    if (config.organizationId !== scope.organizationId || config.projectId !== scope.projectId)
      return [];
    if (!Array.isArray(config.providers) || config.providers.length > 4) throw new Error();
    const seen = new Set<string>();
    return config.providers.map(
      ({ credential, email, issueTypeId, ...target }: Record<string, unknown>) => {
        const parsed = issueDeliveryInputSchemas["issue.deliver"].shape.target.parse(target);
        if (
          seen.has(parsed.provider) ||
          typeof credential !== "string" ||
          !/^[!-~]{1,4096}$/u.test(credential)
        ) {
          throw new Error();
        }
        seen.add(parsed.provider);
        if (parsed.provider === "jira") {
          if (
            typeof email !== "string" ||
            !/^[^\s@:]+@[^\s@:]+$/u.test(email) ||
            email.length > 254 ||
            typeof issueTypeId !== "string" ||
            !/^[1-9]\d{0,18}$/u.test(issueTypeId)
          )
            throw new Error();
          return {
            target: parsed,
            credential: Buffer.from(email + ":" + credential).toString("base64"),
            issueTypeId,
          };
        }
        if (email !== undefined || issueTypeId !== undefined) throw new Error();
        return { target: parsed, credential };
      },
    );
  } catch {
    throw new HttpError(
      503,
      "Check the issue delivery file, its permissions and the configured destinations.",
    );
  }
}

export function jiraEndpoint(destination: string) {
  const [site, project] = destination.split("/");
  return { url: "https://" + site + ".atlassian.net/rest/api/3/issue", project };
}

function outbound({ target, credential, issueTypeId }: Provider, title: string, body: string) {
  const { provider, destination } = target;
  switch (provider) {
    case "github":
      return {
        url: "https://api.github.com/repos/" + destination + "/issues",
        authorization: "Bearer " + credential,
        payload: { title, body },
      };
    case "linear":
      return {
        url: "https://api.linear.app/graphql",
        authorization: credential,
        payload: {
          query:
            "mutation RelayIssue($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier } } }",
          variables: { input: { teamId: destination, title, description: body } },
        },
      };
    case "jira": {
      const { url, project } = jiraEndpoint(destination);
      return {
        url,
        authorization: "Basic " + credential,
        payload: {
          fields: {
            project: { key: project },
            issuetype: { id: issueTypeId },
            summary: title,
            description: {
              type: "doc",
              version: 1,
              content: body.split(/\r?\n/u).map((line) => ({
                type: "paragraph",
                content: line ? [{ type: "text", text: line }] : [],
              })),
            },
          },
        },
      };
    }
    case "slack":
      return {
        url: "https://slack.com/api/chat.postMessage",
        authorization: "Bearer " + credential,
        payload: {
          channel: destination,
          text: [title, body]
            .join("\n\n")
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;"),
          mrkdwn: false,
          parse: "none",
          unfurl_links: false,
          unfurl_media: false,
        },
      };
  }
}

class RejectedDelivery extends HttpError {
  constructor() {
    super(502, "The provider rejected the draft. Check the destination and permissions.");
  }
}

async function send(
  provider: Provider,
  title: string,
  body: string,
  transport: typeof fetch,
): Promise<string> {
  const { url, authorization, payload } = outbound(provider, title, body);
  const response = await transport(url, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json",
      "User-Agent": "Relay",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status >= 400 && response.status < 500) throw new RejectedDelivery();
  if (!response.ok) throw new Error();
  const result = await response.json();
  switch (provider.target.provider) {
    case "github":
      if (response.status === 201 && Number.isSafeInteger(result?.number) && result.number > 0)
        return "#" + String(result.number);
      break;
    case "linear": {
      const created = result?.data?.issueCreate;
      const id = created?.issue?.identifier;
      if (
        created?.success === true &&
        !result.errors?.length &&
        typeof id === "string" &&
        /^[A-Z0-9]{1,32}-[0-9]{1,20}$/u.test(id)
      )
        return id;
      if (created?.success === false || (!created && result?.errors?.length))
        throw new RejectedDelivery();
      break;
    }
    case "jira": {
      const { project } = jiraEndpoint(provider.target.destination);
      if (
        response.status === 201 &&
        typeof result?.key === "string" &&
        result.key.startsWith(project + "-") &&
        /^[A-Z][A-Z0-9_]{1,30}-[1-9]\d{0,19}$/u.test(result.key)
      )
        return result.key;
      break;
    }
    case "slack":
      if (result?.ok === false) throw new RejectedDelivery();
      if (
        result?.ok === true &&
        result.channel === provider.target.destination &&
        typeof result.ts === "string" &&
        /^\d{1,20}\.\d{1,12}$/u.test(result.ts)
      )
        return result.ts;
      break;
  }
  throw new Error();
}

/** Claim the exact draft before sending. Keep only the digest and provider receipt.
 * Ambiguous transport failures retain the claim to protect against immediate retries. */
export async function deliverIssue(
  scope: Scope,
  providers: readonly Provider[],
  input: IssueDelivery,
  transport = fetch,
  root = collaborationStateRoot(),
): Promise<IssueReceipt> {
  const { target, source } = input;
  const provider = providers.find(
    ({ target: t }) => t.provider === target.provider && t.destination === target.destination,
  );
  if (!provider)
    throw new HttpError(
      409,
      "This destination has changed. Reopen the draft and review the new destination.",
    );
  const title = redactIssueText(input.title).value;
  const body = redactIssueText(input.body).value;
  if (target.provider === "jira" && title.length > 255)
    throw new HttpError(400, "Jira summaries can be at most 255 characters.");
  const key = receiptDigest(scope, target, source, title, body);
  const db = openReceipts(root);
  try {
    const now = Date.now();
    db.prepare("DELETE FROM receipts WHERE reference IS NULL AND started < ?").run(now - 600_000);
    const claim = db
      .prepare("INSERT OR IGNORE INTO receipts (digest, started) VALUES (?, ?)")
      .run(key, now);
    if (target.provider !== "slack") {
      db.prepare("INSERT OR IGNORE INTO issue_links (digest, source) VALUES (?, ?)").run(
        key,
        receiptDigest(scope, target, source),
      );
    }
    if (!claim.changes) {
      const reference = db
        .prepare("SELECT reference FROM receipts WHERE digest = ?")
        .get(key)?.reference;
      if (typeof reference === "string") return { reference, duplicate: true };
      throw new HttpError(
        409,
        "Delivery is pending or unconfirmed. Check the destination before retrying in 10 minutes.",
      );
    }
    try {
      const reference = await send(provider, title, body, transport);
      db.prepare("UPDATE receipts SET reference = ? WHERE digest = ?").run(reference, key);
      return { reference, duplicate: false };
    } catch (error) {
      if (error instanceof RejectedDelivery) {
        db.prepare("DELETE FROM receipts WHERE digest = ?").run(key);
        throw error;
      }
      throw new HttpError(
        502,
        "Delivery could not be confirmed. Check the destination before retrying in 10 minutes.",
      );
    }
  } finally {
    db.close();
  }
}
