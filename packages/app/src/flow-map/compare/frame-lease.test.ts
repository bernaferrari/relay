import { afterEach, expect, it, vi } from "vitest";
import { leaseFrame } from "./frame-lease";

const source = "relay-run-frame://run/image";
const png = new Blob(["test"], { type: "image/png" });

afterEach(() => {
  vi.restoreAllMocks();
});

it("shares active consumers within the same loader and releases the last reference", async () => {
  const load = vi.fn(async () => png);
  const other = vi.fn(async () => png);
  vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const thumb = leaseFrame(load, source);
  const detail = leaseFrame(load, source);
  const independent = leaseFrame(other, source);
  expect(await thumb.ready).toBe("blob:first");
  expect(await detail.ready).toBe("blob:first");
  expect(await independent.ready).toBe("blob:second");
  expect(load).toHaveBeenCalledTimes(1);
  expect(other).toHaveBeenCalledTimes(1);
  thumb.release();
  expect(revoke).not.toHaveBeenCalled();
  detail.release();
  expect(revoke).toHaveBeenCalledWith("blob:first");
  independent.release();
  expect(revoke).toHaveBeenCalledWith("blob:second");
});

it("drops late images and allows a new lease while an older failed one is still mounted", async () => {
  const load = vi.fn(async () => png).mockRejectedValueOnce(Error("offline"));
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:good");
  const failed = leaseFrame(load, source);
  await expect(failed.ready).rejects.toThrow("offline");
  const pending = leaseFrame(load, source);
  pending.release();
  expect(await pending.ready).toBeUndefined();
  expect(create).not.toHaveBeenCalled();
  const good = leaseFrame(load, source);
  failed.release();
  const thumb = leaseFrame(load, source);
  expect(await thumb.ready).toBe("blob:good");
  expect(await good.ready).toBe("blob:good");
  expect(create).toHaveBeenCalledTimes(1);
  thumb.release();
  good.release();
});
