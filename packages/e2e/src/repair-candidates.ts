import { readEvidence } from "./fleet-report.js";

export type Control = { role: string; name: string } | { testId: string };

export function label(value: string) {
  if (
    typeof value !== "string" ||
    !value ||
    value !== value.trim() ||
    value.length > 256 ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)
  )
    throw new Error("Choose a single plain control label or test ID");
  return JSON.stringify(value);
}

/** Only accept a list of control names. Reject extra fields, even on
 * unrelated controls. UI trees, free text, scripts and paths are not inputs. */
export async function readCandidates(path: string): Promise<Control[]> {
  const bytes = await readEvidence(path, 65536);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Expected a UTF-8 JSON file of current controls");
  }
  const invalid = "Provide 1–256 controls with just role and name, or just testId";
  if (!Array.isArray(data) || !data.length || data.length > 256) throw new Error(invalid);
  return data.map((item) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const count = Object.keys(item).length;
      if (count === 1 && Object.hasOwn(item, "testId")) {
        label(item.testId);
        return { testId: item.testId };
      }
      if (count === 2 && Object.hasOwn(item, "role") && Object.hasOwn(item, "name")) {
        label(item.name);
        label(item.role);
        return { role: item.role, name: item.name };
      }
    }
    throw new Error(invalid);
  });
}

// Compare code points rather than UTF-16 halves. Ignore presentation
// changes (case, spaces, hyphens and underscores), preserving digits,
// punctuation such as +/-, and the original string for exact matching.
function key(value: string) {
  return Array.from(
    value
      .normalize("NFC")
      .toLowerCase()
      .replace(/[ _]+|(?<=\p{L})-(?=\p{L})/gu, ""),
  );
}

function distance(a: string[], b: string[]) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)),
      );
    row = next;
  }
  return row[b.length];
}

function similarity(a: string[], b: string[]) {
  // Restrict suggestions to small spelling changes. Never substitute a
  // different sequence of digits, currency symbols or operators.
  const symbols = (s: string[]) => s.filter((c) => !/^\p{L}$/u.test(c)).join("");
  if (!a.length || !b.length || a[0] !== b[0] || symbols(a) !== symbols(b)) return 0;
  const edits = distance(a, b);
  if (!edits) return 1;
  if (Math.min(a.length, b.length) < 4 || edits > 3) return 0;
  return 1 - edits / Math.max(a.length, b.length);
}

export function selectCandidate(source: Control, candidates: Control[]) {
  const old = "testId" in source ? source.testId : source.name;
  const values = candidates.flatMap((target) =>
    "testId" in target
      ? "testId" in source
        ? [target.testId]
        : []
      : "role" in source && target.role === source.role
        ? [target.name]
        : [],
  );
  if (values.includes(old))
    throw new Error(
      "The original target is still present. Inspect timing and visibility before changing the selector.",
    );
  const canonical = key(old);
  const [best, second] = values
    .map((value) => ({ value, score: similarity(canonical, key(value)) }))
    .sort((a, b) => b.score - a.score);
  if (!best || best.score < 0.8)
    throw new Error("No close match of the same control type. Review the failed tap manually.");
  if (second && best.score - second.score < 0.1)
    throw new Error("Multiple controls match. Review the failed tap manually.");
  return best.value;
}
