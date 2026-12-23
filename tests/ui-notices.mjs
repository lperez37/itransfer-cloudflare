/**
 * Mock-only browser regressions for every error and dead end a visitor can meet.
 * Run: npm run build:frontend && node tests/ui-notices.mjs
 * Uses the built app from frontend/dist with its real service worker. API answers
 * are fixtures; the only uploads go to a sink in this process that can hang up.
 * UI_ONLY=<regular expression> runs the scenarios whose name matches.
 * UI_TIMEOUT=<ms> raises the 15 s step limit on a busy machine.
 * UI_WORKERS=<n> sets how many scenarios run side by side (3).
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH picks the browser.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const LIMIT = Number(process.env.UI_TIMEOUT || 15000);
const dist = fileURLToPath(new URL("../frontend/dist", import.meta.url));
const locale = async (name) =>
  JSON.parse(await readFile(new URL(`../frontend/src/i18n/locales/${name}.json`, import.meta.url), "utf8"));
const en = await locale("en");
const say = (key, params = {}) => en[key].replace(/\{\{(\w+)\}\}/g, (_, name) => params[name]);

const upload = (count) => say(`request.uploadButton_${count === 1 ? "one" : "other"}`, { count });

const ID = "otter-mole-yak"; // not a combination that iTransfer hands out
const FUTURE = "2099-01-01T00:00:00Z";
const share = { id: ID, title: "Site photos", file_count: 1, password_required: false, downloads_remaining: 5, expires_at: FUTURE,
  files: [{ id: "f1", original_filename: "photo.jpg", file_size: 4_000_000, content_type: "image/jpeg", created_at: FUTURE }] };
const sealed = { ...share, password_required: true, files: [] };
const request = { id: ID, title: "Signed contract", message: null, expires_at: FUTURE, remaining_uploads: 4, max_file_size: null,
  allow_incremental: true, password_required: false, files: [] };
const answer = (status, detail) => ({ status, body: { detail } });
const NO_SHARE = answer(404, "Share not found");
const NO_REQUEST = answer(404, "Request not found");
const SLOW_DOWN = answer(429, "Too many requests. Please slow down.");
const LOCKED = answer(429, "Too many failed attempts. Try again in 15 minutes.");
const DROP = "drop"; // the connection fails before an answer

/** Words that belong in the console, never on the page. */
const RAW = /failed to fetch|upload failed:|networkerror|etag|files\.\d|\b(?:401|403|404|410|429|500|503)\b|share not found|undefined|\{\{/i;

const TYPES = { js: "text/javascript", css: "text/css", html: "text/html", svg: "image/svg+xml", woff2: "font/woff2", json: "application/json", png: "image/png" };

/** Serves the built app like the Worker does, plus an upload sink that can refuse or hang up. */
async function serveApp({ transform } = {}) {
  const state = { hits: [], transform };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    if (url.pathname.startsWith("/sink/")) {
      const total = Number(req.headers["content-length"]);
      const mode = url.pathname.split("/")[2];
      let received = 0;
      state.hits.push(mode);
      req.on("error", () => {});
      req.on("data", (chunk) => {
        received += chunk.length;
        if (mode !== "drop" || received < total * 0.6) return;
        req.pause();
        setTimeout(() => req.socket.destroy(), 400);
      });
      req.on("end", () => {
        res.writeHead(mode === "refuse" ? 403 : 200, { ETag: '"stored"' });
        res.end(mode === "refuse" ? "<Error><Code>AccessDenied</Code></Error>" : "");
      });
      return;
    }
    const file = url.pathname !== "/" && existsSync(dist + url.pathname) ? url.pathname : "/index.html";
    let body = await readFile(dist + file);
    if (state.transform) body = state.transform(file, body) ?? body;
    res.setHeader("Content-Type", TYPES[file.split(".").pop()] || "application/octet-stream");
    res.end(body);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  const stop = () => {
    server.closeAllConnections();
    return new Promise((done) => server.close(done));
  };
  const start = () => new Promise((done) => server.listen(port, "127.0.0.1", done));
  return { base: `http://127.0.0.1:${port}`, state, stop, start };
}

const scenarios = [];
const scenario = (name, run, options = {}) => scenarios.push({ name, run, options });
let browser;
let app;

async function play({ name, run, options }) {
  const { serviceWorkers = "block", lang = "en", viewport = { width: 1100, height: 900 }, ...rest } = options;
  const context = await browser.newContext({ viewport, serviceWorkers, locale: "en-GB", permissions: ["clipboard-read", "clipboard-write"], ...rest });
  const page = await context.newPage();
  page.setDefaultTimeout(LIMIT);
  await context.addInitScript((value) => localStorage.setItem("lang", value), lang);
  const routes = {}; // "GET /public/shares/x" -> an answer, a list of answers to give in turn, or DROP
  const calls = [];
  const problems = [];
  const logs = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => logs.push(message.text()));
  context.on("request", (req) => {
    const url = new URL(req.url());
    if (url.protocol.startsWith("http") && url.hostname !== "127.0.0.1") problems.push(`left the site: ${url.origin}`);
  });
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, "");
    const key = `${req.method()} ${path}`;
    calls.push({ key, body: req.postDataJSON() });
    let found = routes[key];
    if (Array.isArray(found)) found = found.length > 1 ? found.shift() : found[0];
    if (found === DROP) return route.abort("internetdisconnected");
    found ??= path.startsWith("/public/shares/") ? NO_SHARE
      : path.startsWith("/public/requests/") ? NO_REQUEST
        : path === "/auth/options" ? { body: { password: true, email_code: true, password_reset: true } }
          : answer(401, "Not authenticated");
    return route.fulfill({ status: found.status ?? 200, contentType: "application/json", body: JSON.stringify(found.body) });
  });
  const open = async (path = `/${ID}`) => {
    await page.goto(app.base + path);
    return page;
  };
  const count = (key) => calls.filter((call) => call.key === key).length;
  try {
    await run({ page, context, routes, calls, count, open, logs });
    assert.deepEqual(problems, [], "No runtime errors and no request to another site");
    const text = await page.locator("body").innerText().catch(() => "");
    assert.doesNotMatch(text.replaceAll(new URL(app.base).host, ""), RAW, "No raw technical text on the page");
    console.log(`PASS ${name}`);
  } catch (error) {
    error.message = `${name}: ${error.message}`;
    throw error;
  } finally {
    await context.close();
  }
}

