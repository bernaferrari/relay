import assert from "node:assert/strict";
import test from "node:test";
import { recipeNetworkStubGlobToRegex, recipeNetworkStubsSchema } from "./recipe-network-stub.js";

test("network stub exact URLs are canonicalized and globs keep Playwright-style semantics", () => {
  assert.equal(
    recipeNetworkStubGlobToRegex("http://EXAMPLE.com").test("http://example.com/"),
    true,
  );
  assert.equal(
    recipeNetworkStubGlobToRegex("https://shop.example/cart?mode=empty").test(
      "https://shop.example/cart?mode=empty",
    ),
    true,
  );
  assert.equal(
    recipeNetworkStubGlobToRegex("**/api/{cart,basket}").test("https://shop.example/api/cart"),
    true,
  );
  assert.equal(
    recipeNetworkStubGlobToRegex("**/api/*").test("https://shop.example/api/items"),
    true,
  );
  assert.equal(
    recipeNetworkStubGlobToRegex("**/api/*").test("https://shop.example/api/items/1"),
    false,
  );
  assert.throws(() => recipeNetworkStubGlobToRegex("**/api/{cart"), /unmatched '\{'/u);
});

test("network stub schemas reject ambiguous relative matchers", () => {
  assert.equal(recipeNetworkStubsSchema.safeParse([{ url: "/api/cart" }]).success, false);
});
