import { expect, it, vi } from "vitest";
import type { BrowserSpacesProductService } from "../data/browser-spaces-product-service";
import { ensureWebsiteBrowser, startManagedBrowser } from "./new-test-browser-setup";

const site = "http://localhost:3000/checkout";
function browserService() {
  const spaces = [
    { id: "personal", startUrl: site, profileRetention: "retain" },
    { id: "other", startUrl: site + "/cart", profileRetention: "ephemeral" },
  ];
  const service = {
    listSpaces: vi.fn(async () => spaces),
    createSpace: vi.fn(async (input) => {
      const created = { ...input, id: "guest" };
      spaces.push(created);
      return created;
    }),
    openSpace: vi.fn(async (targetId) => ({ targetId })),
  };
  return service as typeof service & BrowserSpacesProductService;
}

it("prepares a matching guest browser for a written test without opening a recording session", async () => {
  const service = browserService();
  expect(await ensureWebsiteBrowser(service, site)).toBe("guest");
  expect(await ensureWebsiteBrowser(service, site)).toBe("guest");
  expect(service.createSpace).toHaveBeenCalledExactlyOnceWith({
    name: "localhost:3000",
    startUrl: site,
    profileRetention: "ephemeral",
  });
  expect(service.openSpace).not.toHaveBeenCalled();
  expect(await startManagedBrowser(service, undefined, site)).toBe("guest");
  expect(service.openSpace).toHaveBeenCalledExactlyOnceWith("guest");
});

it("opens the specific saved browser only when explicitly requested", async () => {
  const service = browserService();
  expect(await startManagedBrowser(service, "personal", site)).toBe("personal");
  expect(service.createSpace).not.toHaveBeenCalled();
  expect(service.openSpace).toHaveBeenCalledExactlyOnceWith("personal");
});

it("opens bare local addresses over HTTP in detailed browser setup too", async () => {
  const service = browserService();
  await startManagedBrowser(service, undefined, "localhost:3000/checkout");
  expect(service.createSpace).toHaveBeenCalledWith(expect.objectContaining({ startUrl: site }));
});
