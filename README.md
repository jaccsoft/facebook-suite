# Messenger Reply Generator (Firefox extension)

Two AI helpers for Facebook, both **draft-only** — nothing is ever sent automatically:

- **✨ Generate reply** on `facebook.com/messages`: reads the recent conversation, asks an AI
  model for a reply in your voice, and drops it into the message box. Each popup chat window
  (the little conversation bubbles that open anywhere on Facebook) gets its **own** button
  that reads and replies to **that** conversation only.
- **✨ Reply to all comments** when a post's comments are open: drafts a short reply under
  **every visible comment**, leaving each one ready for you to review and send.
- **✨ AI reply** — an inline link next to each comment's native Reply button, to draft a
  reply for just that one comment.

In both cases **you review and hit send yourself**.

## Files

| File            | Purpose                                                          |
| --------------- | ---------------------------------------------------------------- |
| `manifest.json` | MV3 manifest (Firefox 115+)                                      |
| `content.js`    | Injects both buttons, scrapes the chat/comments, inserts text    |
| `content.css`   | Button + toast styles                                            |
| `background.js` | Calls the OpenAI API for chat + comment replies                  |
| `options.*`     | Settings page: API key, model, style prompt                      |
| `icons/`        | Toolbar icons                                                    |

## Install (temporary / development)

1. Open Firefox → `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…**
3. Select `manifest.json` in this folder.
4. Open the add-on's **Preferences** (or `about:addons` → this extension → Options) and
   paste your **OpenAI API key**. Optionally tweak the model and style prompt.
5. Go to `https://www.facebook.com/messages`, open a chat, and click **✨ Generate reply**.

> Temporary add-ons are removed when Firefox restarts. To keep it permanently you'd need to
> sign it via [addons.mozilla.org](https://addons.mozilla.org) (or use Developer Edition /
> Nightly with `xpinstall.signatures.required` disabled).

## How it works

- **Scraping** is geometry-based: it grabs text in the conversation pane (right of the
  sidebar, above the composer) and guesses sender by horizontal alignment — right-aligned =
  you, left-aligned = them. This avoids depending on Facebook's obfuscated CSS class names,
  but it's a heuristic and may misclassify occasionally.
- **Inserting** uses `execCommand("insertText")` with a `beforeinput`/`input` event fallback,
  which works with Facebook's Lexical-based editor.
- **Comments** are found by `aria-label="Comment by …"` on each `div[role="article"]` inside
  the open post dialog. For each one the extension clicks its **Reply** link, waits for the
  inline composer to appear, asks the API for a short reply, and types it in — then moves to
  the next comment. Nested replies and UI noise (Like/Reply/timestamps) are filtered out, and
  it processes up to `MAX_COMMENTS` (30) comments. Drafts are left unsent for your review.

## Tuning

- Change the model or writing style in the Options page.
- Adjust `MAX_MESSAGES` in `content.js` to feed more/less context.
- If the button doesn't appear, Facebook may have changed its DOM — check the composer
  selector in `findComposer()`.

## Privacy

Your API key and settings are stored with `storage.local` (this browser only). Conversation
text is sent to the OpenAI API to generate the reply. Nothing else leaves your machine.

## Troubleshooting

### `API error 429: ... "type": "insufficient_quota"`

This is **not a bug** in the extension — your OpenAI **API key works, but the account has no
credits / billing set up**. The OpenAI API is pay-as-you-go and is **separate** from a
ChatGPT Plus subscription (Plus does NOT grant API credits).

Fix it one of two ways:

1. **Add credits to OpenAI** —
   [platform.openai.com/settings/organization/billing](https://platform.openai.com/settings/organization/billing).
   `gpt-4o-mini` costs roughly **$0.15 / 1M input tokens**, so a few dollars lasts a very long
   time for short chat replies. No code change needed.
2. **Switch to a free provider** (Google Gemini) or a **local model** — see below.

### Other errors

| Error                          | Meaning / fix                                                      |
| ------------------------------ | ------------------------------------------------------------------ |
| `401` invalid api key          | Wrong/expired key — re-paste it in the Options page.               |
| `No API key set`               | Open the extension Options and add your key.                       |
| `429 rate limit`               | Too many requests too fast — wait a moment and retry.              |
| Button doesn't appear          | Facebook changed its DOM — check `findComposer()` in `content.js`. |
| "Couldn't read any messages"   | Open an actual conversation before clicking Generate.             |

## Switching providers

The API call lives entirely in `background.js` (`generateReply`). Swap the `fetch` URL,
headers, and body shape to use a different provider. Examples below.

### Option A — Google Gemini (has a free tier)

Best free option. Get a key at
[aistudio.google.com/apikey](https://aistudio.google.com/apikey) (free, no billing required
for the free tier). Free models: `gemini-2.0-flash`, `gemini-1.5-flash`.

1. In `manifest.json`, add the host permission:

```json
"host_permissions": [
  "https://www.facebook.com/*",
  "https://api.openai.com/*",
  "https://generativelanguage.googleapis.com/*"
]
```

2. Replace the `fetch(...)` block in `generateReply()` (`background.js`) with:

```js
const res = await fetch(
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [
        {
          role: "user",
          parts: [
            {
              text:
                "Here is the recent conversation (oldest to newest):\n\n" +
                transcript +
                "\n\nWrite my next reply.",
            },
          ],
        },
      ],
    }),
  }
);
if (!res.ok) {
  const errText = await res.text();
  return { ok: false, error: `API error ${res.status}: ${errText.slice(0, 300)}` };
}
const data = await res.json();
const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
```

3. Set the model in Options to `gemini-2.0-flash`.

### Option B — Local model (Ollama, free, runs on your machine)

No API key, no cost, fully private. Install [Ollama](https://ollama.com), then
`ollama pull llama3.1` (or any model). Ollama serves an OpenAI-compatible endpoint at
`http://localhost:11434`.

1. In `manifest.json`, add `"http://localhost:11434/*"` to `host_permissions`.
2. In `generateReply()`, change the URL to
   `http://localhost:11434/v1/chat/completions` and drop the `Authorization` header (the body
   shape is identical to OpenAI).
3. Set the model in Options to e.g. `llama3.1`.

> Note: Ollama must be started with CORS allowed for the extension origin, e.g.
> `OLLAMA_ORIGINS="*" ollama serve`.

### Option C — Anthropic (Claude)

Get a key at [console.anthropic.com](https://console.anthropic.com). Add
`https://api.anthropic.com/*` to host permissions, POST to
`https://api.anthropic.com/v1/messages` with headers
`{ "x-api-key": apiKey, "anthropic-version": "2023-06-01" }`, send `system` + `messages`, and
read the reply from `data.content[0].text`.
