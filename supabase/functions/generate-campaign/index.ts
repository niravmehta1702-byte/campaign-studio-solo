// generate-campaign: one AI back office for all of Campaign Studio's stages.
// action = research | calendar | ideas | creative | image
// Each stage runs only when the stage before it is APPROVED in the database (the gate lives here, not in the browser).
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

const str = { type: "string" };
const obj = (props: Record<string, unknown>) => ({
  type: "object", additionalProperties: false, required: Object.keys(props), properties: props,
});
const schemas: Record<string, unknown> = {
  calendar: obj({ summary: str, items: { type: "array", items: obj({
    date: { type: "string", description: "YYYY-MM-DD" }, format: { type: "string", description: "Feed, Story or Reel" },
    title: str, caption: str, objective: str, hook: str, call_to_action: str, creative_direction: str }) } }),
  ideas: obj({ items: { type: "array", items: obj({ item_id: str, ideas: { type: "array",
    items: obj({ title: str, concept: str, hook: str, visual_direction: str }) } }) } }),
  creative: obj({ items: { type: "array", items: obj({ item_id: str, image_prompt: str, reel_script: str,
    shot_list: { type: "array", items: str }, flow_prompt: str }) } }),
  research: obj({ summary: str, facts: { type: "array", items: obj({ claim: str, source_title: str, source_url: str,
    confidence: { type: "string", enum: ["high", "medium", "low"] } }) },
    assumptions: { type: "array", items: str }, questions: { type: "array", items: str } }),
};

const RULES = `House rules: write for an Indian agency's client unless the brief says otherwise. Make no claims (prices, offers, results, ingredients, health benefits) that are not in the brief. Match the brief's voice. Keep captions short and natural.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "Please sign in again (AI & storage page)." }, 401);

  let body: any = {};
  try { body = await req.json(); } catch { /* handled below */ }
  const { action, campaignId, request = "", selectedIdeas = [], prompt = "" } = body;
  if (!action || !campaignId) return json({ error: "action and campaignId are required" }, 400);

  const { data: campaign } = await supabase.from("campaigns").select("id").eq("id", campaignId).maybeSingle();
  if (!campaign) return json({ error: "Campaign not found. Save the brief first." }, 404);

  // Latest APPROVED version of a stage, read as the signed-in user (row-level security applies).
  const approved = async (stage: string) => (await supabase.from("campaign_versions").select("content, version_no")
    .eq("campaign_id", campaignId).eq("stage", stage).eq("status", "approved")
    .order("version_no", { ascending: false }).limit(1).maybeSingle()).data;

  const gate: Record<string, string> = { calendar: "brief", ideas: "calendar", creative: "ideas", image: "ideas" };
  let prior: any = null;
  if (gate[action]) {
    prior = await approved(gate[action]);
    if (!prior) return json({ error: `Approve the ${gate[action]} first. This step only runs on approved work.` }, 409);
  }

  if (action === "image") return makeImage(supabase, user.id, campaignId, prompt);

  const brief = action === "research" ? body.brief : (await approved("brief"))?.content;
  if (!brief) return json({ error: "No brief found." }, 409);
  const feedback = request ? `\nReviewer feedback to apply:\n${request}\n` : "";
  let task = "";
  if (action === "research") {
    task = `Research this client before we plan their campaign. Use web search (at most 3 searches) on the official website and reliable sources.
Brief:\n${JSON.stringify(brief, null, 2)}
Return: a 2-3 sentence summary; up to 6 facts useful for content, each with the exact source title and URL you found it on and your confidence; assumptions you had to make; questions to ask the client.`;
  } else if (action === "calendar") {
    task = `Plan one month of Instagram posts from this APPROVED brief.\n${JSON.stringify(brief, null, 2)}${feedback}
Every date must fall between the brief's start and end dates. Follow its formats and posting frequency (default: 3 posts a week). Spread themes evenly. summary: 2 sentences on the month's strategy.`;
  } else if (action === "ideas") {
    const calendar = prior.content;
    task = `For EACH calendar item below, give exactly TWO distinct creative ideas. Use the item's id as item_id.
