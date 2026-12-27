import * as z from "zod/v4";

const tracker = z.discriminatedUnion("provider", [
  z
    .object({
      provider: z.literal("github"),
      destination: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9._-]{1,100}$/),
    })
    .strict(),
  z.object({ provider: z.literal("linear"), destination: z.uuid() }).strict(),
  z
    .object({
      provider: z.literal("jira"),
      destination: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\/[A-Z][A-Z0-9_]{1,30}$/),
    })
    .strict(),
]);
const destination = z.discriminatedUnion("provider", [
  ...tracker.options,
  z
    .object({ provider: z.literal("slack"), destination: z.string().regex(/^[CG][A-Z0-9]{6,20}$/) })
    .strict(),
]);

const source = z
  .object({ kind: z.enum(["run", "batch"]), id: z.string().trim().min(1).max(256) })
  .strict();
const reference = z.string().min(1).max(80);
const status = z
  .object({
    name: z.string().trim().min(1).max(100),
    checkedAt: z.number().int().positive(),
  })
  .strict();
const issue = z.object({ target: tracker, reference }).strict();

export const issueDeliveryInputSchemas = {
  "issue.links": source,
  "issue.status": issue.extend({ source }),
  "issue.destinations": z.object({}).strict(),
  "issue.deliver": z
    .object({
      target: destination,
      source,
      title: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .regex(/^[^\r\n]+$/),
      body: z.string().trim().min(1).max(8192),
      confirmation: z.literal("send-reviewed-draft"),
    })
    .strict(),
};

export const issueDeliveryOutputSchemas = {
  "issue.links": z
    .object({ issues: z.array(issue.extend({ status: status.optional() })).max(60) })
    .strict(),
  "issue.status": status,
  "issue.destinations": z.object({ destinations: z.array(destination).max(4) }).strict(),
  "issue.deliver": z
    .object({
      reference,
      duplicate: z.boolean(),
    })
    .strict(),
};

export type LinkedIssue = z.output<
  (typeof issueDeliveryOutputSchemas)["issue.links"]
>["issues"][number];
export type IssueStatus = z.output<typeof status>;
export type IssueStatusRequest = z.output<(typeof issueDeliveryInputSchemas)["issue.status"]>;
export type IssueDestination = z.output<typeof destination>;
export type IssueDelivery = z.output<(typeof issueDeliveryInputSchemas)["issue.deliver"]>;
export type IssueReceipt = z.output<(typeof issueDeliveryOutputSchemas)["issue.deliver"]>;

/** Apply the same mandatory filter to the draft preview and the final edited text. */
export function redactIssueText(value: string): { value: string; fields: string[] } {
  const fields = new Set<string>();
  function mask(name: string, replacement = "[redacted]") {
    fields.add(name);
    return replacement;
  }
  const safe = value
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
      () => mask("private-key"),
    )
    .replace(
      /\b(https?:\/\/)[^\s/]+@/giu,
      (_, protocol: string) => protocol + mask("url-credentials") + "@",
    )
    .replace(
      /(https?:\/\/[^\s?#]+)[?#][^\s]*/giu,
      (_, base: string) => base + "?" + mask("url-query"),
    )
    .replace(
      /\b(authorization|set-cookie|cookie)["']?\s*[:=]\s*[^\r\n]*/giu,
      (_, key: string) => key + "=" + mask(key.toLowerCase()),
    )
    .replace(
      /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/giu,
      (_, key: string) => key + " " + mask(key.toLowerCase()),
    )
    .replace(/\b(?:ATATT3xFfGF0|github_pat_|gh[pousr]_|lin_api_|xox[baprs]-)[A-Za-z0-9_-]+/gu, () =>
      mask("credential"),
    )
    .replace(
      /\b((?:(?:access|refresh|id|auth)[ _-]?)?token|secret|password|passwd|api[ _-]?key|private[ _-]?key|otp|verification[ _-]?code)["']?\s*[:=]\s*(?:"[^"\r\n]*"?|'[^'\r\n]*'?|[^\s,;]+)/giu,
      (_, key: string) => key + "=" + mask(key.toLowerCase()),
    );
  return { value: safe.slice(0, 8192), fields: [...fields].sort() };
}
