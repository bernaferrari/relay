// A self-contained sample checkout. No accounts, network, or external services.
const { test, expect } = require("@playwright/test");

test.beforeEach(async ({ page }) => {
  await page.setContent(`
    <h1>Pantry</h1>
    <label>Item <select id="item">
      <option value="4">Tea</option><option value="6">Coffee</option>
      <option value="3">Milk</option><option value="5">Cocoa</option>
    </select></label>
    <label>Quantity <input type="number" value="1" min="1" id="quantity"></label>
    <label><input type="checkbox" id="delivery">Delivery</label>
    <button data-testid="add-item" onclick="add()">Add to basket</button>
    <output aria-label="Basket total">$0</output>
    <button onclick="discount()">Apply 50% coupon</button>
    <button onclick="reset()">Clear basket</button>
    <button onclick="account.showModal()">Orders</button>
    <button onclick="account.showModal()">Saved cards</button>
    <button onclick="account.showModal()">Edit address</button>
    <dialog id="account">Sign-in required.</dialog>
    <script>
      let subtotal = 0;
      function update() {
        document.querySelector("output").textContent = "$" + (subtotal + (delivery.checked ? 2 : 0));
      }
      function add() { subtotal += Number(item.value) * Number(quantity.value); update(); }
      function reset() { subtotal = 0; delivery.checked = false; update(); }
      // Deliberate regression in the sample product.
      function discount() { subtotal *= .75; update(); }
    </script>
  `);
});

const items = [
  ["Tea", 4],
  ["Coffee", 6],
  ["Milk", 3],
  ["Cocoa", 5],
];
const add = (page) => page.getByRole("button", { name: "Add to basket" }).click();
const total = (page) => page.getByRole("status", { name: "Basket total" });

for (const [name, price] of items) {
  for (const count of [1, 3]) {
    for (const delivery of [false, true]) {
      test(`${name} × ${count}, ${delivery ? "delivery" : "pickup"}`, async ({ page }) => {
        await page.getByLabel("Item").selectOption({ label: name });
        await page.getByLabel("Quantity").fill(String(count));
        if (delivery) await page.getByLabel("Delivery").check();
        await add(page);
        await expect(total(page)).toHaveText("$" + (price * count + (delivery ? 2 : 0)));
      });
    }
  }
}

test("Clear a delivered basket", async ({ page }) => {
  await page.getByLabel("Delivery").check();
  await add(page);
  await page.getByRole("button", { name: "Clear basket" }).click();
  await expect(total(page)).toHaveText("$0");
  await expect(page.getByLabel("Delivery")).not.toBeChecked();
});

test("Add two different items", async ({ page }) => {
  await add(page);
  await page.getByLabel("Item").selectOption({ label: "Coffee" });
  await add(page);
  await expect(total(page)).toHaveText("$10");
});

test("Reset quantity before checkout", async ({ page }) => {
  await page.getByLabel("Quantity").fill("3");
  await add(page);
  await page.getByLabel("Quantity").fill("1");
  await add(page);
  await expect(total(page)).toHaveText("$16");
});

for (const section of ["Orders", "Saved cards", "Edit address"]) {
  test("Account · " + section, async ({ page }) => {
    await page.getByRole("button", { name: section }).click();
    const login = page.getByRole("dialog");
    if ((await login.isVisible()) && (await login.innerText()) === "Sign-in required.")
      throw new Error("Sign-in required. Test account session expired.");
    await expect(page.getByRole("heading", { name: section })).toBeVisible();
  });
}

test("Coupon halves the total", async ({ page }) => {
  await add(page);
  await page.getByRole("button", { name: "Apply 50% coupon" }).click();
  await expect(total(page)).toHaveText("$2", { timeout: 500 });
});

test("Add with the public test ID", async ({ page }) => {
  await page.getByTestId("add-product").click({ timeout: 900 });
  await expect(total(page)).toHaveText("$4");
});

test.describe("Transport", () => {
  test.describe.configure({ retries: 1 });
  test("Catalog recovers on retry", async ({ page }, info) => {
    if (!info.retry) throw new Error("Catalog temporarily unavailable");
    await expect(page.getByRole("heading")).toHaveText("Pantry");
  });
});
