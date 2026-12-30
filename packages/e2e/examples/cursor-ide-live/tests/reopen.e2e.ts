import { test } from "@e2e-dev/desktop";
import { journeys } from "../../cursor-ide/navigation.ts";
import { reviewConversation } from "../../cursor-ide/conversation.ts";
import { session } from "../session.ts";

test(journeys.reopen.title, async ({ screen }) => {
  await reviewConversation(screen, session("reopen").id);
});
