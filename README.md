# BhukkadCafe

[![Open in Bolt](https://bolt.new/static/open-in-bolt.svg)](https://bolt.new/~/sb1-xg9hdhzx)

## Bhukkad AI setup

Bhukkad AI loads categories and every menu item from the public `categories` and
`menu_items` tables. Menu reads are paginated, so items beyond the first database
page are included. Complete-menu, category/item lookup, and budget responses use
the database results directly; recommendations and cafe-related conversation use
OpenAI with the complete menu as context.

Deploy the Supabase Edge Function and configure the Groq API key as a server-side
secret (never add it to a `VITE_` variable or frontend code):

```sh
supabase functions deploy bhukkad-ai
supabase secrets set GROQ_API_KEY=your_groq_api_key
```

The function uses Groq's `openai/gpt-oss-20b` model. The deployed function also
needs the standard `SUPABASE_URL` and `SUPABASE_ANON_KEY` environment values
provided by Supabase. The menu tables must allow public `SELECT` access, as they
do for the customer-facing menu.

Groq API usage requires an active Groq API key with available rate limits and
account capacity.
