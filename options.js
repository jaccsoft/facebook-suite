const api = typeof browser !== "undefined" ? browser : chrome;

const DEFAULT_PROMPT =
  "You are helping me reply in a casual Facebook Messenger chat. " +
  "Read the recent conversation and write a single, natural-sounding reply in my voice. " +
  "Match the tone and language of the conversation. Keep it concise. " +
  "Return only the message text, with no quotes, labels, or explanations.";

const SASS_LABELS = {
  1: "Very polite, warm and sincere. No sarcasm.",
  2: "Friendly and easygoing with a light sense of humor.",
  3: "Playful and a little cheeky, with some wit.",
  4: "Sassy and bold, plenty of sarcasm and teasing.",
  5: "Maximum sass: sharp, snarky, dripping with attitude.",
};

const els = {
  apiKey: document.getElementById("apiKey"),
  model: document.getElementById("model"),
  gender: document.getElementById("gender"),
  age: document.getElementById("age"),
  sassiness: document.getElementById("sassiness"),
  sassValue: document.getElementById("sassValue"),
  sassLabel: document.getElementById("sassLabel"),
  systemPrompt: document.getElementById("systemPrompt"),
  save: document.getElementById("save"),
  status: document.getElementById("status"),
};

function renderSass() {
  const v = Number(els.sassiness.value);
  els.sassValue.textContent = v;
  els.sassLabel.textContent = SASS_LABELS[v];
}

async function load() {
  const s = await api.storage.local.get([
    "apiKey",
    "model",
    "systemPrompt",
    "gender",
    "age",
    "sassiness",
  ]);
  els.apiKey.value = s.apiKey || "";
  els.model.value = s.model || "gpt-4o-mini";
  els.gender.value = s.gender || "";
  els.age.value = s.age || "";
  els.sassiness.value = s.sassiness != null ? s.sassiness : 3;
  els.systemPrompt.value = s.systemPrompt || DEFAULT_PROMPT;
  renderSass();
}

async function save() {
  await api.storage.local.set({
    apiKey: els.apiKey.value.trim(),
    model: els.model.value.trim() || "gpt-4o-mini",
    gender: els.gender.value,
    age: els.age.value.trim(),
    sassiness: Number(els.sassiness.value),
    systemPrompt: els.systemPrompt.value.trim() || DEFAULT_PROMPT,
  });
  els.status.textContent = "Saved ✓";
  setTimeout(() => (els.status.textContent = ""), 2000);
}

els.sassiness.addEventListener("input", renderSass);
els.save.addEventListener("click", save);
load();
