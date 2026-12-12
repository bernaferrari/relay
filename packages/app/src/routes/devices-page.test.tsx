/** @jsxImportSource react */
import { createMemoryHistory } from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RelayApp } from "../app";
import type {
  BrowserSpacesProductService,
  ProductBrowserSpace,
} from "../data/browser-spaces-product-service";
import type { DeviceProductService, ProductDevice } from "../data/device-product-service";
import type { RecordingProductService } from "../data/recording-product-service";
import { newTestSetupContinuation } from "../data/setup-continuation";
import type { Platform } from "../platform/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
const returnTo = newTestSetupContinuation("checkout-app");

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline catalog fixture")));
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function device(
  id: string,
  name: string,
  platform: ProductDevice["platform"] = "browser",
): ProductDevice {
  return {
    id,
    serial: id,
    name,
    platform,
    kind: platform === "browser" ? "Managed browser" : "Physical device",
    status: platform === "browser" ? "virtual" : "needs-attention",
    runnable: false,
    device: {
      id,
      serial: id,
      name,
      platform,
      kind: platform === "browser" ? "Managed browser" : "Physical device",
      booted: true,
    },
  };
}

const browsers = [
  device("historical-first", "localhost:8793 · Browser 1"),
  device("historical-admin", "Admin account"),
  device("historical-last", "localhost:8793 · Browser 3"),
  device("local-app-two", "localhost:8794"),
  device("unknown-address", "Saved checkout browser"),
  device("grok-daily", "Grok daily"),
  device("grok-auto-one", "grok.com · Browser 1"),
  device("grok-auto-two", "grok.com · Browser 2"),
];
const devices = [device("samsung", "Samsung phone", "android"), ...browsers];
const spaces: readonly ProductBrowserSpace[] = browsers.map((browser, index) => ({
  id: browser.id,
  name: browser.id.startsWith("grok-auto") ? "grok.com" : browser.name,
  startUrl:
    index < 3
      ? "http://localhost:8793/checkout"
      : index === 3
        ? "http://localhost:8794/"
        : browser.id === "unknown-address"
          ? ""
          : "https://grok.com/",
  createdAt: index,
  updatedAt: index,
  profileRetention: "retain",
  persistent: true,
  source: { kind: "managed-browser-target", id: browser.id },
}));

async function render(
  path: string,
  options: {
    listDevices?: DeviceProductService["list"];
    listAuthenticationFixtures?: BrowserSpacesProductService["listAuthenticationFixtures"];
    listSpaces?: BrowserSpacesProductService["listSpaces"];
  } = {},
) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const values = new Map<string, string>();
  const platform: Platform = {
    platform: "web",
    getServerUrl: () => "http://127.0.0.1:8787",
    storage: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => void values.set(key, value),
      remove: (key) => void values.delete(key),
    },
  };
  const deviceService: DeviceProductService = {
    list: options.listDevices ?? (async () => devices),
    get: async (id) => devices.find((device) => device.id === id),
    actions: async () => [],
    recover: async () => {
      throw new Error("Catalog must not recover a device");
    },
  };
  const browserSpacesService = {
    listAuthenticationFixtures: options.listAuthenticationFixtures ?? (async () => []),
    listSpaces: options.listSpaces ?? (async () => spaces),
  } as BrowserSpacesProductService;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <RelayApp
        history={history}
        platform={platform}
        deviceService={deviceService}
        browserSpacesService={browserSpacesService}
        productService={{} as RecordingProductService}
      />,
    );
  });
  await settle();
  return history;
}

async function settle() {
  for (let index = 0; index < 5; index++)
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
}

async function fillSearch(value: string) {
  const input = document.querySelector<HTMLInputElement>("#device-search");
  if (!input) throw new Error("Device search not found");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  return input;
}

