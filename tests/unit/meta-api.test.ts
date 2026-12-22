import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { fetchMediaComments, listInboxChats, MetaApiError, MetaNetworkError, sendDirectMessage, sendPublicCommentReply } from "@/lib/meta-api";

let handler: http.RequestListener = (_q, s) => s.end("{}");
const server = http.createServer((q, s) => handler(q, s));
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.META_GRAPH_BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v26.0`;
  process.env.META_FETCH_TIMEOUT_MS = "300";
});
after(() => { server.closeAllConnections(); server.close(); });
const json = (status: number, body: unknown): http.RequestListener => (_q, s) => {
  s.writeHead(status, { "Content-Type": "application/json" });
  s.end(JSON.stringify(body));
};

describe("answers from Meta", () => {
  it("keeps Meta's own error code", async () => {
    handler = json(400, { error: { message: "no", code: 10, error_subcode: 2534022 } });
    await assert.rejects(sendDirectMessage("ig", "t", "p", { text: "x" }), (e: unknown) => e instanceof MetaApiError && e.code === 10 && e.subcode === 2534022);
  });
  it("copes with an error page that isn't JSON", async () => {
    handler = (_q, s) => { s.writeHead(502); s.end("<html>"); };
    await assert.rejects(sendDirectMessage("ig", "t", "p", { text: "x" }), (e: unknown) => e instanceof MetaApiError && e.httpStatus === 502);
  });
  it("no answer is an unknown result", async () => {
    handler = () => {};
    await assert.rejects(sendPublicCommentReply("t", "c", "x"), MetaNetworkError);
  });
  it("an answer that stops halfway is an unknown result too", async () => {
    // Meta has already accepted the message here, so it must not be treated as "never sent".
    handler = (_q, s) => { s.writeHead(200, { "Content-Type": "application/json" }); s.write('{"id":'); };
    await assert.rejects(sendPublicCommentReply("t", "c", "x"), MetaNetworkError);
  });
});

describe("reading lists", () => {
  it("follows every page of comments", async () => {
    handler = (q, s) => {
      const second = q.url!.includes("after=1");
      json(200, second ? { data: [{ id: "c2" }] } : { data: [{ id: "c1" }], paging: { next: `${process.env.META_GRAPH_BASE}/m/comments?after=1` } })(q, s);
    };
    assert.deepEqual((await fetchMediaComments("m", "t")).map((c) => c.id), ["c1", "c2"]);
  });
  it("lists the other person of each chat", async () => {
    handler = json(200, { data: [{ id: "1", participants: { data: [{ id: "ig" }, { id: "p" }] } }, { id: "2", participants: { data: [{ id: "ig" }] } }] });
    assert.deepEqual((await listInboxChats("ig", "t")).map((c) => c.igsid), ["p"]);
  });
});
