/** A post that takes off: everyone still gets their DM the same day. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { campaign, comment, meta, pass, sendAll, setting, useTestApp } from "./setup";

useTestApp();
const dmsTo = () => meta.dms().map((d) => d.body.recipient.comment_id);

describe("a busy post, at the starting limit of 90 an hour", () => {
  it("200 comments at once are all answered within 3 hours", async () => {
    await campaign();
    await setting("pace_per_min = 12");
    for (let i = 0; i < 200; i += 1) await comment(`c${i}`, `p${i}`);
    let minutes = 0;
    for (; meta.dms().length < 200 && minutes < 180; minutes += 4) {
      await sendAll();
      await pass(4);
    }
    assert.equal(meta.dms().length, 200, `${meta.dms().length} sent after ${minutes} minutes`);
    assert.deepEqual(dmsTo(), Array.from({ length: 200 }, (_, i) => `c${i}`));
  });
  it("200 comments with a 30-minute block in the middle: all still sent within 3 hours", async () => {
    await campaign();
    await setting("pace_per_min = 12");
    for (let i = 0; i < 200; i += 1) await comment(`c${i}`, `p${i}`);
    let minutes = 0;
    meta.answer = () => (meta.dms().length >= 60 && minutes < 50 ? { status: 400, body: { error: { message: "refused", code: 100, error_subcode: 2534001 } } } : undefined);
    for (; meta.dms().length < 200 && minutes < 180; minutes += 4) {
      await sendAll();
      await pass(4);
    }
    assert.equal(meta.dms().length, 200, `${meta.dms().length} sent after ${minutes} minutes`);
  });
});
