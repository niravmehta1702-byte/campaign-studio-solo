// End-to-end test of Campaign Studio Solo: the full 9-step flow + image draft.
// Run:  node tests/e2e-flow.mjs [site-url]
// Needs: `npm i playwright` (or a machine where require('playwright') works), and
//        Supabase → Authentication → "Allow anonymous sign-ins" ON while it runs (turn OFF after).
// Spend guard: at most 3 paid AI calls per run (1 calendar, 1 revision, 1 image) ≈ US$0.25.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");

const SITE = process.argv[2] || "https://melodious-malabi-0f92b8.netlify.app/";
const SUPABASE_URL = "https://xqherglphbthpkrgifso.supabase.co";
const SUPABASE_KEY = "sb_publishable_k4IinDob_1q-qxxsRzQR7A_qgwC39SA"; // publishable, safe to share
const IMAGE_ONLY = process.env.IMAGE_ONLY === "1"; // cheap re-check of the image step only (1 paid call)
const MAX_AI_CALLS = IMAGE_ONLY ? 1 : 3;
const SHOTS = process.env.SHOTS || "test-shots";

const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(`${ok ? "✅" : "❌"} ${name}${extra ? " — " + extra : ""}`); };

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
let aiCalls = 0;
await page.route("**/functions/v1/**", (route) => {
  if (route.request().method() === "OPTIONS") return route.continue();
  if (++aiCalls > MAX_AI_CALLS) { console.log("⛔ Spend guard: blocked an extra AI call"); return route.abort(); }
  return route.continue();
});
const dialogAnswers = [];
page.on("dialog", (d) => d.accept(dialogAnswers.shift() ?? ""));
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });

