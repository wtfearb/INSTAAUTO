/**
 * Phase 10: from a comment to an order on the client's own website, in a real browser.
 * Same setup as phase0.ts, plus the website running locally (E2E_SITE) with INSTAAUTO_URL set to
 * this app and the same ORDER_API_SECRET. Run: npx tsx scripts/e2e/phase10-website.ts
 */
import { Browser } from "./browser";
import { admin, APP, check, commentEvent, db, drain, messageEvent, report, resetDb, sentMessages, sleep, webhook } from "./lib";

const SITE = process.env.E2E_SITE ?? "http://127.0.0.1:3201";
const PAGE = "https://vakratunda-mahakaya.vercel.app/product/tulsi-seed-eco-ganesha-planter";

const press = async (b: Browser, words: string) => {
  const find = `[...document.querySelectorAll("button, a")].find((e) => __seen(e) && !e.disabled && __words(e).toLowerCase().startsWith(${JSON.stringify(words.toLowerCase())}))`;
  if (!(await b.until(find))) throw new Error(`No "${words}" button. The page says:\n${(await b.text()).slice(0, 600)}`);
  await sleep(400); // the page slides in; a click before it settles lands beside the button
  await b.mouse(find);
};
const dms = async (who: string) => (await sentMessages()).filter((s) => s.body?.recipient?.id === `igsid_${who}`).map((s) => s.body.message);
const words = (m: any): string => m?.text ?? m?.attachment?.payload?.text ?? "";
const until = async (ok: () => Promise<boolean>, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await ok()) return true; return false; };

