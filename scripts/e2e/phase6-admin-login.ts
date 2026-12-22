/**
 * Admin login page checks: the password page, the signed cookie, sign out, and the limit on tries.
 * Run with the app and the test database up: npx tsx scripts/e2e/phase6-admin-login.ts
 */
import { createAdminSession } from "../../src/lib/admin-session";
import { admin, APP, check, db, report } from "./lib";

const PASSWORD = process.env.ADMIN_PASSWORD ?? "admin_pw";
let ipCounter = 0;
const freshIp = () => `10.6.0.${++ipCounter}`;

const get = (path: string, cookie = "") => fetch(`${APP}${path}`, { headers: cookie ? { Cookie: cookie } : {}, redirect: "manual" });
const login = (password: unknown, ip = freshIp()) =>
  fetch(`${APP}/api/admin-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify({ password }),
  });
const goesToLogin = (r: Response) => r.status === 307 && new URL(r.headers.get("location") ?? "/", APP).pathname === "/admin/login";

async function main() {
  await db.connect();
  await db.query(`DELETE FROM rate_limits WHERE key LIKE 'admin-login:%'`);

  console.log("Signed out");
  check("admin page sends you to the login page", goesToLogin(await get("/admin")));
  check("Connect Instagram sends you to the login page", goesToLogin(await get("/api/auth/meta/start")));
  check("a path that only starts like the login page is still locked", goesToLogin(await get("/admin/login/x")));
  for (const path of ["/api/admin/clients", "/api/rules", "/api/admin/health"]) {
    const r = await get(path);
    check(`${path} answers 401 with no browser password box`, r.status === 401 && !r.headers.get("www-authenticate"), r.status);
  }
  const page = await get("/admin/login");
  const html = await page.text();
  check("login page opens", page.status === 200 && html.includes('type="password"'), page.status);

  console.log("Signing in");
  const wrong = await login("not-the-password");
  check("a wrong password is refused and sets no cookie", wrong.status === 401 && !wrong.headers.get("set-cookie"), wrong.status);
  const odd = await login({ a: 1 });
  check("a password that isn't text is refused", odd.status === 400 && !odd.headers.get("set-cookie"), odd.status);
  const ok = await login(PASSWORD);
  const setCookie = ok.headers.get("set-cookie") ?? "";
  check("the right password signs in", ok.status === 200 && setCookie.startsWith("ia_admin="), ok.status);
  check("the cookie is hidden from scripts and other sites", /httponly/i.test(setCookie) && /samesite=lax/i.test(setCookie), setCookie.replace(/=[^;]+/, "=..."));
  check("the cookie does not contain the password", !setCookie.includes(PASSWORD));
  const cookie = setCookie.split(";")[0]!;
  check("the cookie opens the admin page", (await get("/admin", cookie)).status === 200);
  check("the cookie opens the admin APIs", (await get("/api/admin/clients", cookie)).status === 200);
  const again = await get("/admin/login", cookie);
  check("the login page sends you on when signed in", again.status === 307 && new URL(again.headers.get("location") ?? "/", APP).pathname === "/admin");

  console.log("Bad cookies");
  const [exp, sig] = cookie.slice("ia_admin=".length).split(".");
  const refused = async (name: string, value: string) => check(name, (await get("/api/admin/clients", `ia_admin=${value}`)).status === 401);
  await refused("a cookie with a later end date is refused", `${Number(exp) + 9999}.${sig}`);
  await refused("a cookie with no signature is refused", `${exp}`);
  await refused("a nonsense cookie is refused", "abc.zz.%%");
  await refused("an expired cookie is refused", await createAdminSession(Date.now() - 8 * 24 * 60 * 60 * 1000));
  process.env.ADMIN_PASSWORD = "another-password";
  await refused("changing the password ends old sign-ins", await createAdminSession());
  process.env.ADMIN_PASSWORD = PASSWORD;

  console.log("Limit and sign out");
  const ip = freshIp();
  for (let i = 0; i < 10; i += 1) await login("guess", ip);
  const blocked = await login(PASSWORD, ip);
  check("after 10 tries even the right password waits", blocked.status === 429 && !blocked.headers.get("set-cookie"), blocked.status);
  check("another address can still sign in", (await login(PASSWORD)).status === 200);
  const out = await fetch(`${APP}/api/admin-session`, { method: "DELETE", headers: { Cookie: cookie } });
  check("sign out removes the cookie", out.status === 200 && /ia_admin=;/.test(out.headers.get("set-cookie") ?? ""), out.status);
  check("scripts can still use the password header", (await admin("/api/admin/clients")).status === 200);

  await db.query(`DELETE FROM rate_limits WHERE key LIKE 'admin-login:%'`);
  await db.end();
  process.exit(report() ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
