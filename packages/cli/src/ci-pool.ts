import { parseSourceRevision, type SourceRevision } from "@relay/protocol";
import type { ParsedTokens } from "./cli-argv.js";
import { UsageError } from "./errors.js";

export type PoolOptions = {
  workers?: number;
  sourceRevision?: SourceRevision;
  cold?: true;
  shard?: { index: number; count: number };
  reproduceFailures?: true;
  proposeRepairs?: true;
  verifyRepair?: string;
};

export function parsePoolOptions(tokens: ParsedTokens): PoolOptions {
  const options: PoolOptions = {};
  const sha = tokens.values.get("--commit");
  const buildId = tokens.values.get("--build-id");
  if (sha !== undefined || buildId !== undefined) {
    try {
      options.sourceRevision = parseSourceRevision({ vcs: "git", sha, buildId });
    } catch {
      throw new UsageError(
        "Provide --commit with a 7–40 character lowercase Git SHA and optionally a nonempty --build-id",
      );
    }
  }
  if (tokens.switches.has("--propose-repairs")) options.proposeRepairs = true;
  if (tokens.switches.has("--cold")) options.cold = true;
  const workers = tokens.values.get("--workers");
  if (workers !== undefined) {
    if (!/^[1-9]\d*$/u.test(workers) || Number(workers) > 64)
      throw new UsageError("--workers must be an integer from 1 to 64");
    options.workers = Number(workers);
  }
  const shard = tokens.values.get("--shard");
  if (shard !== undefined) {
    const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(shard);
    if (!match || Number(match[1]) > Number(match[2]) || !Number.isSafeInteger(Number(match[2]))) {
      throw new UsageError("Use --shard INDEX/COUNT, for example --shard 1/3");
    }
    options.shard = { index: Number(match[1]), count: Number(match[2]) };
  }
  if (tokens.switches.has("--reproduce-failures")) options.reproduceFailures = true;
  const proposalId = tokens.values.get("--verify-repair");
  if (proposalId !== undefined) {
    if (!proposalId.trim()) throw new UsageError("--verify-repair needs a proposal id");
    if (
      tokens.values.has("--test") ||
      options.shard ||
      options.reproduceFailures ||
      options.proposeRepairs
    )
      throw new UsageError(
        "--verify-repair runs the original Test once. Omit --test, --shard, --reproduce-failures and --propose-repairs.",
      );
    options.verifyRepair = proposalId.trim();
  }
  if (options.proposeRepairs && options.shard && options.shard.count > 1) {
    throw new UsageError(
      "Use --propose-repairs on a single host after the sharded run. Submitting a proposal advances the shared revision.",
    );
  }
  return options;
}

/** Sort by stable test names, not machine locale, enumeration order or host-specific ids. */
export function shardSuite<T extends { name: string }>(
  suite: T[],
  shard: PoolOptions["shard"],
): T[] {
  if (!shard) return suite;
  const sorted = [...suite].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (sorted.some((item, i) => item.name === sorted[i - 1]?.name)) {
    throw new UsageError(
      "Sharding needs unique test names. Rename duplicates before splitting the suite.",
    );
  }
  return sorted.filter((_, i) => i % shard.count === shard.index - 1);
}
