const api = typeof browser !== "undefined" ? browser : chrome;

const DEFAULTS = {
  model: "gpt-4o-mini",
  systemPrompt:
    "You are helping me reply in a casual Facebook Messenger chat. " +
    "Read the recent conversation and write a single, natural-sounding reply in my voice. " +
    "Match the tone and language of the conversation. Keep it concise. " +
    "Return only the message text, with no quotes, labels, or explanations.",
};

async function getSettings() {
  const stored = await api.storage.local.get([
    "apiKey",
    "model",
    "systemPrompt",
    "gender",
    "age",
    "sassiness",
  ]);
  return {
    apiKey: stored.apiKey || "",
    model: stored.model || DEFAULTS.model,
    systemPrompt: stored.systemPrompt || DEFAULTS.systemPrompt,
    gender: stored.gender || "",
    age: stored.age || "",
    sassiness: stored.sassiness != null ? Number(stored.sassiness) : 3,
  };
}

const SASS_DESCRIPTIONS = {
  1: "Very polite, warm and sincere. No sarcasm.",
  2: "Friendly and easygoing with a light sense of humor.",
  3: "Playful and a little cheeky, with some wit.",
  4: "Sassy and bold, plenty of sarcasm and teasing.",
  5: "Maximum sass: sharp, snarky, dripping with attitude (still good-natured).",
};

function buildPersona({ gender, age, sassiness }) {
  const lines = [];
  if (gender) lines.push(`- Gender: ${gender}`);
  if (age) lines.push(`- Age: ${age}`);
  const level = Math.min(5, Math.max(1, sassiness || 3));
  lines.push(`- Sassiness level: ${level}/5 — ${SASS_DESCRIPTIONS[level]}`);
  if (!lines.length) return "";
  return (
    "\n\nWrite as this person and reflect their persona in tone and word choice:\n" +
    lines.join("\n")
  );
}

async function generateReply(conversation) {
  const settings = await getSettings();
  const { apiKey, model, systemPrompt } = settings;

  if (!apiKey) {
    return {
      ok: false,
      error: "No API key set. Open the extension options and add your OpenAI API key.",
    };
  }

  const transcript = conversation
    .map((m) => `${m.sender === "me" ? "Me" : "Them"}: ${m.text}`)
    .join("\n");

  const body = {
    model,
    messages: [
      { role: "system", content: systemPrompt + buildPersona(settings) },
      {
        role: "user",
        content:
          "Here is the recent conversation (oldest to newest):\n\n" +
          transcript +
          "\n\nWrite my next reply.",
      },
    ],
    temperature: 0.8,
  };

  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { ok: false, error: `API error ${res.status}: ${errText.slice(0, 300)}` };
    }

    const data = await res.json();
    const reply = data?.choices?.[0]?.message?.content?.trim();
    if (!reply) return { ok: false, error: "Empty response from API." };
    return { ok: true, reply };
  } catch (e) {
    return { ok: false, error: `Network error: ${e.message}` };
  }
}

const COMMENT_SYSTEM =
  "You are helping me reply to comments on my own Facebook post. " +
  "Write a single short, warm, natural reply in my voice to the given comment. " +
  "Keep it brief — often just a few words — friendly, and match the comment's language. " +
  "Do not use hashtags. Return only the reply text, with no quotes, labels, or explanations.";

async function generateCommentReply({ comment, post }) {
  const settings = await getSettings();
  const { apiKey, model } = settings;

  if (!apiKey) {
    return {
      ok: false,
      error: "No API key set. Open the extension options and add your OpenAI API key.",
    };
  }

  const author = comment?.author ? `${comment.author}` : "Someone";
  const userContent =
    (post ? `My post: "${post}"\n\n` : "") +
    `${author} commented: "${comment?.text || ""}"\n\nWrite my reply to this comment.`;

  const body = {
    model,
    messages: [
      { role: "system", content: COMMENT_SYSTEM + buildPersona(settings) },
      { role: "user", content: userContent },
    ],
    temperature: 0.8,
  };

  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      return { ok: false, error: `API error ${res.status}: ${errText.slice(0, 300)}` };
    }

    const data = await res.json();
    const reply = data?.choices?.[0]?.message?.content?.trim();
    if (!reply) return { ok: false, error: "Empty response from API." };
    return { ok: true, reply };
  } catch (e) {
    return { ok: false, error: `Network error: ${e.message}` };
  }
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "GENERATE_REPLY") {
    generateReply(msg.conversation).then(sendResponse);
    return true; // keep the channel open for async response
  }
  if (msg?.type === "GENERATE_COMMENT_REPLY") {
    generateCommentReply(msg).then(sendResponse);
    return true;
  }
});