describe("Devices catalog", () => {
  it("offers one browser entry point and platform setup steps on first use", async () => {
    await render("/devices", { listDevices: async () => [], listSpaces: async () => [] });
    expect(document.querySelector("#device-search")).toBeNull();
    expect(document.body.textContent).toContain("USB debugging");
    expect(document.body.textContent).toContain("Xcode");
    expect(document.body.textContent).toContain("tap Trust");
    const create = [...document.querySelectorAll("button")].filter(
      (button) => button.textContent?.trim() === "New browser",
    );
    expect(create).toHaveLength(1);
    await act(async () => create[0]!.click());
    await settle();
    expect(document.querySelector("input#space-url")).not.toBeNull();
  });

  it("keeps stopped simulators next to phones without promising an Android launch", async () => {
    const simulator = device("sim", "iPhone simulator", "ios");
    simulator.kind = "Simulator";
    simulator.device = { ...simulator.device, kind: "Simulator", booted: false };
    await render("/devices", { listDevices: async () => [simulator] });
    const trigger = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Stopped emulators and simulators"),
    );
    if (!trigger) throw new Error("Missing stopped devices");
    const browsers = document.querySelector("#browser-list-title")!;
    expect(
      trigger.compareDocumentPosition(browsers) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await act(async () => trigger.click());
    await settle();
    expect(document.querySelector('a[href="/devices/sim"]')?.textContent).toContain("Stopped");
    expect(document.body.textContent).not.toContain("start an emulator");
  });

  it("counts local browsers inside the browser section even when there are no remote sites", async () => {
    await render("/devices", {
      listDevices: async () => [],
      listSpaces: async () => spaces.slice(0, 4),
    });
    const heading = document.querySelector("#browser-list-title");
    expect(heading?.textContent).toMatch(/Browsers\s*4/u);
    expect(heading?.closest("section")?.textContent).toContain("Local browsers");
    expect(document.querySelector('a[href="/environments/local-app-two"]')).not.toBeNull();
    expect(
      document
        .querySelector('[data-slot="browser-destination-group"] button')
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("reveals a matching local browser even after closing the only group", async () => {
    await render("/devices", {
      listDevices: async () => [],
      listSpaces: async () => spaces.slice(0, 4),
    });
    const toggle = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Local browsers"),
    )!;
    await act(async () => toggle.click());
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await fillSearch("historical-first");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows canonical browser choices while connected-device discovery is blocked", async () => {
    await render("/devices", { listDevices: () => new Promise(() => {}) });
    expect(document.body.textContent).not.toContain("USB debugging");

    const browser = document.querySelector(
      'a[data-slot="device-row"][href="/environments/grok-daily"]',
    );
    expect(browser?.textContent).toContain("Grok daily");
    expect(browser?.querySelector('[data-slot="library-row-status"]')).toBeNull();
    expect(document.body.textContent).toContain("Checking connected devices…");
    expect(document.body.textContent).not.toContain("Loading Devices and Browsers…");
  });

  it("scopes hardware discovery failure to connected devices while browser registry choices stay usable", async () => {
    await render("/devices?q=grok", {
      listDevices: async () => {
        throw new Error("Hardware discovery failed");
      },
    });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 1_100))));
    await settle();

    expect(document.body.textContent).toContain("Couldn’t check connected devices");
    expect(document.body.textContent).toContain("Browsers remain available");
    const browser = document.querySelector(
      'a[data-slot="device-row"][href="/environments/grok-daily"]',
    );
    expect(browser?.textContent).toContain("Grok daily");
    expect(browser?.textContent).not.toContain("Status unavailable");
    expect(browser?.textContent).not.toContain("Ready");
    expect(document.querySelector('[data-slot="recovery-centered"]')).toBeNull();
  });

  it("keeps typed and cleared search synchronized with the URL and resets local disclosure", async () => {
    const history = await render(`/devices?returnTo=${encodeURIComponent(returnTo)}`);

    const input = await fillSearch("historical-first");
    expect(input.value).toBe("historical-first");
    expect(new URLSearchParams(history.location.search).get("q")).toBe("historical-first");
    const localTrigger = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Local browsers"),
    );
    expect(localTrigger?.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.querySelector('a[data-slot="device-row"][href*="historical-first"]'),
    ).not.toBeNull();

    await fillSearch("");

    expect(input.value).toBe("");
    expect(new URLSearchParams(history.location.search).get("q")).toBeNull();
    expect(new URLSearchParams(history.location.search).get("returnTo")).toBe(returnTo);
    expect(localTrigger?.getAttribute("aria-expanded")).toBe("false");
    expect(
      document.querySelector('a[data-slot="device-row"][href*="historical-first"]'),
    ).toBeNull();
    expect(document.querySelector('a[data-slot="device-row"][href*="grok-daily"]')).not.toBeNull();
  });

  it("updates an existing search and follows browser back and forward query changes", async () => {
    const history = await render("/devices?q=grok");

    const input = await fillSearch("historical-first");
    expect(input.value).toBe("historical-first");
    expect(new URLSearchParams(history.location.search).get("q")).toBe("historical-first");

    await act(async () => history.back());
    await settle();
    expect(input.value).toBe("grok");
    expect(new URLSearchParams(history.location.search).get("q")).toBe("grok");
    expect(document.querySelector('a[data-slot="device-row"][href*="grok-daily"]')).not.toBeNull();
    expect(
      document.querySelector('a[data-slot="device-row"][href*="historical-first"]'),
    ).toBeNull();

    await act(async () => history.forward());
    await settle();
    expect(input.value).toBe("historical-first");
    expect(new URLSearchParams(history.location.search).get("q")).toBe("historical-first");
    expect(
      document.querySelector('a[data-slot="device-row"][href*="historical-first"]'),
    ).not.toBeNull();
  });

  it("shows the latest valid sign-in when newer credentials have expired", async () => {
    await render("/devices", {
      listAuthenticationFixtures: async (targetId) => {
        const expired = {
          id: "expired",
          targetId,
          reference: "authfx:expired:1",
          revision: 1,
          name: "Expired login",
          createdAt: 2,
          cookieCount: 1,
          origins: [],
          expiresAt: 1,
        };
        return targetId === "grok-daily"
          ? [
              expired,
              {
                ...expired,
                id: "valid",
                reference: "authfx:valid:1",
                name: "Valid login",
                createdAt: 1,
                expiresAt: Date.now() + 60000,
              },
            ]
          : [expired];
      },
    });
    expect(document.body.textContent).toContain("Valid login");
    expect(document.body.textContent).not.toContain("Expired login");
  });

  it("prioritizes named websites and discloses local browsers without removing any selection", async () => {
    await render(`/devices?returnTo=${encodeURIComponent(returnTo)}`);

    const localTrigger = [...document.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Local browsers"),
    );
    expect(localTrigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('a[data-slot="device-row"][href*="grok-daily"]')).not.toBeNull();
    expect(document.querySelector('a[data-slot="device-row"][href*="local-app-two"]')).toBeNull();
    expect(
      document.querySelector('a[data-slot="device-row"][href*="unknown-address"]'),
    ).not.toBeNull();
    if (!(localTrigger instanceof HTMLButtonElement))
      throw new Error("Local browser disclosure not found");
    await act(async () => localTrigger.click());
    await settle();

    const group = [...document.querySelectorAll('[data-slot="browser-destination-group"]')].find(
      (group) => group.textContent?.includes("localhost:8793/checkout"),
    );
    const trigger = group?.querySelector("button");
    expect(trigger?.textContent).toContain("localhost:8793/checkout");
    expect(trigger?.textContent).toContain("3 browsers");
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(
      document.querySelector('a[data-slot="device-row"][href*="historical-first"]'),
    ).toBeNull();
    expect(
      document.querySelector('a[data-slot="device-row"][href*="local-app-two"]'),
    ).not.toBeNull();

    if (!(trigger instanceof HTMLButtonElement))
      throw new Error("Destination disclosure not found");
    await act(async () => trigger.click());
    await settle();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    for (const browser of browsers.slice(0, 3)) {
      const link = group?.querySelector<HTMLAnchorElement>(
        `a[data-slot="device-row"][href*="${browser.id}"]`,
      );
      expect(link?.textContent).toContain(browser.name);
      expect(link?.getAttribute("href")).toContain(`/environments/${browser.id}`);
      expect(new URL(link!.href).searchParams.get("returnTo")).toBe(returnTo);
    }
  });

  it("reveals matching saved browsers by address and supports exact historical identity search", async () => {
    await render("/devices?q=8793%2Fcheckout");

    expect(
      document
        .querySelector('[data-slot="browser-destination-group"] button')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      document.querySelectorAll('a[data-slot="device-row"][href*="historical-"]'),
    ).toHaveLength(3);
    expect(document.querySelector('a[data-slot="device-row"][href*="local-app-two"]')).toBeNull();
  });

  it("links directly to an exact historical search match without substituting another browser", async () => {
    await render(`/devices?q=historical-first&returnTo=${encodeURIComponent(returnTo)}`);

    const link = document.querySelector<HTMLAnchorElement>('a[data-slot="device-row"]');
    expect(link?.textContent).toContain("Browser 1");
    expect(link?.getAttribute("href")).toContain("/environments/historical-first");
    expect(new URL(link!.href).searchParams.get("returnTo")).toBe(returnTo);
    expect(document.querySelectorAll('a[data-slot="device-row"]')).toHaveLength(1);
  });

  it("removes repeated browser status labels without implying live readiness", async () => {
    await render("/devices?q=grok");

    const browser = document.querySelector(
      'a[data-slot="device-row"][href="/environments/grok-daily"]',
    );
    expect(browser?.querySelector('[data-slot="library-row-status"]')).toBeNull();
    expect(browser?.textContent).not.toContain("Saved browser");
    expect(browser?.textContent).not.toContain("Ready");
    expect(document.body.textContent).not.toContain("saved browsers");
  });

  it("identifies Android visually and with text without inventing device readiness", async () => {
    await render("/devices");

    const android = document.querySelector('a[data-slot="device-row"][href="/devices/samsung"]');
    expect(android?.querySelector('[data-slot="android-device-icon"]')).not.toBeNull();
    expect(android?.textContent).toContain("Android · Physical device");
    expect(android?.textContent).toContain("Needs attention");
    expect(android?.textContent).not.toContain("Ready");
  });
});
