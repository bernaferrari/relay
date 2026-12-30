import { test } from "@e2e-dev/desktop";
import { expect, type Screen, type App } from "e2e";
import { routes, type Route } from "./navigation.ts";
import { withEvidence, windowCapture } from "./capture.ts";

export function step(key: Route, action: () => Promise<void>, app?: App) {
  return test.step(
    routes[key].action,
    app && windowCapture ? () => withEvidence(key, action, app) : action,
  );
}

export function cursorUI(screen: Screen) {
  const button = (name: string | RegExp) => screen.getByRole("button", name);
  const combo = (name: string | RegExp) => screen.getByRole("combobox", name);
  const menu = (name: string | RegExp) => screen.getByRole("menuitem", name);
  const prompt = screen.getByRole("textbox", "Prompt");
  const transcript = screen.getByRole("group", "Chat transcript");
  const search = combo(/^Search repos/);
  const scratchText = screen.getByText("Start from scratch", { exact: true, visible: true });
  // The current workspace label can repeat the picker option. Press the row,
  // never the first matching text in the window behind the popup.
  const scratchItem = menu("Start from scratch").or(
    screen.getByRole("menuitem").filter({ has: scratchText }),
  );
  const blocked = button(/^(Discard Changes|Keep Editing|Create Project|Send message)$/)
    .or(search)
    .or(menu(/^(Cloud|This Mac|Ubuntu|macOS|Windows)$/))
    .first();
  async function readyForNavigation() {
    if (await blocked.isVisible()) {
      throw Error(
        "Unsafe starting state. Close open dialogs and finish pending edits before running.",
      );
    }
    // An assertion failure on the field would put its contents in report.json.
    if ((await prompt.isVisible()) && (await prompt.inputValue()) !== "") {
      throw Error("Unsafe starting state. Save the current prompt before running.");
    }
  }
  async function openChat() {
    await readyForNavigation();
    await button("New Chat").tap();
    await expect(prompt).toHaveValue("");
    await expect(transcript).toBeHidden();
  }
  return {
    button,
    combo,
    menu,
    prompt,
    transcript,
    openChat,
    readyForNavigation,
    projectName: screen.getByRole("textbox", /^(Name|New Project)$/),
    empty: combo("Repositories: Empty Workspace"),
    create: button("Create Project"),
    workspace: combo(/, select project$/),
    search,
    scratchOption: scratchItem.or(scratchText).first(),
    async chooseScratch() {
      await expect(search).toBeVisible();
      // Older builds expose only a label. Its locator remains strict so a
      // duplicate never directs input to a different workspace or chat.
      const option = (await scratchItem.isVisible()) ? scratchItem : scratchText;
      await option.tap();
      await expect(search).toBeHidden();
    },
    scratch: combo("Start from scratch, select project"),
    branch: combo(/^Branch .*open branch menu$/),
    environment: button(/, select environment$/),
    local: button("This Mac, select environment"),
    cloud: button("Cloud, select environment"),
    platform: button(/, select operating system$/),
    send: button("Send message"),
  };
}