Approved brief:\n${JSON.stringify(brief, null, 2)}
Approved calendar:\n${JSON.stringify((calendar || []).map((e: any) => ({ item_id: e.id, date: e.date, type: e.type, title: e.title, caption: e.caption })), null, 2)}${feedback}`;
  } else if (action === "creative") {
    task = `Write a production brief for EACH selected idea below (use its item_id).
image_prompt: one detailed prompt for an AI image (no text, logos or prices in the image).
For Reels also write reel_script (15-30 seconds), shot_list (4-6 shots) and flow_prompt (a video-generation prompt). For non-Reels use empty strings and an empty shot_list.
Approved brief:\n${JSON.stringify(brief, null, 2)}
Selected ideas:\n${JSON.stringify(selectedIdeas, null, 2)}${feedback}`;
  } else {
    return json({ error: `Unknown action: ${action}` }, 400);
  }

  const anthropic = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY")! });
  const params: any = {
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: action === "research" ? "low" : "medium", format: { type: "json_schema", schema: schemas[action] } },
    messages: [{ role: "user", content: `${RULES}\n\n${task}` }],
  };
  if (action === "research") params.tools = [{ type: "web_search_20260318", name: "web_search", max_uses: 3 }];

  let msg: any;
  try {
    msg = await anthropic.beta.messages.create(params);
    // Server tools can pause a long turn; continue it (at most twice).
    for (let i = 0; i < 2 && msg.stop_reason === "pause_turn"; i++) {
      params.messages = [...params.messages, { role: "assistant", content: msg.content }];
      msg = await anthropic.beta.messages.create(params);
    }
  } catch (e) {
    console.error("Claude call failed", e);
    return json({ error: "The AI call failed. Check the ANTHROPIC_API_KEY secret and try again." }, 502);
  }
  if (msg.stop_reason === "refusal") return json({ error: "Claude declined this request." }, 422);
  if (msg.stop_reason === "max_tokens") return json({ error: "The answer was cut off. Try again." }, 502);

  const text = [...msg.content].reverse().find((b: any) => b.type === "text")?.text ?? "";
  let output: any;
  try { output = JSON.parse(text); } catch { return json({ error: "Claude returned something unreadable. Try again." }, 502); }

  const sources: { title: string; url: string }[] = [];
  for (const b of msg.content) if (b.type === "web_search_tool_result" && Array.isArray(b.content))
    for (const r of b.content) if (r.url) sources.push({ title: r.title, url: r.url });

  await supabase.from("campaigns").update({ current_stage: action === "creative" ? "creative" : action, updated_at: new Date().toISOString() }).eq("id", campaignId);
  return json({ output, sources, model: msg.model, usage: msg.usage });
});

async function makeImage(supabase: any, uid: string, campaignId: string, prompt: string) {
  if (!prompt) return json({ error: "No image prompt." }, 400);
  const r = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("OPENAI_API_KEY") ?? ""}` },
    body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt: `${prompt}\nNo text, no logos, no prices.`,
      size: "1024x1024", quality: "medium", output_format: "jpeg", output_compression: 85 }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error("OpenAI error", r.status, data?.error?.message);
    return json({ error: `Image service error: ${data?.error?.message ?? r.status}` }, 502);
  }
  const b64 = data?.data?.[0]?.b64_json;
  if (!b64) return json({ error: "No image came back." }, 502);
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const path = `${uid}/${campaignId}/${Date.now()}.jpg`;
  const { error } = await supabase.storage.from("campaign-assets").upload(path, bytes, { contentType: "image/jpeg" });
  if (error) return json({ error: error.message }, 500);
  const { data: signed } = await supabase.storage.from("campaign-assets").createSignedUrl(path, 3600);
  return json({ signed_url: signed?.signedUrl, object_path: path });
}