try {
  // 1. Log in (anonymous guest session: no email, no password)
  await page.goto(SITE);
  await page.getByRole("heading", { name: "Log in" }).waitFor();
  check("1. Login page shows", true);
  const err = await page.evaluate(async ([url, key]) => {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    const { error } = await createClient(url, key).auth.signInAnonymously();
    return error?.message ?? null;
  }, [SUPABASE_URL, SUPABASE_KEY]);
  if (err) throw new Error("Anonymous sign-in failed: " + err + " (is 'Allow anonymous sign-ins' ON?)");
  await page.reload();
  await page.getByRole("heading", { name: "New campaign" }).waitFor();
  check("1b. Logged in, campaign list shows", true);

  if (IMAGE_ONLY) {
    // Seed an approved brief + 1-post approved calendar as this guest user (no Claude call), then test the image step.
    const cid = await page.evaluate(async ([url, key]) => {
      const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
      const sb = createClient(url, key);
      const { data: c } = await sb.from("campaigns").insert({ client_name: "PW image check", brand_name: "PW Cold Brew", month_start: "2027-01-01" }).select().single();
      await sb.from("campaign_versions").insert({ campaign_id: c.id, stage: "brief", version_no: 1, status: "approved", content: { goal: "test", audience: "test" } });
      await sb.from("campaign_versions").insert({ campaign_id: c.id, stage: "calendar", version_no: 1, status: "approved", created_by: "ai",
        content: { summary: "seeded", posts: [{ date: "2027-01-05", platform: "Instagram", pillar: "Product", format: "static", title: "Slow mornings", caption_idea: "A glass of cold brew on a sunlit Mumbai balcony" }] } });
      return c.id;
    }, [SUPABASE_URL, SUPABASE_KEY]);
    await page.goto(SITE + "#c/" + cid);
    await page.locator('#cal button[data-img="0"]').click();
    await page.locator("#img-0 img").waitFor({ timeout: 120000 });
    check("Bonus: image draft appears for post 1", true);
    await shot("4-image-only");
    throw Object.assign(new Error("done"), { done: true });
  }

  // 2. New campaign
  await page.fill("#cl", "Playwright Test Client");
  await page.fill("#br", "PW Test Brand " + new Date().toISOString().slice(11, 16));
  await page.click("#create");
  await page.locator("#brief h3").waitFor();
  check("2. Campaign created", true);
  check("Gate: calendar locked before brief approval", await page.locator("#cal").innerText().then((t) => t.includes("Approve the brief first")));

  // 3. Brief v1 → save → approve
  const brief = { goal: "15 trial orders for a new cold-brew coffee", audience: "Young professionals in Mumbai", platforms: "Instagram", posts_per_week: "2", tone: "Calm, warm", key_messages: "Slow-steeped 18 hours; no added sugar", avoid: "No prices, no discounts" };
  for (const [k, v] of Object.entries(brief)) await page.fill(`#brief textarea[data-k="${k}"]`, v);
  await page.click("#saveb");
  await page.locator("#brief .pill.in_review").first().waitFor();
  check("3. Brief v1 saved for review", true);
  await page.locator("#brief button.ok").click();
  await page.locator("#brief .pill.approved").first().waitFor();
  check("4. Brief approved", true);
  check("Lock: approved brief fields are read-only", await page.locator('#brief textarea[data-k="goal"]').isDisabled());

  // Edit approved brief → must create v2, v1 untouched
  await page.click("#newb");
  await page.fill('#brief textarea[data-k="posts_per_week"]', "1");
  await page.click("#saveb");
  await page.locator("#brief .pill.in_review", { hasText: "v2" }).first().waitFor();
  check("Edit after approval made v2 (not overwrite v1)", (await page.locator("#brief .pill.in_review").first().innerText()).includes("v2"));
  await page.locator("#brief button.ok").click();
  await page.locator("#brief .pill.approved").first().waitFor();
  await shot("1-brief-approved");

  // 5. Generate calendar (AI call 1)
  await page.click("#gen");
  await page.locator("#cal table").waitFor({ timeout: 180000 });
  const n1 = await page.locator("#cal tbody tr").count();
  check("5. AI calendar v1 generated", n1 > 0, `${n1} posts`);
  await shot("2-calendar-v1");

  // 6. Request changes (AI call 2) → overlay must block clicks while AI works
  dialogAnswers.push("Change the first post's format to reel");
  await page.locator("#cal button.warn").click();
  await page.locator("#busy").waitFor({ state: "visible", timeout: 10000 });
  check("6. 'Claude is rewriting' overlay shown", true);
  await page.locator("#busy").waitFor({ state: "hidden", timeout: 180000 });
  await page.locator("#cal .pill.in_review", { hasText: "v2" }).first().waitFor();
  check("7. AI made calendar v2", (await page.locator("#cal .pill.in_review").first().innerText()).includes("v2"));
  const fmt = await page.locator('#cal tbody tr:first-child td[data-k="format"]').innerText();
  check("AI applied the change (post 1 is a reel)", /reel/i.test(fmt), fmt);

  // 8. Human edit → v3
  const cell = page.locator('#cal tbody tr:first-child td[data-k="title"]');
  await cell.click(); await cell.fill("Edited by Playwright");
  await page.click("#savec");
  await page.locator("#cal .pill.in_review", { hasText: "v3" }).first().waitFor();
  check("8. Human edit saved as v3", (await page.locator("#cal .pill.in_review").first().innerText()).includes("v3"));

  // 9. Approve calendar → locked
  await page.locator("#cal button.ok").click();
  await page.locator("#cal .pill.approved", { hasText: "v3" }).first().waitFor();
  check("9. Calendar approved and locked", (await page.locator('#cal td[contenteditable="true"]').count()) === 0);
  check("Kept the human edit in the approved version", (await page.locator('#cal tbody tr:first-child td[data-k="title"]').innerText()) === "Edited by Playwright");

  // Bonus: one image draft (AI call 3)
  await page.locator('#cal button[data-img="0"]').click();
  await page.locator("#img-0 img").waitFor({ timeout: 120000 });
  check("Bonus: image draft appears for post 1", true);

  check("Only one approved brief (v1 retired when v2 approved)", (await page.locator("#brief .hist").textContent()).match(/approved/g)?.length === 1);
  const trail = await page.locator(".hist").last().innerText();
  check("Approval trail lists decisions", (trail.match(/Approved|Changes requested/g) || []).length >= 4);
  await shot("3-approved-with-image");
} catch (e) {
  if (e.done) { /* image-only mode finished */ } else {
  check("Run finished without errors", false, e.message.split("\n")[0]);
  await shot("error").catch(() => {});
  }
} finally {
  await browser.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed · paid AI calls used: ${Math.min(aiCalls, MAX_AI_CALLS)}`);
  process.exit(failed ? 1 : 0);
}
