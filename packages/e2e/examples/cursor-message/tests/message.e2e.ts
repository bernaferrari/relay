import { test } from "e2e";
import { verifyMessage } from "../../cursor/message.ts";

test("Send a message from a signed-in Cursor session", async ({ screen }) => {
  await verifyMessage(screen);
});