const button = (page, key) => page.getByRole("button", { name: say(key), exact: true });
const heading = (page, text) => page.getByRole("heading", { level: 1, name: text, exact: true });
const focused = (locator) => locator.evaluate((element) => element === document.activeElement);

async function until(check, message) {
  for (const end = Date.now() + LIMIT; Date.now() < end; await delay(25)) if (await check()) return;
  assert.fail(`${message} (not within ${LIMIT / 1000} s)`);
}

/** A full page: the right words, focus on the heading, and nothing else announcing them. */
async function deadEnd(page, name) {
  const title = heading(page, say(`notice.${name}.title`));
  await title.waitFor();
  await until(() => focused(title), "Focus moves to the notice");
  const described = await title.evaluate((h1) => document.getElementById(h1.getAttribute("aria-describedby"))?.innerText);
  assert.equal(described, say(`notice.${name}.body`));
  assert.equal(await page.locator(".notice--page").count(), 1);
  assert.equal(await page.getByRole("alert").count(), 0, "Focus already announces it, so there is no live region");
}

/** A notice beside a form: one live region with exactly these words. */
async function alerted(page, text) {
  await page.getByRole("alert").filter({ hasText: text }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 1, "Announced once");
}

async function choose(page, files) {
  await page.locator('input[type="file"]').evaluate((input, list) => {
    const transfer = new DataTransfer();
    for (const [name, size] of list) transfer.items.add(new File([new Uint8Array(size)], name));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, files);
  await page.getByRole("button", { name: upload(files.length), exact: true }).click();
}

const accepts = (mode, ids = ["s1"]) => ({
  body: { files: ids.map((file_id) => ({ file_id, upload_url: `${app.base}/sink/${mode}/${file_id}` })) },
});

const SHARE = `GET /public/shares/${ID}`;
const REQUEST = `GET /public/requests/${ID}`;
const UPLOAD = `POST /public/requests/${ID}/upload`;
const CONFIRM = `POST /public/requests/${ID}/confirm`;
const UNLOCK = `POST /public/shares/${ID}/unlock`;
const DOWNLOAD = `POST /public/shares/${ID}/download`;

/* ---------- Dead ends ---------- */

scenario("a link that opens nothing gets the full notice, without a reason", async ({ page, open, count }) => {
  await open();
  await deadEnd(page, "blank");
  assert.match(say("notice.blank.body"), /expired.*removed.*hidden.*wrong/, "Every possible reason, so none is given away");
  assert.deepEqual([count(SHARE), count(REQUEST)], [1, 1]);
});

scenario("a used-up link says so and offers no address correction", async ({ page, routes, open, count }) => {
  routes[SHARE] = answer(410, "Download limit reached");
  await open();
  await deadEnd(page, "limit");
  assert.equal(count(REQUEST), 0, "410 is a final answer");
  assert.equal(await page.getByLabel(say("notice.address.label")).count(), 0);
  await button(page, "notice.note.copy").click();
  await page.getByRole("status").filter({ hasText: say("notice.note.copied") }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), say("notice.limit.note", { url: `${app.base}/${ID}` }));
});

