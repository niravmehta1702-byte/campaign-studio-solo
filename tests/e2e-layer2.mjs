// Layer 2 end-to-end test: brief -> research -> calendar -> ideas -> creative -> 1 image, on the live site.
// Uses Supabase anonymous sign-in (Nirav switches it ON only for the test, OFF after).
// Spend guard: at most 6 calls to the AI function; a 1-week campaign keeps outputs small.
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const URL = process.argv[2] || "https://melodious-malabi-0f92b8.netlify.app";
const SB = "https://xqherglphbthpkrgifso.supabase.co", KEY = "sb_publishable_k4IinDob_1q-qxxsRzQR7A_qgwC39SA";
const SHOTS = process.env.SHOTS || "test-shots";
const MAX_AI_CALLS = 6;
let aiCalls = 0; const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name} ${extra}`); };

const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1400, height: 900 } });
const errs = []; p.on("pageerror", (e) => errs.push(e.message));
await p.route("**/functions/v1/**", (route) => {
  if (route.request().method() === "POST" && ++aiCalls > MAX_AI_CALLS) return route.abort();
  return route.continue();
});
const toast = async () => (await p.textContent("#toast")) || "";
const waitToast = async (re, ms = 240000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = await toast(); if (re.test(t)) return t; await p.waitForTimeout(1000); } return await toast(); };
const go = async (v) => { await p.click(`.nav[data-view=${v}]`); await p.waitForTimeout(400); };
const shot = (n) => p.screenshot({ path: `${SHOTS}/${n}.png` });

await p.goto(URL + "/?t=" + Date.now()); await p.waitForTimeout(2500);
// Anonymous sign-in inside the page (same storage the app uses)
const signed = await p.evaluate(async ([u, k]) => { localStorage.removeItem("campaignStudioState"); const c = window.supabase.createClient(u, k); const { data, error } = await c.auth.signInAnonymously(); return error ? error.message : data.user.id; }, [SB, KEY]);
check("anonymous sign-in", !/disabled|error/i.test(signed), signed);
await p.reload(); await p.waitForTimeout(2500);
check("badge shows signed in", /Signed in/.test(await p.textContent("#who")));

// 1. Brief: shorten to one week, save, approve
await go("brief");
await p.fill('[name=end]', "2026-12-07");
await p.fill('[name=frequency]', "3 posts in the week: 1 feed, 1 story, 1 reel");
await p.click('[data-action=save-brief]'); await p.waitForTimeout(4000);
await p.click('[data-action=approve-brief]'); check("brief approved", /Approved and locked: brief/.test(await waitToast(/Approved and locked|sync issue/, 20000)), await toast());

// 2. Research (web search)
await go("brief"); await p.click('[data-action=research-brief]');
const rt = await waitToast(/Research is ready|failed|error|unreadable|declined/i);
check("research with sources", /Research is ready/.test(rt), rt); await shot("l2-1-research");

// 3. Calendar
await go("calendar"); await p.click('[data-action=generate-calendar] >> nth=0');
const ct = await waitToast(/calendar is ready|failed|error|unreadable|Approve/i);
const nEvents = await p.locator(".event").count();
check("AI calendar", /calendar is ready/i.test(ct), `${ct} (${nEvents} posts)`); await shot("l2-2-calendar");
await p.click('[data-action=approve-calendar]'); check("calendar approved", /Approved and locked: calendar/.test(await waitToast(/Approved and locked|sync issue/, 20000)), await toast());

// 4. Ideas: generate, pick first idea per post, approve
await go("ideas"); await p.click('[data-action=generate-ideas] >> nth=0');
const it = await waitToast(/ideas per post are ready|failed|error|unreadable|Approve/i);
check("AI ideas (2 per post)", /ready/.test(it), it);
const picks = p.locator('[data-action=select-idea][data-choice="0"]'); const np = await picks.count();
for (let i = 0; i < np; i++) { await p.locator('[data-action=select-idea][data-choice="0"]').nth(i).click(); await p.waitForTimeout(150); }
await shot("l2-3-ideas");
await p.click('[data-action=approve-ideas] >> nth=0'); check("ideas approved", /Approved and locked: ideas/.test(await waitToast(/Approved and locked|sync issue|Choose/, 20000)), await toast());

// 5. Creative briefs + one image
await go("creatives"); await p.click('[data-action=generate-creatives] >> nth=0');
const crt = await waitToast(/briefs and Google Flow prompts are ready|failed|error|unreadable|Approve/i);
check("AI production briefs", /ready/.test(crt), crt);
await p.click('[data-action=asset-generate] >> nth=0');
const imt = await waitToast(/Image draft saved|failed|error/i);
check("AI image saved to private storage", /Image draft saved/.test(imt), imt);
await p.waitForTimeout(1500); await shot("l2-4-creatives");

// 6. Database rules: a direct 'approved' insert must be refused
const gap = await p.evaluate(async ([u, k]) => { const c = window.supabase.createClient(u, k); const { data: s } = await c.auth.getSession(); const st = JSON.parse(localStorage.getItem("campaignStudioState")); const r = await c.from("campaign_versions").insert({ campaign_id: st.campaignId, stage: "brief", version_no: 999, status: "approved", content: {} }); return r.error?.message || "inserted!"; }, [SB, KEY]);
check("DB refuses direct 'approved' insert", /start in review/.test(gap), gap);

console.log(`\nAI function calls: ${aiCalls}/${MAX_AI_CALLS}. Page errors: ${JSON.stringify(errs)}`);
console.log(`${results.filter((r) => r.ok).length}/${results.length} checks passed`);
await b.close();
