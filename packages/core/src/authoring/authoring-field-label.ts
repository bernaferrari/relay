import type { AuthoringObservation } from "@relay/protocol";

/** Only use field metadata from before typing. An editable node's content,
 * text, and value can all contain the user's input, even for plain fields. */
export function fieldEntryLabel(entrance: AuthoringObservation | undefined): string | undefined {
  const fields = entrance?.nodes?.filter((node) => node.focused === true);
  if (fields?.length !== 1) return;
  const field = fields[0]!;
  const rawRole = field.role ?? field.type;
  if (typeof rawRole !== "string") return;
  const role = rawRole.toLowerCase();
  if (!["input", "textarea", "textbox", "searchbox", "combobox", "spinbutton"].includes(role))
    return;
  const label =
    typeof field.label === "string"
      ? field.label
          .trim()
          .replace(/\s+/gu, " ")
          .replace(/[:* ]+$/u, "")
      : "";
  const id = typeof field.identifier === "string" ? field.identifier : "";
  const readableId = /^[a-zA-Z][a-zA-Z_-]{1,39}$/u.test(id)
    ? id
        .replace(/([a-z])([A-Z])/gu, "$1 $2")
        .replace(/[_-]+/gu, " ")
        .replace(/^(?:input|field) | (?:input|field)$/giu, "")
        .trim()
    : "";
  const name = label || readableId;
  if (!name || name.length > 60 || !/^[\p{L}][\p{L}\p{M}\p{N} .’'()&/-]*$/u.test(name)) return;
  if (
    [field.content, field.value].some(
      (value) =>
        typeof value === "string" &&
        value.trim() &&
        name.toLowerCase().includes(value.trim().toLowerCase()),
    )
  )
    return;
  return `Type in ${name.charAt(0).toUpperCase()}${name.slice(1)}`;
}