scenario("a full request says so", async ({ page, routes, open }) => {
  routes[REQUEST] = { body: { ...request, remaining_uploads: 0 } };
  await open();
  await deadEnd(page, "full");
});

for (const [first, second, name] of [
  [SLOW_DOWN, null, "busy"],
  [NO_SHARE, SLOW_DOWN, "busy"],
  [answer(500, "Internal server error"), null, "server"],
  [DROP, null, "network"],
]) {
  scenario(`a lookup that fails (${name}${second ? ", on the request" : ""}) can be tried again in place`, async ({ page, routes, open, logs }) => {
    routes[SHARE] = second ? [first, first, { body: share }] : [first, first, { body: share }];
    if (second) routes[REQUEST] = second;
    await open();
    await deadEnd(page, name);
    assert(logs.some((line) => line.includes("[iTransfer] Could not open the link")), "The detail is in the console");
    await button(page, "notice.retry").click();
    await until(async () => routes[SHARE].length === 1, "The link is looked up again");
    await deadEnd(page, name);
    await button(page, "notice.retry").click();
    await heading(page, share.title).waitFor();
  });
}

scenario("an offline visitor is told so, and the page opens by itself once back online", async ({ page, context, routes, open }) => {
  await context.addInitScript(() => {
    window.online = false;
    Object.defineProperty(Navigator.prototype, "onLine", { get: () => window.online });
  });
  routes[SHARE] = [DROP, { body: share }];
  await open();
  await deadEnd(page, "offline");
  await page.evaluate(() => {
    window.online = true;
    window.dispatchEvent(new Event("online"));
  });
  await heading(page, share.title).waitFor();
});

scenario("a copied note names the link, and a blocked clipboard still shows it", async ({ page, open }) => {
  await open();
  await button(page, "notice.note.copy").click();
  await page.getByRole("status").filter({ hasText: say("notice.note.copied") }).waitFor();
  const note = say("notice.note.text", { url: `${app.base}/${ID}` });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), note);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("denied")); });
  await button(page, "notice.note.copy").click();
  await page.getByRole("status").filter({ hasText: say("notice.note.blocked") }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: say("notice.note.copy") }).inputValue(), note);
});

