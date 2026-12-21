import { reviewAndroidTalkBack } from "@relay/protocol";
import type { TalkBackReviewItem } from "@relay/protocol";

export function conditionTextSuggestions(items: readonly TalkBackReviewItem[]): string[] {
  return [
    ...new Set(
      items.flatMap((item) => {
        const value = (item.text ?? item.name ?? "").trim();
        return value.length >= 2 && value.length <= 80 ? [value] : [];
      }),
    ),
  ].slice(0, 12);
}

/** Conditions belong to the app being tested, not notifications or the keyboard. */
export function snapshotConditionSuggestions(snapshot: {
  nodes?: readonly Record<string, unknown>[];
  foregroundApp?: string;
  treeApp?: string;
  app?: string;
}): string[] {
  const app = snapshot.foregroundApp ?? snapshot.treeApp ?? snapshot.app;
  const nodes = (snapshot.nodes ?? []).filter((node) => {
    if (node.visibleToUser === false || node.visible === false) return false;
    const owner = node.bundleId ?? node.packageName ?? node.app;
    return (
      typeof owner !== "string" || (app ? owner === app : !owner.startsWith("com.android.systemui"))
    );
  });
  return conditionTextSuggestions(reviewAndroidTalkBack(nodes).items);
}

/** Suggest only a new visible label. Disappearing labels alone can mean a loading state. */
export function suggestedCheck(before: readonly string[], after: readonly string[]) {
  if (!before.length) return undefined;
  const added = after.filter(
    (text) =>
      !before.includes(text) &&
      !/^(loading|saving|please wait|processing|connecting|submitting|waiting)\b|@|https?:|\d{5,}|^[\d\W]+$/iu.test(
        text,
      ),
  );
  return (
    added.find((text) =>
      /\b(confirmed|successful|complete|completed|saved|sent|added|created|success)\b/iu.test(text),
    ) ?? added[0]
  );
}
