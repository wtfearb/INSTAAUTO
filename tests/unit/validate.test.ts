import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bool, destination, email, errorResponse, httpsUrl, InputError, int, isoDate, safeDestination, slug, str, uuidOrNull } from "@/lib/validate";

const refused = (fn: () => unknown, words?: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof InputError && (!words || words.test(e.message)));

describe("basic fields", () => {
  it("trims text and treats blanks as empty", () => {
    assert.equal(str("  hi ", "x"), "hi");
    assert.equal(str("   ", "x"), null);
    refused(() => str(" ", "Name", { required: true }), /Name is required/);
    refused(() => str("abcd", "Name", { max: 3 }));
    refused(() => str(5, "Name"));
  });
  it("accepts whole numbers in range only", () => {
    assert.equal(int("7", "n", 1, 10), 7);
    assert.equal(int("", "n", 1, 10), null);
    for (const bad of ["1.5", 0, 11, "abc"]) refused(() => int(bad, "n", 1, 10));
  });
  it("takes real true/false only", () => {
    assert.equal(bool(false, "b"), false);
    refused(() => bool("false", "b"));
  });
  it("reads dates, emails and link names", () => {
    assert.equal(isoDate("2026-12-22T00:00:00Z", "d"), "2026-12-22T00:00:00.000Z");
    refused(() => isoDate("soon", "d"));
    assert.equal(email(" Asha@Example.COM ", "Email"), "asha@example.com");
    for (const bad of ["asha", "a@b", "a b@c.com"]) refused(() => email(bad, "Email"));
    assert.equal(slug("Diwali Hamper #1!", "s"), "diwali-hamper-1");
    refused(() => slug("!!!", "s"));
  });
  it("hides nothing but keeps our own messages readable", () => {
    assert.equal(errorResponse(new InputError("Bad")).status, 400);
    assert.equal(errorResponse(new Error("x")).status, 500);
  });
});

describe("ids", () => {
  it("accepts a real id", () => {
    assert.equal(uuidOrNull("6f1c1d8e-7a7b-4f0e-9a51-2f3b8f1b2c3d", "id"), "6f1c1d8e-7a7b-4f0e-9a51-2f3b8f1b2c3d");
  });
  it("refuses 36 characters that are not an id", () => {
    refused(() => uuidOrNull("-".repeat(36), "id"));
    refused(() => uuidOrNull("abcdefabcdefabcdefabcdefabcdefabcdef", "id"));
  });
});

describe("where buyers go", () => {
  it("keeps https websites", () => {
    assert.equal(destination("https://shop.example/a", "d"), "https://shop.example/a");
    assert.equal(httpsUrl("https://shop.example/a", "d"), "https://shop.example/a");
  });
  it("refuses unsafe links", () => {
    for (const bad of ["http://a.example", "javascript:alert(1)", "data:text/html,x", "https://u:p@a.example"]) {
      refused(() => destination(bad, "d"));
      assert.equal(safeDestination(bad), null);
    }
  });
  it("turns a WhatsApp number with its country code into a link", () => {
    assert.equal(destination("+91 98765 43210", "d"), "https://wa.me/919876543210");
    assert.equal(destination("919876543210", "d"), "https://wa.me/919876543210");
    assert.equal(destination("+65 9123 4567", "d"), "https://wa.me/6591234567");
  });
  it("asks for the country code when an Indian mobile number comes without it", () => {
    // wa.me/9876543210 would open a chat with a number in another country.
    refused(() => destination("98765 43210", "d"), /country code/);
    refused(() => destination("098765 43210", "d"), /country code/);
  });
});
