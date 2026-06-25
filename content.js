(() => {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const BTN_ID = "mrg-generate-btn";
  const COMMENTS_BTN_ID = "mrg-comments-btn";
  const MAX_MESSAGES = 20;
  const MAX_COMMENTS = 30;
  const SIDEBAR_WIDTH = 360; // approx width of the chat list column

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  function findComposer() {
    const boxes = [...document.querySelectorAll('div[role="textbox"][contenteditable="true"]')];
    // The message composer is the visible one near the bottom of the page.
    return boxes
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0];
  }

  // Header/system noise that shows up inside popup chat windows.
  const CHAT_NOISE =
    /^(Active now|Active\s.*ago|Your chats aren.?t backed up|Back up your chats.*|Fix now|You (un)?sent a message|You deleted a message|Seen by.*|Seen|Delivered|Sent|Enter|\d{1,2}:\d{2}(\s?[AP]M)?)$/i;

  // Scrape recent messages using geometry. Classify sender by horizontal
  // alignment (right = me, left = them). Pass a popup dialog as `root` to scope
  // scraping to that one conversation; omit it to read the main /messages pane.
  function scrapeConversation(root = document) {
    const scoped = root !== document;
    const composer = scoped
      ? [...root.querySelectorAll('div[role="textbox"][contenteditable="true"]')].find(isVisible)
      : findComposer();
    if (!composer) return [];
    const composerTop = composer.getBoundingClientRect().top;

    // Where the message area starts: below the header, and below the
    // "back up your chats" banner if Facebook is showing one in this window.
    let headerCut = scoped ? root.getBoundingClientRect().top + 44 : 56;
    if (scoped) {
      const banner = [...root.querySelectorAll('[role="button"]')].find((b) =>
        /fix now/i.test(b.textContent || "")
      );
      if (banner) headerCut = Math.max(headerCut, banner.getBoundingClientRect().bottom + 4);
    }

    const nodes = [...root.querySelectorAll('[dir="auto"]')]
      .map((el) => ({ el, rect: el.getBoundingClientRect(), text: (el.innerText || "").trim() }))
      .filter(({ rect, text }) => {
        if (!text) return false;
        if (rect.width === 0 || rect.height === 0) return false;
        if (rect.top >= composerTop) return false; // skip composer/footer
        if (!scoped && rect.left < SIDEBAR_WIDTH) return false; // skip left sidebar
        if (rect.top < headerCut) return false; // skip header/banner
        if (CHAT_NOISE.test(text)) return false; // skip timestamps/system lines
        return true;
      });

    if (!nodes.length) return [];

    // De-duplicate nested text nodes: keep the outermost element per text block.
    const filtered = nodes.filter(
      (n) => !nodes.some((o) => o !== n && o.el !== n.el && o.el.contains(n.el))
    );

    const areaLeft = Math.min(...filtered.map((n) => n.rect.left));
    const areaRight = Math.max(...filtered.map((n) => n.rect.right));

    const messages = filtered
      .sort((a, b) => a.rect.top - b.rect.top)
      .map(({ rect, text }) => {
        const distRight = areaRight - rect.right;
        const distLeft = rect.left - areaLeft;
        return { sender: distRight < distLeft ? "me" : "them", text };
      })
      // Drop obvious noise: very short non-message fragments like reactions counts.
      .filter((m) => m.text.length > 0 && m.text.length < 2000);

    return messages.slice(-MAX_MESSAGES);
  }

  function insertTextInto(composer, text) {
    if (!composer) return false;
    composer.focus();

    // Move caret to the editor before inserting.
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);

    // Lexical/Draft editors respond to execCommand insertText / beforeinput.
    const ok = document.execCommand("insertText", false, text);
    if (!ok) {
      composer.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: text,
          bubbles: true,
          cancelable: true,
        })
      );
      composer.dispatchEvent(
        new InputEvent("input", { inputType: "insertText", data: text, bubbles: true })
      );
    }
    return true;
  }

  function insertText(text) {
    return insertTextInto(findComposer(), text);
  }

  function toast(message, isError) {
    let t = document.getElementById("mrg-toast");
    if (!t) {
      t = document.createElement("div");
      t.id = "mrg-toast";
      document.body.appendChild(t);
    }
    t.textContent = message;
    t.classList.toggle("mrg-toast-error", !!isError);
    t.classList.add("mrg-toast-show");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove("mrg-toast-show"), 4000);
  }

  async function onGenerate(btn) {
    const conversation = scrapeConversation();
    if (!conversation.length) {
      toast("Couldn't read any messages. Open a conversation first.", true);
      return;
    }

    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Generating…";

    try {
      const res = await api.runtime.sendMessage({ type: "GENERATE_REPLY", conversation });
      if (res?.ok) {
        if (!insertText(res.reply)) {
          toast("Generated, but couldn't find the message box.", true);
        }
      } else {
        toast(res?.error || "Failed to generate a reply.", true);
      }
    } catch (e) {
      toast(`Error: ${e.message}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  // ---- Per-conversation reply buttons (popup chat windows) ---------------
  //
  // Facebook's popup chat bubbles aren't reliably marked with role="dialog",
  // so we anchor a button to each visible *message composer* instead. The
  // composer is always present in an open chat, which makes detection robust.

  const windowButtons = new Map(); // composer element -> button element
  let winCounter = 0;
  let dynStyle = null;

  function ensureDynStyle() {
    if (dynStyle && dynStyle.isConnected) return dynStyle;
    dynStyle = document.getElementById("mrg-dyn-style");
    if (!dynStyle) {
      dynStyle = document.createElement("style");
      dynStyle.id = "mrg-dyn-style";
      (document.head || document.documentElement).appendChild(dynStyle);
    }
    return dynStyle;
  }

  // Walk up from a composer to the popup window container (the largest
  // ancestor that's still roughly popup-sized). Used to scope scraping.
  function getChatRoot(composer) {
    let el = composer.parentElement;
    let best = composer.parentElement;
    while (el && el !== document.body) {
      const r = el.getBoundingClientRect();
      if (r.width >= 240 && r.width <= 480 && r.height >= 220) best = el;
      el = el.parentElement;
    }
    return best || composer.parentElement;
  }

  // Returns [{ composer, root }] for each open popup conversation.
  function getChatWindows() {
    const composers = [
      ...document.querySelectorAll('div[role="textbox"][contenteditable="true"]'),
    ].filter(isVisible);

    const wins = [];
    for (const composer of composers) {
      const desc = (
        (composer.getAttribute("aria-label") || "") +
        (composer.getAttribute("aria-placeholder") || "") +
        (composer.getAttribute("placeholder") || "")
      ).toLowerCase();
      if (desc.includes("comment")) continue; // post-comment composer
      if (composer.closest('div[role="article"]')) continue; // comment reply box

      const root = getChatRoot(composer);
      const rw = root.getBoundingClientRect().width;
      if (rw > 520) continue; // main /messages pane — handled by the global button
      wins.push({ composer, root });
    }
    return wins;
  }

  async function onGenerateWindow(btn, composer) {
    const conversation = scrapeConversation(getChatRoot(composer));
    if (!conversation.length) {
      toast("Couldn't read this chat's messages.", true);
      return;
    }

    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Generating…";
    try {
      const res = await api.runtime.sendMessage({ type: "GENERATE_REPLY", conversation });
      if (res?.ok) {
        if (!insertTextInto(composer, res.reply)) {
          toast("Generated, but couldn't find this chat's message box.", true);
        }
      } else {
        toast(res?.error || "Failed to generate a reply.", true);
      }
    } catch (e) {
      toast(`Error: ${e.message}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  // Anchor each button just above its chat's composer, via a generated
  // stylesheet (keeps positioning out of inline styles).
  function repositionWindowButtons() {
    const style = ensureDynStyle();
    let css = "";
    for (const [composer, btn] of windowButtons) {
      if (!composer.isConnected) continue;
      const r = composer.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const right = Math.max(6, Math.round(window.innerWidth - r.right + 4));
      const bottom = Math.max(6, Math.round(window.innerHeight - r.top + 8));
      css += `#${btn.id}{right:${right}px;bottom:${bottom}px;}`;
    }
    style.textContent = css;
  }

  function updateChatWindowButtons() {
    const windows = getChatWindows();
    const seen = new Set(windows.map((w) => w.composer));

    for (const { composer } of windows) {
      if (windowButtons.has(composer)) continue;
      const btn = document.createElement("button");
      btn.id = `mrg-win-btn-${++winCounter}`;
      btn.className = "mrg-window-btn";
      btn.type = "button";
      btn.textContent = "✨ Generate reply";
      btn.title = "Generate an AI reply for this conversation";
      btn.addEventListener("click", () => onGenerateWindow(btn, composer));
      document.body.appendChild(btn);
      windowButtons.set(composer, btn);
    }

    for (const [composer, btn] of [...windowButtons]) {
      if (!seen.has(composer) || !composer.isConnected) {
        btn.remove();
        windowButtons.delete(composer);
      }
    }

    repositionWindowButtons();
  }

  // ---- Post comments: reply to every visible comment ---------------------

  const COMMENT_NOISE =
    /^(Like|Reply|Hide|Share|Comment|Follow|Edited|Author|Top fan|See more|See less|See translation|See original.*|Translated.*|Most relevant|All comments|Newest|View more comments|\d+\s*(repl(y|ies)|like|likes)?)$/i;

  // True if `el` lives inside a nested article (a reply) within `topArticle`.
  function insideNestedArticle(el, topArticle) {
    let p = el.parentElement;
    while (p && p !== topArticle) {
      if (p.getAttribute && p.getAttribute("role") === "article") return true;
      p = p.parentElement;
    }
    return false;
  }

  // The scope to look inside: the open post dialog if present, else the page.
  function commentsRoot() {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(isVisible);
    const withComments = dialogs.find((d) =>
      d.querySelector('div[role="article"][aria-label^="Comment"]')
    );
    return withComments || document;
  }

  function findCommentArticles(root) {
    return [...root.querySelectorAll('div[role="article"]')].filter((a) => {
      const label = a.getAttribute("aria-label") || "";
      return /^comment by/i.test(label) && isVisible(a);
    });
  }

  function getAuthor(article) {
    const label = article.getAttribute("aria-label") || "";
    const author = label
      .replace(/^comment by\s+/i, "")
      .replace(/\s+\d+\s+(seconds?|minutes?|hours?|days?|weeks?|years?).*$/i, "")
      .trim();
    if (author) return author;
    const link = article.querySelector('a[role="link"] span, a[role="link"]');
    return (link?.textContent || "").trim();
  }

  function getCommentText(article, author) {
    let els = [...article.querySelectorAll('div[dir="auto"]')].filter(
      (el) => !insideNestedArticle(el, article)
    );
    // Keep outermost text blocks only (avoid nested duplicates).
    els = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
    const texts = els
      .map((el) => (el.innerText || "").trim())
      .filter(Boolean)
      .filter((t) => t !== author)
      .filter((t) => !COMMENT_NOISE.test(t))
      .filter((t) => !/^\d+\s*(h|m|s|d|w|hr|hrs|min|mins|y)?$/i.test(t));
    return [...new Set(texts)].join(" ").trim();
  }

  function findReplyButton(article) {
    return [...article.querySelectorAll('div[role="button"], span[role="button"]')].find(
      (el) =>
        el.textContent.trim() === "Reply" &&
        isVisible(el) &&
        !insideNestedArticle(el, article)
    );
  }

  // Click the comment's "Reply" link and return the reply composer that appears.
  async function openReplyBox(article) {
    const btn = findReplyButton(article);
    if (!btn) return null;
    const before = new Set(
      document.querySelectorAll('div[role="textbox"][contenteditable="true"]')
    );
    btn.click();
    for (let i = 0; i < 25; i++) {
      await sleep(120);
      const fresh = [
        ...document.querySelectorAll('div[role="textbox"][contenteditable="true"]'),
      ].find((b) => !before.has(b) && isVisible(b));
      if (fresh) return fresh;
    }
    // Fallback: any visible composer inside this comment's subtree.
    return (
      [...article.querySelectorAll('div[role="textbox"][contenteditable="true"]')].find(
        isVisible
      ) || null
    );
  }

  function getPostContext(root) {
    const title = document.querySelector('[role="dialog"] h2, [role="dialog"] h1');
    const t = (title?.innerText || "").trim();
    return t && t.length < 200 ? t : "";
  }

  // Open one comment's reply box and drop an AI draft into it.
  async function draftReplyInto(article, author, text, post) {
    const box = await openReplyBox(article);
    if (!box) return { ok: false, error: "Couldn't open the reply box." };
    const res = await api.runtime.sendMessage({
      type: "GENERATE_COMMENT_REPLY",
      comment: { author, text },
      post,
    });
    if (res?.ok && res.reply) {
      insertTextInto(box, res.reply);
      return { ok: true };
    }
    return { ok: false, error: res?.error || "Failed to generate a reply." };
  }

  async function onGenerateComments(btn) {
    const root = commentsRoot();
    const articles = findCommentArticles(root).slice(0, MAX_COMMENTS);
    const comments = articles
      .map((article) => {
        const author = getAuthor(article);
        return { article, author, text: getCommentText(article, author) };
      })
      .filter((c) => c.text);

    if (!comments.length) {
      toast("No comments with text found. Open a post's comments first.", true);
      return;
    }

    const post = getPostContext(root);
    const original = btn.textContent;
    btn.disabled = true;

    let done = 0;
    let failed = 0;
    for (let i = 0; i < comments.length; i++) {
      const c = comments[i];
      btn.textContent = `Replying… (${i + 1}/${comments.length})`;
      try {
        const res = await draftReplyInto(c.article, c.author, c.text, post);
        if (res.ok) done++;
        else failed++;
      } catch (e) {
        failed++;
      }
    }

    btn.disabled = false;
    btn.textContent = original;
    toast(
      `Drafted ${done} repl${done === 1 ? "y" : "ies"}${
        failed ? `, ${failed} failed` : ""
      }. Review and send each.`,
      failed > 0 && done === 0
    );
  }

  // Draft a reply to a single comment (the one whose inline button was clicked).
  async function onReplyToComment(btn, article) {
    const author = getAuthor(article);
    const text = getCommentText(article, author);
    if (!text) {
      toast("This comment has no text to reply to.", true);
      return;
    }
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "✨ Drafting…";
    try {
      const res = await draftReplyInto(article, author, text, getPostContext(commentsRoot()));
      if (!res.ok) toast(res.error, true);
    } catch (e) {
      toast(`Error: ${e.message}`, true);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function injectButton() {
    if (document.getElementById(BTN_ID)) return;
    // Messenger reply button only on the Messenger surface.
    if (!/\/messages(\/|$)/.test(location.pathname) && !/messenger\.com/.test(location.host))
      return;
    if (!findComposer()) return;

    const btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.type = "button";
    btn.textContent = "✨ Generate reply";
    btn.title = "Generate an AI reply based on this conversation";
    btn.addEventListener("click", () => onGenerate(btn));
    document.body.appendChild(btn);
  }

  // "Reply All" CTA — only on the main /messages list view with a chat list.
  function injectReplyAllButton() {
    const existing = document.getElementById(REPLYALL_BTN_ID);
    const onMessages =
      /\/messages(\/|$)/.test(location.pathname) || /messenger\.com/.test(location.host);
    if (!onMessages || !hasConvList()) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;

    const btn = document.createElement("button");
    btn.id = REPLYALL_BTN_ID;
    btn.type = "button";
    btn.textContent = "✨ Reply All (unread)";
    btn.title = "Draft an AI reply into each unread conversation, pausing for you to send";
    btn.addEventListener("click", () => onReplyAll(btn));
    document.body.appendChild(btn);
  }

  function injectCommentsButton() {
    const existing = document.getElementById(COMMENTS_BTN_ID);
    const hasComments = findCommentArticles(commentsRoot()).length > 0;
    if (!hasComments) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;

    const btn = document.createElement("button");
    btn.id = COMMENTS_BTN_ID;
    btn.type = "button";
    btn.textContent = "✨ Reply to all comments";
    btn.title = "Draft an AI reply under every visible comment, ready for you to send";
    btn.addEventListener("click", () => onGenerateComments(btn));
    document.body.appendChild(btn);
  }

  // Add a small "✨ AI reply" control next to each comment's native Reply link.
  function injectPerCommentButtons() {
    for (const article of findCommentArticles(commentsRoot())) {
      if (article.querySelector(".mrg-comment-reply-btn")) continue;
      const replyBtn = findReplyButton(article);
      if (!replyBtn) continue;

      const b = document.createElement("button");
      b.type = "button";
      b.className = "mrg-comment-reply-btn";
      b.textContent = "✨ AI reply";
      b.title = "Draft an AI reply to just this comment";
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onReplyToComment(b, article);
      });
      try {
        replyBtn.insertAdjacentElement("afterend", b);
      } catch (_) {
        article.appendChild(b);
      }
    }
  }

  function tick() {
    injectButton();
    injectReplyAllButton();
    injectCommentsButton();
    injectPerCommentButtons();
    updateChatWindowButtons();
  }

  // Facebook is a SPA; re-check periodically as the DOM changes.
  tick();
  const observer = new MutationObserver(() => tick());
  observer.observe(document.body, { childList: true, subtree: true });
  setInterval(tick, 2000);

  // Keep per-window buttons glued to their windows as they move/scroll.
  setInterval(repositionWindowButtons, 400);
  window.addEventListener("scroll", repositionWindowButtons, { passive: true, capture: true });
  window.addEventListener("resize", repositionWindowButtons, { passive: true });
})();