/* ---------- Address correction ---------- */

scenario("a typo in the address can be corrected with the keyboard alone", async ({ page, routes, open, count }) => {
  routes["GET /public/shares/otter-mole-yam"] = { body: { ...share, id: "otter-mole-yam", title: "The right link" } };
  await open();
  await deadEnd(page, "blank");
  const field = page.getByLabel(say("notice.address.label"));
  for (let i = 0; i < 6 && !(await focused(field)); i++) await page.keyboard.press("Tab");
  assert(await focused(field), "Tab reaches the address from the heading");
  assert.equal(await field.inputValue(), ID);

  await page.keyboard.press("Enter");
  await until(() => count(SHARE) === 2, "Enter on the same address looks again");
  await deadEnd(page, "blank");
  for (let i = 0; i < 6 && !(await focused(field)); i++) await page.keyboard.press("Tab");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("m");
  await button(page, "notice.address.open").waitFor();
  await page.keyboard.press("Enter");
  await heading(page, "The right link").waitFor();
  assert.equal(page.url(), `${app.base}/otter-mole-yam`);
  await page.goBack();
  await deadEnd(page, "blank");
  assert.equal(await field.inputValue(), ID);
});

scenario("the address correction takes only link names and never leaves the site", async ({ page, open, calls }) => {
  await open();
  await deadEnd(page, "blank");
  const field = page.getByLabel(say("notice.address.label"));
  const before = calls.length;
  const host = new URL(app.base).host;
  for (const text of [
    "abc", "x".repeat(65), "otter/mole", "../dashboard", "//example.com", "https://example.com/otter-mole", "example.com/otter-mole",
    `https://${host}.example.com/otter-mole`, `https://${host}@example.com/otter-mole`, "javascript:alert(1)", "otter%2Fmole", "ötter-mole", "login", "set-password",
    `${host}/dashboard`,
  ]) {
    await field.fill(text);
    await page.keyboard.press("Enter");
    await alerted(page, say("notice.address.invalid"));
    assert.equal(await field.getAttribute("aria-invalid"), "true", text);
    assert.equal(await field.evaluate((input) => document.getElementById(input.getAttribute("aria-describedby")).innerText.trim()), say("notice.address.invalid"));
    assert(await focused(field), "The field keeps focus");
    assert.equal(page.url(), `${app.base}/${ID}`, text);
  }
  assert.equal(calls.length, before, "Nothing is looked up for an invalid name");
  await field.fill("otter-moles");
  assert.equal(await page.getByRole("alert").count(), 0, "Typing clears the note");
});

