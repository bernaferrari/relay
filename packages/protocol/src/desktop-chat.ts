import type { MacTest } from "./desktop-recording.js";

// The native engine cannot inspect Chromium views. Only specialize the exact
// supported workflow. Never infer a send from typing or drop unrelated actions.
export function recordedCursorChat(test: MacTest) {
  const { steps, app, role, label } = test;
  if (
    !steps ||
    role !== "text" ||
    !(app === "com.todesktop.230313mzl4w4u92" || app.endsWith("/Cursor.app"))
  )
    return;
  const input = steps.find((s) => s.kind === "input");
  if (!input || input.text === label) return;
  const shape = steps.map((s) =>
    s.kind === "click" && s.target.by !== "point" ? [s.target.by, s.target.label] : [s.kind],
  );
  const selectsLocal = steps.some((s) => s.kind === "click" && s.target.by === "menuitem");
  const explicitFocus = steps.some((s) => s.kind === "click" && s.target.by === "textbox");
  const expected = [
    ["button", "Log In"],
    ["button", "New Chat"],
    ...(selectsLocal
      ? [
          ["button", "Cloud, select environment"],
          ["menuitem", "This Mac"],
        ]
      : []),
    ...(explicitFocus ? [["textbox", "Prompt"]] : []),
    ["input"],
    ["button", "Send message"],
  ];
  if (JSON.stringify(shape) !== JSON.stringify(expected)) return;
  return {
    appPath: app.startsWith("/") ? app : "/Applications/Cursor.app",
    message: input.text,
    reply: label,
    selectsLocal,
  };
}
export type RecordedChat = NonNullable<ReturnType<typeof recordedCursorChat>>;

export function recordedChatTest(chat: RecordedChat) {
  return `import { test, expect } from "e2e";
import { waitForDesktopSession } from "../driver/browser-sign-in.ts";

test("Sign in, send the recorded message and verify the response", async ({ app, screen }) => {
  const message = ${JSON.stringify(chat.message)};
  const reply = ${JSON.stringify(chat.reply)};
  await app.open();
  await screen.getByRole("button", "Log In").tap();
  await test.step("Finish sign-in in the browser", async () => {
    await waitForDesktopSession(screen);
  });
  await screen.getByRole("button", "New Chat").tap();
  const scratch = screen.getByRole("combobox", "Start from scratch, select project");
  const local = screen.getByRole("button", "This Mac, select environment");
  await expect(scratch).toBeVisible();${
    chat.selectsLocal
      ? `
  if (!(await local.isVisible())) {
    await screen.getByRole("button", "Cloud, select environment").tap();
    await screen.getByRole("menuitem", "This Mac").tap();
  }`
      : ""
  }
  await expect(local).toBeVisible();
  const prompt = screen.getByRole("textbox", "Prompt");
  await expect(prompt).toHaveValue("");
  await prompt.fill(message);
  await expect(prompt).toHaveValue(message);
  await expect(scratch).toBeVisible();
  await expect(local).toBeVisible();
  const transcript = screen.getByRole("group", "Chat transcript");
  await expect(transcript).toBeHidden();
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText(message, {exact: true})).toBeVisible();
  await expect(transcript.getByText(reply, {exact: true})).toBeVisible({timeout: 90000});
  await expect(transcript.getByRole("button", "Copy message")).toBeVisible();
});
`;
}

// Each boundary is a separate CUA call. No authentication URL or browser
// credential is copied into the script. IDs are only valid for a single read.
export function recordedChatCua(chat: RecordedChat) {
  return [
    "// For a fresh profile, run node driver/launch-cua.mjs in the saved project.\n// Use its printed binding instead of this line if the installed app is signed in.\nvar relayApp = await cua.getApp(" +
      JSON.stringify(chat.appPath) +
      ");",
    String.raw`var relayChat = (() => {
  const read = () => relayApp.getAXState({disableDiffing:true, emit:false});
  const one = (tree, pattern) => {
    const matches = tree.split("\n").map(line => line.trim().match(pattern)).filter(Boolean);
    if (matches.length !== 1) throw Error("Expected one " + pattern + ", found " + matches.length);
    return Number(matches[0][1]);
  };
  const composer = (tree, draft) => {
    one(tree, /^(\d+) combo box .*Start from scratch, select project,/);
    one(tree, /^(\d+) pop up button This Mac, select environment$/);
    const index = one(tree, /^(\d+) text entry area \(settable\) Description: Prompt,/);
    const line = tree.split("\n").find(row => row.trim().startsWith(index + " "));
    if (!line.includes("Value:") || line.split("Value:").slice(1).join("Value:").trim() !== draft) throw Error("Check the draft.");
    if (/^\s*\d+ container Chat transcript$/m.test(tree)) throw Error("Use a new chat.");
    return index;
  };
  const report = async () => nodeRepl.write((await read()).split("\n")
    .filter(row => /button (New Chat|Log In|Send message)$|Start from scratch, select project|select environment$|Description: Prompt,|container Chat transcript$/.test(row)));
  return {read, one, composer, report};
})();
await relayApp.click(relayChat.one(await relayChat.read(), /^(\d+) button Log In$/));
await relayChat.report();
// Complete this desktop sign-in in the browser before the next block.`,
    String.raw`await relayApp.click(relayChat.one(await relayChat.read(), /^(\d+) button New Chat$/));
await relayChat.report();`,
    ...(chat.selectsLocal
      ? [
          String.raw`{
  const tree = await relayChat.read();
  if (!/^\s*\d+ pop up button This Mac, select environment$/m.test(tree)) {
    await relayApp.click(relayChat.one(tree, /^(\d+) pop up button Cloud, select environment$/));
    await relayApp.click(relayChat.one(await relayChat.read(), /^(\d+) (?:menu item )?This Mac$/));
  }
  await relayChat.report();
}`,
        ]
      : []),
    `var relayMessage = ${JSON.stringify(chat.message)};
await relayApp.setValue(relayChat.composer(await relayChat.read(), ""), relayMessage);
relayChat.composer(await relayChat.read(), relayMessage);
await relayChat.report();
// Verify the draft and destination before continuing.`,
    String.raw`{
  const tree = await relayChat.read();
  relayChat.composer(tree, relayMessage);
  await relayApp.click(relayChat.one(tree, /^(\d+) button Send message$/));
  await relayChat.report();
}`,
    String.raw`// Run this verification block again if the response is still in progress. Never resend.
{
  const rows = (await relayChat.read()).split("\n");
  const start = rows.findIndex(row => /^\s*\d+ container Chat transcript$/.test(row));
  if (start < 0) throw Error("Waiting for chat transcript.");
  const indent = rows[start].search(/\S/);
  const chat = [];
  for (const row of rows.slice(start+1)) {
    if (row.search(/\S/) <= indent) break;
    chat.push(row.trim().replace(/^\d+ /, ""));
  }
  const sent = chat.indexOf("text " + relayMessage);
  const reply = chat.indexOf("text " + ${JSON.stringify(chat.reply)});
  if (sent < 0 || reply <= sent || !chat.slice(reply+1).includes("button Copy message"))
    throw Error("Waiting for the exact reply after the sent message.");
  nodeRepl.write(chat[reply]);
}`,
  ];
}
