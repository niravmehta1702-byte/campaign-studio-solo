// generate-calendar: the "back office" for Campaign Studio Solo.
// 1. Checks who is calling (their login token).
// 2. Reads the campaign and its APPROVED brief (no approved brief = no calendar).
// 3. Asks Claude for a month of posts as strict JSON.
// 4. Saves it as a new calendar version, status "in_review", created_by "ai".
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const calendarSchema = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "posts"],
  properties: {
    summary: { type: "string" },
    posts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["date", "platform", "pillar", "format", "title", "caption_idea"],
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          platform: { type: "string" },
          pillar: { type: "string" },
          format: { type: "string", description: "reel, carousel, static, story, etc." },
          title: { type: "string" },
          caption_idea: { type: "string" },
        },
      },
    },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  // Supabase client that acts AS the logged-in user, so the database security rules apply.
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "Please log in again." }, 401);

  let campaign_id: string | undefined, feedback: string | undefined;
  try { ({ campaign_id, feedback } = await req.json()); } catch { /* handled below */ }
  if (!campaign_id) return json({ error: "campaign_id is required" }, 400);

  const { data: campaign } = await supabase.from("campaigns").select("*").eq("id", campaign_id).maybeSingle();
  if (!campaign) return json({ error: "Campaign not found" }, 404);

  // The gate: only an approved brief can feed the calendar.
  const { data: brief } = await supabase.from("campaign_versions")
    .select("content, version_no").eq("campaign_id", campaign_id).eq("stage", "brief").eq("status", "approved")
    .order("version_no", { ascending: false }).limit(1).maybeSingle();
  if (!brief) return json({ error: "Approve the brief first. The calendar is built only from an approved brief." }, 409);

  // When the reviewer asks for changes, revise the latest calendar (including any human edits) instead of starting over.
  const { data: current } = feedback ? await supabase.from("campaign_versions").select("content, version_no")
    .eq("campaign_id", campaign_id).eq("stage", "calendar").order("version_no", { ascending: false }).limit(1).maybeSingle()
    : { data: null };

  const prompt = `You are a senior social media strategist at an Indian marketing agency.
Plan one month of social media posts for this client.

Client: ${campaign.client_name}
Brand: ${campaign.brand_name}
Month starts: ${campaign.month_start}
Approved brief (v${brief.version_no}):
${JSON.stringify(brief.content, null, 2)}
${current ? `\nCurrent calendar (v${current.version_no}, may include the reviewer's own edits; keep what the feedback does not ask to change):\n${JSON.stringify(current.content.posts)}\n` : ""}${feedback ? `\nReviewer feedback, apply it:\n${feedback}\n` : ""}
Rules:
- Every date must fall inside that calendar month.
- Follow the posting frequency and platforms in the brief; if missing, use 3 posts a week on Instagram.
- Spread content pillars evenly; tie posts to Indian festivals or moments in that month where they fit the brand.
- Make no claims (prices, offers, results) that are not in the brief.
- summary: 2 sentences on the month's content strategy.`;

  const anthropic = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY")! });
  let msg;
  try {
    msg = await anthropic.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: calendarSchema } },
      messages: [{ role: "user", content: prompt }],
    } as any);
  } catch (e) {
    console.error("Claude call failed", e);
    return json({ error: "The AI call failed. Check the ANTHROPIC_API_KEY secret and try again." }, 502);
  }
  if (msg.stop_reason === "refusal") return json({ error: "Claude declined this request." }, 422);
  if (msg.stop_reason === "max_tokens") return json({ error: "The answer was cut off. Try again." }, 502);

  const text = msg.content.find((b: any) => b.type === "text")?.text ?? "";
  let calendar;
  try { calendar = JSON.parse(text); } catch { return json({ error: "Claude returned something unreadable." }, 502); }

  // Next version number for the calendar stage; older in-review drafts become "superseded".
  const { data: last } = await supabase.from("campaign_versions").select("version_no")
    .eq("campaign_id", campaign_id).eq("stage", "calendar").order("version_no", { ascending: false }).limit(1).maybeSingle();
  await supabase.from("campaign_versions").update({ status: "superseded" })
    .eq("campaign_id", campaign_id).eq("stage", "calendar").eq("status", "in_review");

  const { data: saved, error } = await supabase.from("campaign_versions").insert({
    campaign_id, stage: "calendar", version_no: (last?.version_no ?? 0) + 1,
    content: { ...calendar, based_on_brief_version: brief.version_no, model: msg.model },
    status: "in_review", created_by: "ai",
  }).select().single();
  if (error) return json({ error: error.message }, 500);

  await supabase.from("campaigns").update({ current_stage: "calendar" }).eq("id", campaign_id);
  return json({ version: saved });
});
