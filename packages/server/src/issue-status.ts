import { collaborationStateRoot } from "@relay/core";
import {
  issueDeliveryOutputSchemas,
  redactIssueText,
  type IssueStatusRequest,
  type IssueStatus,
} from "@relay/protocol";
import { HttpError } from "./http.js";
import { jiraEndpoint, type Provider } from "./issue-delivery.js";
import { linkedIssues, saveIssueStatus, type Scope } from "./issue-receipts.js";

async function readStatus(
  { target, reference }: IssueStatusRequest,
  credential: string,
  transport: typeof fetch,
): Promise<unknown> {
  async function request(url: string, authorization: string, body?: object) {
    const response = await transport(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: authorization,
        "User-Agent": "Relay",
        "Content-Type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error();
    return response.json();
  }
  const { destination, provider } = target;
  switch (provider) {
    case "github": {
      const result = await request(
        "https://api.github.com/repos/" +
          destination +
          "/issues/" +
          encodeURIComponent(reference.slice(1)),
        "Bearer " + credential,
      );
      if (
        result?.pull_request ||
        "#" + String(result?.number) !== reference ||
        !["open", "closed"].includes(result?.state)
      )
        throw new Error();
      return result.state;
    }
    case "linear": {
      const result = await request("https://api.linear.app/graphql", credential, {
        query:
          "query RelayStatus($id: String!) { issue(id: $id) { identifier team { id } state { name } } }",
        variables: { id: reference },
      });
      const issue = result?.data?.issue;
      if (
        result?.errors?.length ||
        issue?.identifier !== reference ||
        issue.team?.id?.toLowerCase() !== destination.toLowerCase()
      )
        throw new Error();
      return issue.state?.name;
    }
    case "jira": {
      const { url, project } = jiraEndpoint(destination);
      const result = await request(
        url + "/" + encodeURIComponent(reference) + "?fields=status,project",
        "Basic " + credential,
      );
      if (result?.key !== reference || result?.fields?.project?.key !== project) throw new Error();
      return result.fields.status?.name;
    }
  }
}

/** Only confirmed deliveries for the exact current source and destination can trigger a lookup. */
export async function refreshIssueStatus(
  scope: Scope,
  providers: readonly Provider[],
  input: IssueStatusRequest,
  transport = fetch,
  root = collaborationStateRoot(),
): Promise<IssueStatus> {
  const provider = providers.find(
    ({ target }) =>
      target.provider === input.target.provider && target.destination === input.target.destination,
  );
  if (
    !provider ||
    !linkedIssues(scope, [provider], input.source, root).some(
      ({ reference }) => reference === input.reference,
    )
  ) {
    throw new HttpError(404, "No linked issue was found for this source and destination.");
  }
  const checkedAt = Date.now();
  let status: IssueStatus;
  try {
    const name = await readStatus(input, provider.credential, transport);
    if (typeof name !== "string" || /[\r\n]/u.test(name)) throw new Error();
    status = issueDeliveryOutputSchemas["issue.status"].parse({
      name: redactIssueText(name).value,
      checkedAt,
    });
  } catch {
    throw new HttpError(
      502,
      "Could not refresh the issue. Check the destination and read permissions.",
    );
  }
  saveIssueStatus(scope, input, status, root);
  return status;
}
