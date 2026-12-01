import type { Platform } from "../platform/types";
import { planCaptureSvg } from "./plan-capture-fixture";

export const platform: Platform = {
  platform: "web",
  getServerUrl: () => "http://visual-fixture.invalid",
  fetch: async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const frame = /\/runs\/batch-run-(\d+)\/(frames\/[^?]+|thumbnail)/u.exec(url.pathname);
    if (url.hostname === "visual-fixture.invalid" && frame) {
      const caseIndex = Math.floor((Number(frame[1]) - 1) / 2);
      const path = frame[2] === "thumbnail" ? `frames/${caseIndex}-5.png` : frame[2]!;
      return new Response(planCaptureSvg(path), { headers: { "content-type": "image/svg+xml" } });
    }
    return fetch(input, init);
  },
  storage: {
    get: (key) => window.localStorage.getItem(`visual:${key}`),
    set: (key, value) => window.localStorage.setItem(`visual:${key}`, value),
    remove: (key) => window.localStorage.removeItem(`visual:${key}`),
  },
};