async function main() {
  await db.connect();
  await resetDb();
  const flow = {
    version: 1, start: "a", steps: [
      { id: "a", blocks: [{ type: "text", text: "Hi {name}!", buttons: [{ type: "step", title: "See details", next: "b" }] }] },
      { id: "b", blocks: [{ type: "text", text: "Tulsi Seed Ganesha", buttons: [{ type: "link", title: "Order now" }] }] },
    ],
  };
  const made = await admin(`/api/rules`, { method: "POST", body: JSON.stringify({
    name: "Tulsi", trigger_keyword: "tulsi", dm_text: "Hi", flow, destination_url: PAGE,
    order_text: "Thank you for your order, {name}! 🙏 {items} is confirmed. Order no. {order}.",
    reminder_text: "Hi {name}, you haven't completed your purchase yet.", reminder_minutes: 5,
  }) });
  check("the campaign saves", made.status === 201, made.text);

  /** Comments, taps See details, and gives the address Order now opens, on the local copy of the website. */
  const visit = async (who: string) => {
    await webhook(commentEvent(`c_${who}`, "tulsi", { id: `igsid_${who}`, username: who }));
    await drain();
    await webhook(messageEvent(`m_${who}`, `igsid_${who}`, "See details", `F:${made.json.rule.id}:b`));
    await drain();
    const link = (await dms(who)).at(-1)?.attachment?.payload?.buttons?.[0]?.url as string;
    const res = await fetch(link, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (iPhone) Instagram" } });
    return res.headers.get("location")!.replace("https://vakratunda-mahakaya.vercel.app", SITE);
  };
  const buy = async (b: Browser) => {
    await press(b, "Buy Now");
    await b.until(`document.querySelector('input[name="fullName"]')`);
    for (const [k, v] of Object.entries({ fullName: "Test Buyer", email: "buyer@example.com", phone: "9876543210" })) await b.fill(k, v);
    for (const [id, v] of [["street", "1 Test Road"], ["pin", "500033"]]) {
      await b.js(`(() => { const e = [...document.querySelectorAll("input, textarea")].find((x) => (x.id + x.name).toLowerCase().includes(${JSON.stringify(id)}));
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    }
    await press(b, "Continue to Delivery");
    await press(b, "Continue to Payment");
    await press(b, "COD");
    await press(b, "Place Order");
    await b.until(`location.pathname === "/order-confirmation"`, 10_000);
    return b.js<string>(`new URLSearchParams(location.search).get("orderId")`);
  };

  const b = await Browser.open();
  try {
    console.log("Someone who orders");
    const asha = await visit("asha");
    check("the link carries the visitor's code", /\?ia=\w{8}$/.test(asha), asha);
    const planned = () => db.query(`SELECT 1 FROM outbound_jobs WHERE recipient_ref = 'igsid_asha' AND status = 'PENDING' AND payload->>'kind' = 'REMINDER'`);
    check("a reminder is waiting", await until(async () => (await planned()).rowCount === 1));
    await b.goto(asha);
    check("the code is taken out of the address", await b.until(`location.search === ""`), await b.js(`location.href`));
    const no = await buy(b);
    check("the order goes through", /^VM-\d{4}-\d{4}$/.test(no), no);
    await until(async () => (await dms("asha")).some((m) => words(m).startsWith("Thank you")));
    const thanks = (await dms("asha")).map(words).filter((t) => t.startsWith("Thank you"));
    check("one thank-you, with the right product and order number", thanks.length === 1 && thanks[0] === `Thank you for your order, @asha! 🙏 Tulsi Seed Eco Ganesha (with Planter Pot) is confirmed. Order no. ${no}.`, thanks);
    check("and the reminder is gone", (await planned()).rowCount === 0);

    console.log("Someone who looks but doesn't order");
    await b.goto(await visit("bela"));
    await b.until(`location.search === ""`);
    await drain();
    check("nothing yet", !(await dms("bela")).some((m) => words(m).includes("completed your purchase")));
    await db.query(`UPDATE outbound_jobs SET scheduled_for = NOW() WHERE payload->>'kind' = 'REMINDER'`);
    await drain(2);
    const nudge = (await dms("bela")).filter((m) => words(m) === "Hi @bela, you haven't completed your purchase yet.");
    check("one reminder with a button", nudge.length === 1 && nudge[0].attachment.payload.buttons[0].title === "Complete my order", nudge);
    check("nobody gets both", !(await dms("asha")).some((m) => words(m).includes("completed your purchase")));

    console.log("Someone who came by themself");
    await b.goto(`${SITE}/product/tulsi-seed-eco-ganesha-planter`);
    await b.js(`localStorage.clear()`);
    await b.goto(`${SITE}/product/tulsi-seed-eco-ganesha-planter`);
    const before = (await db.query(`SELECT 1 FROM website_orders`)).rowCount;
    check("can still order", /^VM-/.test(await buy(b)));
    await sleep(500);
    check("and nothing is reported", (await db.query(`SELECT 1 FROM website_orders`)).rowCount === before);

    console.log("The website's own order route");
    const post = async (body: unknown) => (await fetch(`${SITE}/api/orders`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })).status;
    const code = new URL(asha).searchParams.get("ia");
    check("refuses junk", (await Promise.all([post("junk"), post({}), post(null), post({ token: "../x", orderId: no }), post({ token: code, orderId: "<b>" })])).every((s) => s === 400));
    check("an unknown code is not passed on as fine", (await post({ token: "zzzzzzzz", orderId: "VM-2026-1111" })) === 502);
    await post({ token: code, orderId: no, items: [{ slug: "tulsi-seed-eco-ganesha-planter" }] });
    await post({ token: code, orderId: "VM-2026-2222", items: [{ slug: "You won! evil.example" }, { slug: "rajwada-sinhasan-clay-ganesha", quantity: 2 }, null] });
    await until(async () => (await dms("asha")).filter((m) => words(m).startsWith("Thank you")).length === 2);
    const all = (await dms("asha")).map(words).filter((t) => t.startsWith("Thank you"));
    check("the same order isn't thanked twice, and only our own product names are used", all.length === 2 && all[1]!.includes("🙏 2 × Rajwada Sinhasan Clay Ganesha is confirmed"), all);
    check("no errors in the pages", b.errors.length === 0, b.errors);
  } finally {
    await b.close();
    await db.end();
  }
  console.log(`(${APP} and ${SITE})`);
  process.exit(report() > 0 ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