scenario("a pasted link to this site or a name with spaces opens as a link name", async ({ page, routes, open }) => {
  routes["GET /public/shares/otter-mole-yam"] = { body: { ...share, title: "The right link" } };
  for (const text of ["BASE/otter-mole-yam?from=mail#top", " otter mole yam "]) {
    await open();
    await deadEnd(page, "blank");
    // On a phone the button is the way in: it puts the cursor in the address.
    await button(page, "notice.address.edit").tap();
    const field = page.getByLabel(say("notice.address.label"));
    assert(await focused(field));
    await field.fill(text.replace("BASE", app.base));
    await button(page, "notice.address.open").tap();
    await heading(page, "The right link").waitFor();
    assert.equal(page.url(), `${app.base}/otter-mole-yam`);
  }
}, { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

/* ---------- Passwords and downloads ---------- */

scenario("a wrong password keeps the field ready, and a lockout and a rate limit say what they are", async ({ page, routes, open }) => {
  routes[SHARE] = { body: sealed };
  routes[UNLOCK] = [answer(401, "Invalid password"), answer(401, "Invalid password"), LOCKED, SLOW_DOWN, DROP, { body: { files: share.files } }];
  await open();
  const field = page.locator("#public-share-password");
  const unlock = button(page, "share.unlock");
  await field.fill("march");
  await unlock.click();
  await alerted(page, say("notice.password.body"));
  await page.getByRole("heading", { level: 2, name: say("notice.password.title") }).waitFor();
  assert.equal(await field.getAttribute("aria-invalid"), "true");
  await until(() => focused(field), "The field has focus again");
  assert.deepEqual(await field.evaluate((input) => [input.selectionStart, input.selectionEnd]), [0, 5], "Typing replaces the wrong password");

  const first = await page.getByRole("alert").elementHandle();
  await unlock.click();
  await until(() => first.evaluate((node) => !node.isConnected), "A second wrong password is announced again");
  await alerted(page, say("notice.password.body"));
  await unlock.click();
  await alerted(page, say("notice.locked.body"));
  assert.equal(await field.getAttribute("aria-invalid"), null, "A lockout doesn't mean that this password is wrong");
  await unlock.click();
  await alerted(page, say("notice.busy.short"));
  await unlock.click();
  await alerted(page, say("notice.unlock.network"));
  await unlock.click();
  await page.getByText("photo.jpg", { exact: true }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
});

scenario("a download that fails says why, and a link that ended meanwhile gets its page", async ({ page, routes, open }) => {
  routes[SHARE] = { body: share };
  routes[DOWNLOAD] = [SLOW_DOWN, DROP, answer(500, "Internal server error"), answer(410, "Download limit reached")];
  await open();
  const download = button(page, "share.downloadAll");
  for (const key of ["notice.busy.short", "notice.download.network", "notice.download.server"]) {
    await download.click();
    await alerted(page, say(key));
  }
  await download.click();
  await deadEnd(page, "limit");
});

/* ---------- Uploads ---------- */

scenario("a dropped upload shows how far it got and can be sent again", async ({ page, routes, open, count, logs }) => {
  routes[REQUEST] = { body: request };
  routes[UPLOAD] = [accepts("drop"), accepts("store")];
  routes[CONFIRM] = { body: { detail: "OK" } };
  await open();
  await choose(page, [["site-video.mp4", 40_000_000]]);
  await alerted(page, say("notice.upload.network"));
  const title = await page.getByRole("heading", { level: 2 }).innerText();
  const percent = Number(/^site-video\.mp4 came down at (\d+)%$/.exec(title)?.[1]);
  assert(percent > 0 && percent < 100, title);
  await until(() => page.locator(".notice__art").evaluate((svg) => svg.dataset.motion === "done"), "The drawing comes to rest");
  assert.equal(await page.locator(".notice__art text").textContent(), `${percent}%`);
  assert(logs.some((line) => line.includes("[iTransfer] Upload failed")), "The detail is in the console");
  const again = button(page, "notice.upload.again");
  await until(() => focused(again), "The next step has focus");
  await again.click();
  await page.getByRole("heading", { name: say("request.filesUploaded") }).waitFor();
  assert.deepEqual([count(UPLOAD), count(CONFIRM)], [2, 1]);
});

scenario("an upload that storage or iTransfer turns away says so in plain words", async ({ page, routes, open }) => {
  routes[REQUEST] = { body: request };
  routes[UPLOAD] = [accepts("refuse"), SLOW_DOWN, answer(500, "Internal server error"), DROP, answer(400, "body: Unrecognized key(s) in object: 'x'")];
  await open();
  await choose(page, [["photo.jpg", 90_000]]);
  for (const reason of ["storage", "busy", "server", "network", "rejected"]) {
    await alerted(page, say(`notice.upload.${reason}`));
    await page.getByRole("heading", { level: 2, name: say("notice.upload.failed") }).waitFor();
    if (reason !== "rejected") await button(page, "notice.upload.again").click();
  }
  await button(page, "notice.upload.change").click();
  await page.getByText("photo.jpg", { exact: true }).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0, "The files are still there, the notice is not");
});

scenario("a file that can't be sent is named beside the file list", async ({ page, routes, open, count }) => {
  routes[REQUEST] = { body: request };
  routes[UPLOAD] = [
    answer(400, "File 'b.txt' exceeds maximum size of 1 KB"),
    answer(400, "files.0.size: Number must be greater than 0"),
  ];
  await open();
  await choose(page, [["empty.txt", 0], ["b.txt", 9]]);
  await alerted(page, say("notice.files.empty", { name: "empty.txt" }));
  assert.equal(count(UPLOAD), 0, "An empty file never leaves the browser");
  assert.equal(await page.locator(".notice--card").count(), 0, "No big drawing for a file to fix");
  await page.getByRole("button", { name: "Remove file", exact: true }).first().click();
  assert.equal(await page.getByRole("alert").count(), 0);
  const send = page.getByRole("button", { name: upload(1), exact: true });
  await send.click();
  await alerted(page, say("notice.files.tooLarge", { name: "b.txt" }));
  await send.click();
  await alerted(page, say("notice.files.empty", { name: "b.txt" }));
});

scenario("a wrong upload password points at its field, and a request that ended gets its page", async ({ page, routes, open }) => {
  routes[REQUEST] = { body: { ...request, password_required: true } };
  routes[UPLOAD] = [answer(401, "Invalid password"), LOCKED, answer(410, "Upload limit reached")];
  await open();
  const field = page.locator("#public-request-password");
  await field.fill("march");
  await choose(page, [["photo.jpg", 90_000]]);
  await alerted(page, say("notice.password.body"));
  await until(() => focused(field), "The password field has focus");
  const send = page.getByRole("button", { name: upload(1), exact: true });
  await send.click();
  await alerted(page, say("notice.locked.body"));
  await send.click();
  await deadEnd(page, "full");
});

scenario("when only the receipt is missing, sending again does not upload twice", async ({ page, routes, open, count }) => {
  routes[REQUEST] = { body: request };
  routes[UPLOAD] = accepts("store");
  routes[CONFIRM] = [DROP, { body: { detail: "OK" } }];
  await open();
  await choose(page, [["photo.jpg", 90_000]]);
  await alerted(page, say("notice.upload.unsure"));
  await button(page, "notice.upload.again").click();
  await page.getByRole("heading", { name: say("request.filesUploaded") }).waitFor();
  assert.deepEqual([count(UPLOAD), count(CONFIRM)], [1, 2]);
});

/* ---------- Setup links and sign-in ---------- */

scenario("incomplete and used setup links get their own pages", async ({ page, routes, open, calls }) => {
  const setupNotice = async (title) => {
    await heading(page, title).waitFor();
    await until(() => focused(heading(page, title)), "Focus moves to the notice");
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(new URL(await page.getByRole("link", { name: "Back to sign in" }).evaluate((a) => a.href)).pathname, "/login");
  };
  await open("/set-password");
  await setupNotice("Half of this link is missing.");
  routes["POST /auth/password-challenge"] = [SLOW_DOWN, answer(400, "Invalid or expired setup link")];
  await open("/login");
  await open(`/set-password#token=${"a".repeat(64)}`);
  await page.getByLabel("New password", { exact: true }).fill("a long passphrase");
  await page.getByLabel("Confirm new password", { exact: true }).fill("a long passphrase");
  const save = page.getByRole("button", { name: "Save password", exact: true });
  await save.click();
  await alerted(page, "Too many attempts. Wait a few minutes and try again.");
  await save.click();
  await setupNotice("This link has had its turn.");
  assert(!calls.some(({ key }) => key === "POST /auth/setup-password"));
});

scenario("a wrong sign-in code shows the smaller drawing and clears the field", async ({ page, routes, open }) => {
  routes["POST /auth/email-code"] = { status: 202, body: { detail: "OK" } };
  routes["POST /auth/email-code/verify"] = answer(400, "Invalid or expired sign-in code");
  await open("/login");
  await page.getByLabel("Email", { exact: true }).fill("you@example.com");
  await page.getByRole("button", { name: "Email me a sign-in code", exact: true }).click();
  await page.getByRole("button", { name: "Send sign-in code", exact: true }).click();
  await page.locator("#login-code").fill("123456");
  await page.getByRole("button", { name: "Sign in with code", exact: true }).click();
  await alerted(page, "That code is invalid or expired. Try again or request a new code.");
  assert.equal(await page.locator('.notice--card[data-scene="seal"]').count(), 1);
  await until(() => focused(page.locator("#login-code")), "The code field has focus");
});

/* ---------- Motion, layout and languages ---------- */

scenario("the drawing plays once, within a second and a half, and moves nothing else", async ({ page, open }) => {
  await page.addInitScript(() => {
    window.moved = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (document.querySelector(".notice--page")) window.moved += entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.clock.install();
  await open();
  const art = page.locator(".notice__art");
  await until(async () => {
    await page.clock.runFor(20);
    return art.count();
  }, "The notice appears");
  assert.equal(await art.getAttribute("data-motion"), "playing");
  const early = await art.innerHTML();
  await page.clock.runFor(1500);
  assert.equal(await art.getAttribute("data-motion"), "done");
  const rest = await art.innerHTML();
  assert.notEqual(rest, early);
  await page.clock.runFor(5000);
  assert.equal(await art.innerHTML(), rest, "It stays at rest");
  assert.equal(await page.evaluate(() => window.moved), 0, "Nothing shifts");
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
});

scenario("reduced motion shows the finished drawing at once", async ({ page, routes, open }) => {
  await page.addInitScript(() => {
    window.states = [];
    new MutationObserver((records) => {
      for (const { target } of records) window.states.push(target.dataset.motion);
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-motion"] });
  });
  await open();
  await deadEnd(page, "blank");
  await until(() => page.evaluate(() => window.states.length || document.querySelector(".notice__art").dataset.motion === "done"), "Drawn");
  assert(!(await page.evaluate(() => window.states.includes("playing"))), "It never plays");
  assert.equal(await page.locator(".notice__art").getAttribute("data-motion"), "done");
  routes[SHARE] = { body: share };
  routes[DOWNLOAD] = DROP;
  await open();
  await button(page, "share.downloadAll").click();
  await alerted(page, say("notice.download.network"));
  assert.equal(await page.locator(".notice__chip svg").evaluate((svg) => getComputedStyle(svg).animationName), "none");
}, { reducedMotion: "reduce" });

for (const lang of ["nl", "fr", "pl"]) {
  scenario(`the notice speaks the visitor's language and fits a small phone (${lang})`, async ({ page, open }) => {
    const words = await locale(lang);
    await open();
    await heading(page, words["notice.blank.title"]).waitFor();
    assert.equal(await page.locator("main").getAttribute("lang"), lang);
    for (const key of ["notice.blank.body", "notice.note.copy", "notice.address.label", "notice.address.edit"])
      await page.getByText(words[key], { exact: true }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Nothing sticks out");
  }, { lang, viewport: { width: 320, height: 640 } });
}

scenario("every language has every notice text with the same placeholders", async () => {
  const keys = Object.keys(en).filter((key) => key.startsWith("notice."));
  assert(keys.length > 40);
  const holes = (text) => (text.match(/\{\{\w+\}\}/g) ?? []).sort().join();
  for (const lang of ["ca", "da", "es", "fr", "it", "nl", "pl", "pt", "sv"]) {
    const words = await locale(lang);
    for (const key of keys) {
      assert(words[key]?.trim(), `${lang} misses ${key}`);
      assert.equal(holes(words[key]), holes(en[key]), `${lang} ${key}`);
      if (en[key].length > 20) assert.notEqual(words[key], en[key], `${lang} ${key} is not translated`);
    }
  }
});

/* ---------- Service worker ---------- */

scenario("without a connection a returning visitor gets the saved app or a complete offline page, then the new version", async ({ page }) => {
  const own = await serveApp();
  const settled = () => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return registration.active.state === "activated" && !!navigator.serviceWorker.controller;
  });
  const stores = () => page.evaluate(() => caches.keys());
  try {
    await page.goto(`${own.base}/login`);
    await until(settled, "The service worker takes over");
    await page.reload(); // now through the service worker, which saves the scripts and styles
    await page.getByRole("heading", { name: "Welcome back" }).waitFor();
    await until(() => page.evaluate(async () => {
      const saved = (await (await caches.open((await caches.keys())[0])).keys()).map(({ url }) => url);
      return [/\.js$/, /\.css$/].every((type) => saved.some((url) => type.test(url)));
    }), "The app is saved");
    const [firstStore] = await stores();

    await own.stop();
    await page.goto(`${own.base}/login`);
    await page.getByRole("heading", { name: "Welcome back" }).waitFor();

    // A browser may drop saved files. The shell alone would be an empty page.
    await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const { url } of await cache.keys()) if (url.includes("/assets/")) await cache.delete(url);
      }
    });
    const response = await page.goto(`${own.base}/${ID}`);
    assert.equal(response.status(), 503);
    await heading(page, en["notice.network.title"]).waitFor(); // this machine itself is online
    await until(() => focused(page.locator("h1")), "Focus is on the notice");
    await page.locator('.notice__art[data-motion="done"]').waitFor();
    assert.equal(await page.locator("body").innerText().then((text) => /^offline$/i.test(text.trim())), false, "Not the bare word");

    // A deployment changes sw.js. The next visit installs it and drops the old store.
    own.state.transform = (file, body) =>
      file === "/sw.js" ? String(body).replace(/(const CACHE_VERSION = ")[^"]+/, "$1next-build") : undefined;
    await own.start();
    await page.getByRole("button").click();
    await page.locator(".transfer-page-panel, .notice--page").first().waitFor();
    await until(async () => {
      const names = await stores();
      return names.length === 1 && names[0] === "itransfer-next-build" && names[0] !== firstStore;
    }, "The new version replaces the old one");
    await until(settled, "The new service worker is in charge");
  } finally {
    await own.stop().catch(() => {});
  }
}, { serviceWorkers: "allow" });

scenario("the offline page speaks the saved language and says when the device itself is offline", async ({ page, context }) => {
  const source = await readFile(`${dist}/sw.js`, "utf8");
  const html = JSON.parse(/const OFFLINE_PAGE = (".*");\n/.exec(source)[1]);
  const nl = await locale("nl");
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }));
  await page.route("**/offline-page", (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(`${app.base}/offline-page`);
  await heading(page, nl["notice.offline.title"]).waitFor();
  assert.equal(await page.locator("html").getAttribute("lang"), "nl");
  await page.getByText(nl["notice.offline.body"], { exact: true }).waitFor();
  assert.deepEqual([...html.matchAll(/(?:src|href)="(?!data:|#)([^"]+)"/g)].map((match) => match[1]), [], "It needs no other files");
}, { lang: "nl" });

if (!existsSync(`${dist}/index.html`)) {
  console.error("Build the frontend first: npm run build:frontend");
  process.exit(1);
}
const only = process.env.UI_ONLY && new RegExp(process.env.UI_ONLY, "i");
const queue = scenarios.filter(({ name }) => !only || only.test(name));
const failures = [];
try {
  app = await serveApp();
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined });
  await Promise.all(Array.from({ length: Number(process.env.UI_WORKERS || 3) }, async () => {
    for (let next; (next = queue.shift()); )
      await play(next).catch((error) => {
        failures.push(error);
        console.error(`FAIL ${error.message}`);
      });
  }));
} finally {
  await browser?.close();
  await app?.stop();
}
if (failures.length) {
  console.error(failures[0].stack);
  process.exit(1);
}
