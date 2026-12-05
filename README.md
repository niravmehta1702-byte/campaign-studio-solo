# Campaign Studio Solo

Nirav's solo learning build: a marketing agency's monthly campaign flow with human approval at every step.

```
Log in → Campaign → 1. Brief ─(approve)→ 2. AI calendar ─(approve)→ Done
                     edits make new versions; approved versions are locked; every decision is logged
```

| Part | Where | What it does |
|---|---|---|
| `site/index.html` | Netlify | The web page: login, brief, calendar, review, approve, version history |
| `supabase/functions/generate-calendar` | Supabase Edge Function | Checks login + approved brief, asks Claude for a month of posts (JSON schema), saves it as a new version |
| `supabase/migrations/` | Supabase Postgres | 3 tables, row-level security, trigger that freezes approved versions |

Secrets (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) live only in Supabase → Edge Functions → Secrets. The key in `site/index.html` is the publishable key, which is meant to be public; the database rules protect the data.

Built 5 Dec 2026 with Claude Code. Layer 2 ideas: 2 creative ideas per post, brand guard (check captions against approved claims), images.
