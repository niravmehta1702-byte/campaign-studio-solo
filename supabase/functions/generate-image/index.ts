// generate-image: one draft image for one post of an APPROVED calendar.
// 1. Checks login. 2. Checks the calendar version is approved. 3. Asks OpenAI for an image.
// 4. Saves it in the private "campaign-images" bucket under <user>/<campaign>/v<version>-post<index>.jpg
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return json({ error: "Please log in again." }, 401);

  let version_id: string | undefined, index: number | undefined;
  try { ({ version_id, index } = await req.json()); } catch { /* handled below */ }
  if (!version_id || typeof index !== "number") return json({ error: "version_id and index are required" }, 400);

  const { data: v } = await supabase.from("campaign_versions").select("*, campaigns(brand_name, client_name)")
    .eq("id", version_id).maybeSingle();
  if (!v || v.stage !== "calendar") return json({ error: "Calendar not found" }, 404);
  if (v.status !== "approved") return json({ error: "Approve the calendar first. Images are drafted only for an approved calendar." }, 409);
  const post = v.content?.posts?.[index];
  if (!post) return json({ error: "Post not found" }, 404);

  const prompt = `Social media ${post.format} visual for the brand "${v.campaigns.brand_name}" on ${post.platform}.
Post: ${post.title}. Idea: ${post.caption_idea}. Content pillar: ${post.pillar}.
Style: clean, premium, on-brand photography or illustration suited to an Indian audience. No text, no logos, no prices.`;

  const r = await fetch("https://api.openai.com/v1/images/generations", {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("OPENAI_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt, n: 1, size: "1024x1024", quality: "medium", output_format: "jpeg", output_compression: 85 }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out?.data?.[0]?.b64_json) {
    console.error("OpenAI image failed", r.status, JSON.stringify(out).slice(0, 500));
    return json({ error: out?.error?.message ?? "The image call failed. Check the OPENAI_API_KEY secret." }, 502);
  }

  const bytes = Uint8Array.from(atob(out.data[0].b64_json), (c) => c.charCodeAt(0));
  const path = `${user.id}/${v.campaign_id}/v${v.version_no}-post${index}.jpg`;
  const { error } = await supabase.storage.from("campaign-images").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
  if (error) return json({ error: error.message }, 500);

  const { data: signed } = await supabase.storage.from("campaign-images").createSignedUrl(path, 3600);
  return json({ path, url: signed?.signedUrl });
});
