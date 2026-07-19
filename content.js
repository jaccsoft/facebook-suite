(() => {
  const api = typeof browser !== "undefined" ? browser : chrome;
  const BTN_ID = "mrg-generate-btn";
  const COMMENTS_BTN_ID = "mrg-comments-btn";
  const LIKE_ALL_BTN_ID = "mrg-like-all-btn";
  const CHECK_AI_BTN_ID = "mrg-check-ai-btn";
  const SEARCH_BTN_ID = "mrg-search-btn";
  const SEARCH_PANEL_ID = "mrg-search-panel";
  const AI_NAV_ID = "mrg-ai-nav";
  const SEARCH_NAV_ID = "mrg-search-nav";
  const TOOLBAR_ID = "mrg-toolbar";
  const TOOLBAR_TOGGLE_ID = "mrg-toolbar-toggle";
  const TOOLBAR_COLLAPSED_KEY = "mrg-toolbar-collapsed";
  const MAX_MESSAGES = 20;
  const MAX_COMMENTS = 30;
  const SIDEBAR_WIDTH = 360; // approx width of the chat list column

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // Popup chat windows are position:fixed and narrow; the main /messages
  // composer lives in normal flow. Used to avoid grabbing a popup composer.
  function isInPopup(el) {
    let e = el.parentElement;
    while (e && e !== document.body) {
      if (getComputedStyle(e).position === "fixed" && e.getBoundingClientRect().width <= 520)
        return true;
      e = e.parentElement;
    }
    return false;
  }

  function findComposer() {
    const boxes = [...document.querySelectorAll('div[role="textbox"][contenteditable="true"]')];
    // The main message composer: visible, not inside a popup, lowest on screen.
    return boxes
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !isInPopup(el);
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

  const normalize = (s) => (s || "").replace(/\s+/g, " ").trim();

  // Read the editor's current text (Lexical renders into nested nodes).
  const composerText = (composer) =>
    normalize(composer.innerText || composer.textContent || "");

  // Wait for the editor to reconcile, then confirm our text landed. Lexical
  // reconciles the DOM on a later tick, so we poll briefly instead of reading
  // synchronously. `baseline` is the text present before we inserted.
  async function insertionLanded(composer, text, baseline) {
    const want = normalize(text);
    if (!want) return true;
    for (let i = 0; i < 12; i++) {
      const cur = composerText(composer);
      // Success = the editor now contains our text and it wasn't already there.
      if (cur.includes(want) && cur !== baseline) return true;
      await sleep(30);
    }
    return false;
  }

  function placeCaretAtEnd(composer) {
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Insert `text` into a contenteditable composer, verifying it actually
  // landed before reporting success. We try methods in order and STOP at the
  // first one that verifiably works — layering them would append the text
  // multiple times. Returns true only if insertion is confirmed in the DOM.
  async function insertTextInto(composer, text) {
    if (!composer) return false;
    composer.focus();
    placeCaretAtEnd(composer);

    const baseline = composerText(composer);

    // Method 1: execCommand insertText (works on some Draft-based editors).
    try {
      document.execCommand("insertText", false, text);
    } catch (_) {}
    if (await insertionLanded(composer, text, baseline)) return true;

    // Method 2: a synthetic paste — the reliable path for Lexical.
    try {
      composer.focus();
      placeCaretAtEnd(composer);
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      composer.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        })
      );
    } catch (_) {}
    if (await insertionLanded(composer, text, baseline)) return true;

    // Method 3: last resort — a synthetic beforeinput.
    try {
      composer.focus();
      placeCaretAtEnd(composer);
      composer.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: text,
          bubbles: true,
          cancelable: true,
        })
      );
    } catch (_) {}
    return insertionLanded(composer, text, baseline);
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
    btn.textContent = "⏳";

    try {
      const res = await api.runtime.sendMessage({ type: "GENERATE_REPLY", conversation });
      if (res?.ok) {
        if (!(await insertText(res.reply))) {
          toast("Generated, but couldn't insert the text into the message box.", true);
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
        if (!(await insertTextInto(composer, res.reply))) {
          toast("Generated, but couldn't insert the text into this chat's message box.", true);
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
    /^(Like|Reply|Hide|Share|Comment|Follow|Edited|Author|Top fan|See more|See less|See translation|See original.*|Translated.*|Most relevant|All comments|Newest|View more comments|View post|See post|Hidden by Moderation Assist|Keywords in comments|Moderation Assist|Today|All time|All activity|All criteria|Search Commenter|\d+\s*(repl(y|ies)|like|likes)?)$/i;

  // Feed + moderation UIs: "Comment by X", "Hidden comment by X", "Reply from X", etc.
  const COMMENT_ARTICLE_LABEL_RE =
    /^(?:(?:hidden|deleted|removed|pending|reported|filtered)\s+)?(?:comment|reply)\s+(?:by|from)\s+/i;
  const COMMENT_ARTICLE_LABEL_STRIP_RE =
    /^(?:(?:hidden|deleted|removed|pending|reported|filtered)\s+)?(?:comment|reply)\s+(?:by|from)\s+/i;
  const MOD_EVENT_NOISE =
    /^(hidden by moderation assist|restored a comment(?:\s+that was hidden(?:\s+by moderation assist)?)?|keywords in comments|no profile picture|new profile|view post|see post|go to post|view comment|moderation assist|today|admins?)$/i;

  // True if `el` lives inside a nested article (a reply) within `topArticle`.
  function insideNestedArticle(el, topArticle) {
    let p = el.parentElement;
    while (p && p !== topArticle) {
      if (p.getAttribute && p.getAttribute("role") === "article") return true;
      p = p.parentElement;
    }
    return false;
  }

  function isProfessionalDashboard() {
    return /\/professional_dashboard(?:\/|$)/i.test(location.pathname);
  }

  function isModerationActivityLogPage() {
    return /\/professional_dashboard\/moderation_activity_log/i.test(location.pathname);
  }

  function isCommentArticleLabel(label) {
    return COMMENT_ARTICLE_LABEL_RE.test(label || "");
  }

  // Professional dashboard / moderation log sometimes omits the usual label —
  // treat articles that expose comment chrome (Reply) as comments.
  function articleHasCommentChrome(article) {
    return [...article.querySelectorAll('div[role="button"], span[role="button"]')].some(
      (el) => {
        if (!isVisible(el) || insideNestedArticle(el, article)) return false;
        const t = (el.textContent || "").trim();
        return /^(reply|responder|répondre)$/i.test(t);
      }
    );
  }

  function isCommentArticle(article) {
    const label = article.getAttribute("aria-label") || "";
    if (isCommentArticleLabel(label)) return true;
    if (isProfessionalDashboard() && articleHasCommentChrome(article)) return true;
    return false;
  }

  function isViewPostControl(el) {
    const t = (el.textContent || "").trim().replace(/\s+/g, " ");
    return /^(view post|see post|go to post|view comment)$/i.test(t);
  }

  function findViewPostControls(root) {
    return [
      ...root.querySelectorAll(
        'a[role="link"], a, div[role="button"], span[role="button"], span[role="link"]'
      ),
    ].filter((el) => isVisible(el) && isViewPostControl(el));
  }

  function countViewPostControls(root) {
    return findViewPostControls(root).length;
  }

  // Each moderation-event card ends with a "View post" control. Climb to the
  // largest ancestor that still owns only that one control (= one event row).
  function rowForViewPostControl(ctrl) {
    let el = ctrl;
    let best = ctrl;
    while (el.parentElement && el.parentElement !== document.documentElement) {
      const parent = el.parentElement;
      if (parent.getAttribute && parent.getAttribute("role") === "main") break;
      if (countViewPostControls(parent) > 1) break;
      const textLen = (parent.innerText || "").length;
      if (textLen > 2500) break;
      best = parent;
      el = parent;
    }
    return best;
  }

  function isModerationEventRow(el) {
    if (!el || !el.isConnected) return false;
    if (el.dataset && el.dataset.mrgModEvent === "1") return true;
    if (!isModerationActivityLogPage()) return false;
    return countViewPostControls(el) === 1;
  }

  // Moderation Assist activity log rows (not feed comment articles).
  function findModerationEventRows(root) {
    if (!isModerationActivityLogPage()) return [];
    const rows = [];
    const seen = new Set();
    for (const ctrl of findViewPostControls(root)) {
      const row = rowForViewPostControl(ctrl);
      if (!row || seen.has(row) || !isVisible(row)) continue;
      seen.add(row);
      row.dataset.mrgModEvent = "1";
      rows.push(row);
    }
    // Prefer leaf rows if one candidate contains another.
    return rows.filter((r) => !rows.some((o) => o !== r && o.contains(r)));
  }

  function dialogHasComments(dialog) {
    return [...dialog.querySelectorAll('div[role="article"]')].some(isCommentArticle);
  }

  function dialogDepth(el) {
    let n = 0;
    let p = el;
    while (p) {
      if (p.getAttribute && p.getAttribute("role") === "dialog") n++;
      p = p.parentElement;
    }
    return n;
  }

  function dialogTitle(dialog) {
    const heading = dialog.querySelector(
      'h1, h2, [role="heading"], [aria-label="Comment thread"]'
    );
    return (
      (dialog.getAttribute("aria-label") || "") +
      " " +
      (heading?.textContent || "")
    ).trim();
  }

  // Scope for comment tools: prefer an open "Comment thread" overlay, else the
  // deepest/topmost post dialog, else the whole page.
  function commentsRoot() {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')]
      .filter(isVisible)
      .filter(dialogHasComments);
    if (!dialogs.length) return document;

    const thread = dialogs.find((d) => /comment\s*thread/i.test(dialogTitle(d)));
    if (thread) return thread;

    // Nested reply/thread dialogs sit deeper (or later in DOM) than the post.
    dialogs.sort((a, b) => {
      const dd = dialogDepth(b) - dialogDepth(a);
      if (dd) return dd;
      const pos = a.compareDocumentPosition(b);
      if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return 1;
      if (pos & Node.DOCUMENT_POSITION_PRECEDING) return -1;
      return 0;
    });
    return dialogs[0];
  }

  function findCommentArticles(root) {
    // Only count articles that belong to this root — not nested dialogs inside it
    // (e.g. skip Comment-thread articles when scanning the outer post dialog).
    const articles = [...root.querySelectorAll('div[role="article"]')].filter((a) => {
      if (!isVisible(a) || !isCommentArticle(a)) return false;
      const owner = a.closest('[role="dialog"]');
      if (root !== document && owner && owner !== root) return false;
      return true;
    });

    // Activity log: moderated comments are event cards with "View post", not articles.
    if (isModerationActivityLogPage()) {
      for (const row of findModerationEventRows(root)) {
        if (!articles.includes(row)) articles.push(row);
      }
    }
    return articles;
  }

  function getModEventAuthor(row) {
    const links = [...row.querySelectorAll('a[href], a[role="link"]')].filter((a) => {
      if (!isVisible(a) || isViewPostControl(a)) return false;
      const t = (a.textContent || "").trim().replace(/\s+/g, " ");
      if (!t || t.length > 80) return false;
      if (MOD_EVENT_NOISE.test(t) || COMMENT_NOISE.test(t)) return false;
      if (/^\d+\s*(h|m|s|d|w|hr|hrs|min|mins|y)?$/i.test(t)) return false;
      return true;
    });
    return (links[0]?.textContent || "").trim().replace(/\s+/g, " ");
  }

  function getAuthor(article) {
    if (isModerationEventRow(article)) return getModEventAuthor(article);

    const label = article.getAttribute("aria-label") || "";
    const author = label
      .replace(COMMENT_ARTICLE_LABEL_STRIP_RE, "")
      .replace(/\s+\d+\s*(seconds?|sec|minutes?|min|hours?|hrs?|h|m|s|days?|d|weeks?|w|months?|years?|y)\b.*$/i, "")
      .trim();
    if (author && !isCommentArticleLabel(author)) return author;
    const link = article.querySelector('a[role="link"] span, a[role="link"]');
    return (link?.textContent || "").trim();
  }

  function getModEventCommentText(row, author) {
    let els = [...row.querySelectorAll('div[dir="auto"], span[dir="auto"]')].filter(
      (el) => !insideNestedArticle(el, row)
    );
    els = els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
    let texts = els
      .map((el) => (el.innerText || "").trim().replace(/\s+/g, " "))
      .filter(Boolean)
      .filter((t) => t !== author)
      .filter((t) => !COMMENT_NOISE.test(t))
      .filter((t) => !MOD_EVENT_NOISE.test(t))
      .filter((t) => !/^\d+\s*(h|m|s|d|w|hr|hrs|min|mins|y)?$/i.test(t));

    if (!texts.length) {
      texts = (row.innerText || "")
        .split(/\n+/)
        .map((l) => l.trim().replace(/\s+/g, " "))
        .filter(Boolean)
        .filter((t) => t !== author)
        .filter((t) => !COMMENT_NOISE.test(t))
        .filter((t) => !MOD_EVENT_NOISE.test(t))
        .filter((t) => !/^\d+\s*(h|m|s|d|w|hr|hrs|min|mins|y)?$/i.test(t))
        .filter((t) => t.length > 2);
    }
    return [...new Set(texts)].join(" ").trim();
  }

  function getCommentText(article, author) {
    if (isModerationEventRow(article)) return getModEventCommentText(article, author);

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

  // A comment's reaction toggle reads "Like" when un-reacted, or the chosen
  // reaction's name ("Love", "Haha", …) once you've reacted.
  const REACTION_WORDS = ["Like", "Love", "Care", "Haha", "Wow", "Sad", "Angry"];

  // The comment's reaction toggle. Skips nested replies' buttons.
  function findReactionToggle(article) {
    return [...article.querySelectorAll('div[role="button"], span[role="button"]')].find(
      (el) => {
        if (!isVisible(el) || insideNestedArticle(el, article)) return false;
        const t = el.textContent.trim().toLowerCase();
        if (REACTION_WORDS.some((w) => w.toLowerCase() === t)) return true;
        // Liked buttons sometimes keep an icon and only expose state via aria-label
        // ("Remove Like", "Unlike", "Love", …).
        const al = (el.getAttribute("aria-label") || "").toLowerCase().trim();
        if (!al) return false;
        if (/^(unlike|remove like)$/i.test(al)) return true;
        return REACTION_WORDS.some((w) => {
          const lw = w.toLowerCase();
          return al === lw || al === `remove ${lw}`;
        });
      }
    );
  }

  // Gray text = un-reacted; FB colors the toggle (blue/red/…) once reacted.
  // Detect "colored" by checking the RGB channels aren't near-equal.
  // Accepts rgb()/rgba() and #hex (FB puts the blue on a child span/SVG).
  function parseRgb(color) {
    if (!color || color === "none" || color === "transparent") return null;
    const rgb = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    const hex = color.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!hex) return null;
    let h = hex[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }

  function isColored(color) {
    const rgb = parseRgb(color);
    if (!rgb) return false;
    const [r, g, b] = rgb;
    return Math.max(r, g, b) - Math.min(r, g, b) > 12;
  }

  function nodeLooksColored(el) {
    if (!el || el.nodeType !== 1) return false;
    const cs = getComputedStyle(el);
    if (isColored(cs.color) || isColored(cs.fill) || isColored(cs.stroke)) return true;
    const fill = el.getAttribute && el.getAttribute("fill");
    return !!(fill && fill !== "currentColor" && isColored(fill));
  }

  // True if this comment already has ANY reaction (Like/Love/Haha/…), so that
  // clicking would change or remove it. Combines several independent signals
  // because FB's markup varies across builds and themes.
  function isAlreadyReacted(toggle, article) {
    if (!toggle) return false;
    const label = toggle.textContent.trim();
    // Reacted with a non-Like emoji — text becomes "Love" / "Haha" / …
    if (label && !/^like$/i.test(label)) return true;

    // Walk up only within this comment so the post's own like control can't
    // false-positive us into skipping.
    let p = toggle;
    while (p && p !== article) {
      if (p.getAttribute && p.getAttribute("aria-pressed") === "true") return true;
      const al = ((p.getAttribute && p.getAttribute("aria-label")) || "").toLowerCase();
      // Liked state: "Remove Like", "Unlike", "Remove Love", …
      if (/\b(remove|unlike|undo)\b/.test(al)) return true;
      if (
        REACTION_WORDS.some(
          (w) => w.toLowerCase() !== "like" && new RegExp(`\\b${w}\\b`, "i").test(al)
        )
      ) {
        return true;
      }
      p = p.parentElement;
    }

    // FB usually keeps the label as "Like" and only blues a child span/SVG —
    // checking the toggle alone misses that and would click → unlike.
    if (nodeLooksColored(toggle)) return true;
    return [...toggle.querySelectorAll("span, svg, path, i")].some(nodeLooksColored);
  }

  // Click the comment's "Reply" link and return the reply composer that appears.
  async function openReplyBox(article) {
    const btn = findReplyButton(article);
    if (!btn) return null;
    // Scope the composer search to the comment's dialog (popup/theater view).
    // Facebook keeps the background feed rendered behind the popup, so a
    // whole-document search can match the background post's composer (it's
    // earlier in DOM order) and drop the reply there instead of in the popup.
    const scope = article.closest('[role="dialog"]') || document;
    const ar = article.getBoundingClientRect();
    const before = new Set(
      scope.querySelectorAll('div[role="textbox"][contenteditable="true"]')
    );
    btn.click();
    for (let i = 0; i < 25; i++) {
      await sleep(120);
      const fresh = [
        ...scope.querySelectorAll('div[role="textbox"][contenteditable="true"]'),
      ].find((b) => {
        if (!isVisible(b)) return false;
        if (!before.has(b)) return true; // a brand-new composer appeared
        // FB sometimes reuses one shared composer and just moves it under the
        // clicked comment; accept it if it now sits in this comment's bounds.
        const r = b.getBoundingClientRect();
        return r.top >= ar.top - 20 && r.bottom <= ar.bottom + 240;
      });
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
    // `root` is the open post dialog element (from commentsRoot()) or document.
    // Scope the title lookup to it so we don't pick up an unrelated dialog.
    const title =
      root && root !== document
        ? root.querySelector("h2, h1")
        : document.querySelector('[role="dialog"] h2, [role="dialog"] h1');
    const t = (title?.innerText || "").trim();
    return t && t.length < 200 ? t : "";
  }

  // Open one comment's reply box and drop an AI draft into it. FB keeps
  // multiple inline reply boxes open, so we can batch drafts directly.
  async function draftReplyInto(article, author, text, post) {
    const box = await openReplyBox(article);
    if (!box) return { ok: false, error: "Couldn't open the reply box." };
    const res = await api.runtime.sendMessage({
      type: "GENERATE_COMMENT_REPLY",
      comment: { author, text },
      post,
    });
    if (res?.ok && res.reply) {
      if (!(await insertTextInto(box, res.reply))) {
        return { ok: false, error: "Generated, but couldn't insert the reply." };
      }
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
      btn.textContent = `Drafting… (${i + 1}/${comments.length})`;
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

  // Comments calling out AI-generated / fake posts/images (EN + common ES/PT).
  // Bare "ai" / "fake" is intentional — that's the signal we want on image posts.
  const AI_CALLOUT_RE =
    /\b(?:a\.?\s*i\.?|artificial\s+intelligence|inteligencia\s+artificial|ia|fake[ds]?|fakery|falso|falsa)\b|\b(?:ai[\s-]?generat\w*|ai[\s-]?(?:made|created|drawn|written|edited)|(?:made|created|generated|drawn|written|edited)\s+(?:by|with|using)\s+(?:an?\s+)?(?:ai|a\.?\s*i\.?|ia)|this\s+is\s+(?:ai|a\.?\s*i\.?|ia|fake)|(?:looks?|feels?|seems?|sounds?)\s+(?:like\s+)?(?:ai|a\.?\s*i\.?|ia|fake)|ai\s+(?:image|art|photo|picture|pic|post|content|slop|video|fake)|chatgpt|gpt[\s-]?[345]|midjourney|dall[\s-]?e|dalle|stable\s*diffusion|deepfake|ai[\s-]?slop|parece\s+(?:ai|ia|falso|falsa)|es\s+(?:ai|ia|falso|falsa)|hecho\s+con\s+(?:ai|ia)|generado\s+por\s+(?:ai|ia))\b/i;

  let aiHits = []; // [{ article, author }]
  let aiHitIndex = -1;

  function isAiCallout(text) {
    return !!text && AI_CALLOUT_RE.test(text);
  }

  function clearAiHighlights() {
    for (const el of document.querySelectorAll(".mrg-ai-flag, .mrg-ai-flag-active")) {
      el.classList.remove("mrg-ai-flag", "mrg-ai-flag-active");
    }
    for (const el of document.querySelectorAll(".mrg-ai-flag-badge")) {
      el.remove();
    }
    aiHits = [];
    aiHitIndex = -1;
    hideAiNav();
  }

  let searchHits = []; // [{ article, author, sig }]
  let searchHitIndex = -1;
  let lastSearchQuery = "";
  let searchRunning = false;
  let searchAbort = false;
  let aiCheckRunning = false;
  let aiCheckAbort = false;

  function requestSearchAbort() {
    if (!searchRunning) return;
    searchAbort = true;
  }

  function requestAiCheckAbort() {
    if (!aiCheckRunning) return;
    aiCheckAbort = true;
  }

  function setSearchUiRunning(running) {
    if (running) setToolbarCollapsed(false);
    const btn = document.getElementById(SEARCH_BTN_ID);
    const goBtn = document.querySelector(`#${SEARCH_PANEL_ID} .mrg-search-go`);
    if (btn) {
      btn.disabled = false;
      if (running) {
        btn.textContent = "⏹ Stop search";
        btn.title = "Stop loading comments";
      } else {
        btn.textContent = "🔎 Search comments";
        btn.title = "Load all comments and search for a word or phrase";
      }
    }
    if (goBtn) {
      goBtn.disabled = false;
      goBtn.classList.toggle("mrg-search-stop", running);
      goBtn.textContent = running ? "Stop" : "Search";
    }
  }

  function setAiCheckUiRunning(running) {
    if (running) setToolbarCollapsed(false);
    const btn = document.getElementById(CHECK_AI_BTN_ID);
    if (!btn) return;
    btn.disabled = false;
    btn.classList.toggle("mrg-ai-check-stop", running);
    if (running) {
      btn.textContent = "⏹ Stop AI check";
      btn.title = "Stop loading comments";
    } else {
      btn.textContent = "🔍 Check AI comments";
      btn.title =
        "Load all comments, then highlight ones that say the post/images look AI-generated or fake";
    }
  }

  function isToolbarCollapsed() {
    const toolbar = document.getElementById(TOOLBAR_ID);
    return !!(toolbar && toolbar.classList.contains("mrg-toolbar-collapsed"));
  }

  function updateToolbarToggle(toggle, collapsed) {
    if (!toggle) return;
    toggle.textContent = collapsed ? "✦" : "›";
    toggle.title = collapsed ? "Show tools" : "Hide tools";
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", collapsed ? "Show tools" : "Hide tools");
  }

  function setToolbarCollapsed(collapsed) {
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (!toolbar) return;
    toolbar.classList.toggle("mrg-toolbar-collapsed", collapsed);
    try {
      localStorage.setItem(TOOLBAR_COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch (_) {}
    updateToolbarToggle(document.getElementById(TOOLBAR_TOGGLE_ID), collapsed);
    if (collapsed) hideSearchPanel();
  }

  function ensureToolbar() {
    let toolbar = document.getElementById(TOOLBAR_ID);
    if (toolbar) return toolbar;

    toolbar = document.createElement("div");
    toolbar.id = TOOLBAR_ID;

    let collapsed = false;
    try {
      collapsed = localStorage.getItem(TOOLBAR_COLLAPSED_KEY) === "1";
    } catch (_) {}
    if (collapsed) toolbar.classList.add("mrg-toolbar-collapsed");

    const actions = document.createElement("div");
    actions.className = "mrg-toolbar-actions";

    const toggle = document.createElement("button");
    toggle.id = TOOLBAR_TOGGLE_ID;
    toggle.type = "button";
    updateToolbarToggle(toggle, collapsed);
    toggle.addEventListener("click", () => {
      setToolbarCollapsed(!isToolbarCollapsed());
    });

    toolbar.append(actions, toggle);
    document.body.appendChild(toolbar);
    return toolbar;
  }

  function toolbarActionsEl() {
    return ensureToolbar().querySelector(".mrg-toolbar-actions");
  }

  function removeToolbar() {
    const toolbar = document.getElementById(TOOLBAR_ID);
    if (toolbar) toolbar.remove();
    hideSearchPanel();
    clearAiHighlights();
    clearSearchHighlights();
  }

  function clearSearchHighlights() {
    for (const el of document.querySelectorAll(".mrg-search-flag, .mrg-search-flag-active")) {
      el.classList.remove("mrg-search-flag", "mrg-search-flag-active");
    }
    for (const el of document.querySelectorAll(".mrg-search-flag-badge")) {
      el.remove();
    }
    searchHits = [];
    searchHitIndex = -1;
    hideSearchNav();
  }

  function hideSearchNav() {
    const nav = document.getElementById(SEARCH_NAV_ID);
    if (nav) nav.remove();
  }

  function hideAiNav() {
    const nav = document.getElementById(AI_NAV_ID);
    if (nav) nav.remove();
  }

  function updateAiNav() {
    const nav = document.getElementById(AI_NAV_ID);
    if (!nav) return;
    const label = nav.querySelector(".mrg-ai-nav-label");
    if (label) {
      label.textContent =
        aiHits.length === 0 ? "0 / 0" : `${aiHitIndex + 1} / ${aiHits.length}`;
    }
    const prev = nav.querySelector(".mrg-ai-nav-prev");
    const next = nav.querySelector(".mrg-ai-nav-next");
    if (prev) prev.disabled = aiHits.length <= 1;
    if (next) next.disabled = aiHits.length <= 1;
  }

  function ensureAiNav() {
    let nav = document.getElementById(AI_NAV_ID);
    if (nav) return nav;

    nav = document.createElement("div");
    nav.id = AI_NAV_ID;

    const prev = document.createElement("button");
    prev.type = "button";
    prev.className = "mrg-ai-nav-prev";
    prev.title = "Previous AI callout";
    prev.textContent = "▲";
    prev.addEventListener("click", () => jumpAiHit(-1));

    const label = document.createElement("span");
    label.className = "mrg-ai-nav-label";
    label.textContent = "0 / 0";

    const next = document.createElement("button");
    next.type = "button";
    next.className = "mrg-ai-nav-next";
    next.title = "Next AI callout";
    next.textContent = "▼";
    next.addEventListener("click", () => jumpAiHit(1));

    const close = document.createElement("button");
    close.type = "button";
    close.className = "mrg-ai-nav-close";
    close.title = "Clear highlights";
    close.textContent = "✕";
    close.addEventListener("click", () => clearAiHighlights());

    nav.append(prev, label, next, close);
    document.body.appendChild(nav);
    return nav;
  }

  function pruneAiHits() {
    aiHits = aiHits.filter((h) => h.article && h.article.isConnected);
    if (aiHitIndex >= aiHits.length) aiHitIndex = aiHits.length - 1;
  }

  function jumpAiHit(delta) {
    pruneAiHits();
    if (!aiHits.length) {
      hideAiNav();
      return;
    }
    if (aiHitIndex < 0) aiHitIndex = 0;
    else aiHitIndex = (aiHitIndex + delta + aiHits.length) % aiHits.length;
    focusAiHit(aiHitIndex, true);
  }

  // FB comment / thread dialogs use their own overflow containers; plain
  // scrollIntoView often scrolls the page behind the modal instead.
  function scrollCommentIntoView(el) {
    let scroller = null;
    let p = el.parentElement;
    while (p && p !== document.body) {
      const style = getComputedStyle(p);
      const oy = style.overflowY;
      if (
        (oy === "auto" || oy === "scroll" || oy === "overlay") &&
        p.scrollHeight > p.clientHeight + 8
      ) {
        scroller = p;
        break;
      }
      p = p.parentElement;
    }

    if (scroller) {
      const er = el.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      const delta = er.top - sr.top - sr.height / 2 + er.height / 2;
      scroller.scrollBy({ top: delta, behavior: "smooth" });
      return;
    }

    try {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch (_) {
      el.scrollIntoView(true);
    }
  }

  function focusAiHit(index, announce) {
    pruneAiHits();
    if (!aiHits.length || index < 0 || index >= aiHits.length) return;

    for (const h of aiHits) h.article.classList.remove("mrg-ai-flag-active");
    aiHitIndex = index;
    const { article, author } = aiHits[index];
    article.classList.add("mrg-ai-flag-active");
    scrollCommentIntoView(article);
    updateAiNav();
    if (announce) toast(`${index + 1}/${aiHits.length}: ${author}`);
  }

  function findCommentsScroller(root) {
    const articles = findCommentArticles(root);
    const start = articles[0] || (root === document ? document.body : root);
    let p = start.parentElement;
    let best = null;
    while (p && p !== document.documentElement) {
      const oy = getComputedStyle(p).overflowY;
      if (
        (oy === "auto" || oy === "scroll" || oy === "overlay") &&
        p.scrollHeight > p.clientHeight + 8
      ) {
        best = p; // keep walking — prefer outermost scroller in the dialog
      }
      if (p === root) break;
      p = p.parentElement;
    }
    return best;
  }

  // "View more comments", "View 12 replies", etc. inside the current comments root.
  function findLoadMoreControls(root) {
    const re =
      /^(view\s+more\s+comments?|view\s+\d+\s+more\s+comments?|see\s+more\s+comments?|see\s+\d+\s+more\s+comments?|view\s+\d+\s+more|see\s+\d+\s+more|view\s+\d+\s+repl(?:y|ies)|see\s+\d+\s+more\s+repl(?:y|ies)|view\s+more\s+repl(?:y|ies)|see\s+more\s+repl(?:y|ies))$/i;
    return [
      ...root.querySelectorAll('div[role="button"], span[role="button"], a[role="link"]'),
    ].filter((el) => {
      if (!isVisible(el)) return false;
      const owner = el.closest('[role="dialog"]');
      if (root !== document && owner && owner !== root) return false;
      const t = (el.textContent || "").trim().replace(/\s+/g, " ");
      return re.test(t);
    });
  }

  // Scroll + click "view more" until FB stops loading new comments/replies.
  // Optional shouldAbort() is checked each round / between sleeps.
  async function loadAllComments(root, onProgress, shouldAbort) {
    const aborted = () => !!(shouldAbort && shouldAbort());
    const scroller = findCommentsScroller(root);
    let stableRounds = 0;
    const MAX_ROUNDS = 120;
    const STABLE_NEEDED = 4;

    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (aborted()) break;

      const before = findCommentArticles(root).length;
      if (onProgress) onProgress(before, round);

      let clicked = 0;
      for (const btn of findLoadMoreControls(root)) {
        if (aborted()) break;
        try {
          btn.click();
          clicked++;
          await sleep(280);
        } catch (_) {}
      }
      if (aborted()) break;

      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
      } else {
        const arts = findCommentArticles(root);
        if (arts.length) scrollCommentIntoView(arts[arts.length - 1]);
      }

      await sleep(550);
      if (aborted()) break;

      const after = findCommentArticles(root).length;
      if (after > before) {
        stableRounds = 0;
        continue;
      }

      // No growth yet — wait a beat (lazy load / reply expand can lag).
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
      await sleep(clicked > 0 ? 900 : 700);
      if (aborted()) break;

      const again = findCommentArticles(root).length;
      if (again > before) {
        stableRounds = 0;
      } else {
        stableRounds++;
        if (stableRounds >= STABLE_NEEDED) break;
      }
    }

    if (scroller && !aborted()) scroller.scrollTop = 0;
  }

  function flagAiCalloutArticle(article, author, hits, hitSigs) {
    const text = getCommentText(article, author);
    if (!isAiCallout(text)) return;
    const sig = `${author || ""}\0${text}`;
    article.classList.add("mrg-ai-flag");
    if (!article.querySelector(".mrg-ai-flag-badge")) {
      const badge = document.createElement("span");
      badge.className = "mrg-ai-flag-badge";
      badge.textContent = "AI/fake";
      article.prepend(badge);
    }
    if (hitSigs.has(sig)) {
      // Same comment re-rendered — refresh the live node on an existing hit.
      const existing = hits.find((h) => h.sig === sig);
      if (existing) existing.article = article;
      return;
    }
    hitSigs.add(sig);
    hits.push({ article, author: author || "Unknown", sig });
  }

  // Load every lazy comment, then highlight AI/fake callouts.
  async function onCheckAiComments(btn) {
    if (aiCheckRunning) {
      requestAiCheckAbort();
      return;
    }

    const root = commentsRoot();
    if (!findCommentArticles(root).length) {
      toast("No comments found. Open a post's comments first.", true);
      return;
    }

    clearSearchHighlights();
    clearAiHighlights();

    aiCheckRunning = true;
    aiCheckAbort = false;
    setAiCheckUiRunning(true);

    const hits = [];
    const hitSigs = new Set();
    const scanned = new WeakSet();

    const scanVisible = () => {
      for (const article of findCommentArticles(root)) {
        if (scanned.has(article)) continue;
        scanned.add(article);
        flagAiCalloutArticle(article, getAuthor(article), hits, hitSigs);
      }
    };

    let wasAborted = false;
    try {
      await loadAllComments(
        root,
        (count) => {
          if (btn) btn.textContent = `⏹ Stop (${count})`;
          scanVisible(); // catch hits before FB virtualizes them away
        },
        () => aiCheckAbort
      );
      wasAborted = aiCheckAbort;
      scanVisible();
    } finally {
      aiCheckRunning = false;
      aiCheckAbort = false;
      setAiCheckUiRunning(false);
    }

    // Refresh live node refs after scroll-to-top (FB may remount rows).
    const bySig = new Map(hits.map((h) => [h.sig, h]));
    for (const article of findCommentArticles(root)) {
      const author = getAuthor(article);
      const text = getCommentText(article, author);
      if (!isAiCallout(text)) continue;
      const sig = `${author || ""}\0${text}`;
      article.classList.add("mrg-ai-flag");
      if (!article.querySelector(".mrg-ai-flag-badge")) {
        const badge = document.createElement("span");
        badge.className = "mrg-ai-flag-badge";
        badge.textContent = "AI/fake";
        article.prepend(badge);
      }
      if (bySig.has(sig)) {
        bySig.get(sig).article = article;
      } else {
        const h = { article, author: author || "Unknown", sig };
        bySig.set(sig, h);
        hits.push(h);
        hitSigs.add(sig);
      }
    }

    const totalComments = findCommentArticles(root).length;
    const navHits = hits.filter((h) => h.article && h.article.isConnected);
    const stopped = wasAborted ? "Stopped — " : "";

    if (!hits.length) {
      toast(
        `${stopped}No AI/fake callouts in ${totalComments} comment${totalComments === 1 ? "" : "s"}.`
      );
      return;
    }

    aiHits = navHits.length ? navHits : hits;
    aiHitIndex = 0;
    ensureAiNav();
    updateAiNav();
    if (aiHits[0]?.article?.isConnected) focusAiHit(0);

    const names = [...new Set(hits.map((h) => h.author))];
    const preview = names.slice(0, 5).join(", ");
    const more = names.length > 5 ? ` +${names.length - 5} more` : "";
    toast(
      `${stopped}Found ${hits.length} AI/fake callout${hits.length === 1 ? "" : "s"} (loaded ${totalComments} comments): ${preview}${more}. Use ▲/▼ to jump.`
    );
  }

  function commentMatchesQuery(text, query) {
    if (!text || !query) return false;
    return text.toLowerCase().includes(query.toLowerCase());
  }

  function flagSearchMatchArticle(article, author, query, hits, hitSigs) {
    const text = getCommentText(article, author);
    if (!commentMatchesQuery(text, query)) return;
    const sig = `${author || ""}\0${text}`;
    article.classList.add("mrg-search-flag");
    if (!article.querySelector(".mrg-search-flag-badge")) {
      const badge = document.createElement("span");
      badge.className = "mrg-search-flag-badge";
      badge.textContent = "Match";
      article.prepend(badge);
    }
    if (hitSigs.has(sig)) {
      const existing = hits.find((h) => h.sig === sig);
      if (existing) existing.article = article;
      return;
    }
    hitSigs.add(sig);
    hits.push({ article, author: author || "Unknown", sig });
  }

  function updateSearchNav() {
    const nav = document.getElementById(SEARCH_NAV_ID);
    if (!nav) return;
    const label = nav.querySelector(".mrg-search-nav-label");
    if (label) {
      label.textContent =
        searchHits.length === 0
          ? "0 / 0"
          : `${searchHitIndex + 1} / ${searchHits.length}`;
    }
    const prev = nav.querySelector(".mrg-search-nav-prev");
    const next = nav.querySelector(".mrg-search-nav-next");
    if (prev) prev.disabled = searchHits.length <= 1;
    if (next) next.disabled = searchHits.length <= 1;
  }

  function ensureSearchNav() {
    let nav = document.getElementById(SEARCH_NAV_ID);
    if (nav) return nav;

    nav = document.createElement("div");
    nav.id = SEARCH_NAV_ID;

    const prev = document.createElement("button");
    prev.type = "button";
    prev.className = "mrg-search-nav-prev";
    prev.title = "Previous match";
    prev.textContent = "▲";
    prev.addEventListener("click", () => jumpSearchHit(-1));

    const label = document.createElement("span");
    label.className = "mrg-search-nav-label";
    label.textContent = "0 / 0";

    const next = document.createElement("button");
    next.type = "button";
    next.className = "mrg-search-nav-next";
    next.title = "Next match";
    next.textContent = "▼";
    next.addEventListener("click", () => jumpSearchHit(1));

    const close = document.createElement("button");
    close.type = "button";
    close.className = "mrg-search-nav-close";
    close.title = "Clear search highlights";
    close.textContent = "✕";
    close.addEventListener("click", () => clearSearchHighlights());

    nav.append(prev, label, next, close);
    document.body.appendChild(nav);
    return nav;
  }

  function pruneSearchHits() {
    searchHits = searchHits.filter((h) => h.article && h.article.isConnected);
    if (searchHitIndex >= searchHits.length) searchHitIndex = searchHits.length - 1;
  }

  function jumpSearchHit(delta) {
    pruneSearchHits();
    if (!searchHits.length) {
      hideSearchNav();
      return;
    }
    if (searchHitIndex < 0) searchHitIndex = 0;
    else searchHitIndex = (searchHitIndex + delta + searchHits.length) % searchHits.length;
    focusSearchHit(searchHitIndex, true);
  }

  function focusSearchHit(index, announce) {
    pruneSearchHits();
    if (!searchHits.length || index < 0 || index >= searchHits.length) return;

    for (const h of searchHits) h.article.classList.remove("mrg-search-flag-active");
    searchHitIndex = index;
    const { article, author } = searchHits[index];
    article.classList.add("mrg-search-flag-active");
    scrollCommentIntoView(article);
    updateSearchNav();
    if (announce) toast(`${index + 1}/${searchHits.length}: ${author}`);
  }

  function hideSearchPanel() {
    const panel = document.getElementById(SEARCH_PANEL_ID);
    if (panel) panel.remove();
  }

  function ensureSearchPanel() {
    let panel = document.getElementById(SEARCH_PANEL_ID);
    if (panel) return panel;

    panel = document.createElement("div");
    panel.id = SEARCH_PANEL_ID;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "mrg-search-input";
    input.placeholder = "Search comments…";
    input.value = lastSearchQuery;
    input.autocomplete = "off";

    const go = document.createElement("button");
    go.type = "button";
    go.className = "mrg-search-go";
    go.textContent = "Search";

    const close = document.createElement("button");
    close.type = "button";
    close.className = "mrg-search-panel-close";
    close.title = "Close";
    close.textContent = "✕";
    close.addEventListener("click", () => hideSearchPanel());

    const run = () => {
      if (searchRunning) {
        requestSearchAbort();
        return;
      }
      const q = (input.value || "").trim();
      if (!q) {
        toast("Enter a word or phrase to search.", true);
        input.focus();
        return;
      }
      const btn = document.getElementById(SEARCH_BTN_ID);
      onSearchComments(btn, q);
    };

    go.addEventListener("click", run);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        run();
      } else if (e.key === "Escape") {
        if (searchRunning) requestSearchAbort();
        else hideSearchPanel();
      }
    });

    panel.append(input, go, close);
    document.body.appendChild(panel);
    return panel;
  }

  function openSearchPanel() {
    if (!findCommentArticles(commentsRoot()).length) {
      toast("No comments found. Open a post's comments first.", true);
      return;
    }
    setToolbarCollapsed(false);
    const panel = ensureSearchPanel();
    const input = panel.querySelector(".mrg-search-input");
    if (input) {
      input.value = lastSearchQuery;
      input.focus();
      input.select();
    }
  }

  // Load every lazy comment, then highlight matches for a word/phrase.
  async function onSearchComments(btn, query) {
    if (searchRunning) {
      requestSearchAbort();
      return;
    }

    const q = (query || "").trim();
    if (!q) {
      toast("Enter a word or phrase to search.", true);
      return;
    }

    const root = commentsRoot();
    if (!findCommentArticles(root).length) {
      toast("No comments found. Open a post's comments first.", true);
      return;
    }

    lastSearchQuery = q;
    clearAiHighlights();
    clearSearchHighlights();

    searchRunning = true;
    searchAbort = false;
    setSearchUiRunning(true);

    const hits = [];
    const hitSigs = new Set();
    const scanned = new WeakSet();

    const scanVisible = () => {
      for (const article of findCommentArticles(root)) {
        if (scanned.has(article)) continue;
        scanned.add(article);
        flagSearchMatchArticle(article, getAuthor(article), q, hits, hitSigs);
      }
    };

    let wasAborted = false;
    try {
      await loadAllComments(
        root,
        (count) => {
          if (btn) btn.textContent = `⏹ Stop (${count})`;
          scanVisible();
        },
        () => searchAbort
      );
      wasAborted = searchAbort;
      scanVisible();
    } finally {
      searchRunning = false;
      searchAbort = false;
      setSearchUiRunning(false);
    }

    const bySig = new Map(hits.map((h) => [h.sig, h]));
    for (const article of findCommentArticles(root)) {
      const author = getAuthor(article);
      const text = getCommentText(article, author);
      if (!commentMatchesQuery(text, q)) continue;
      const sig = `${author || ""}\0${text}`;
      article.classList.add("mrg-search-flag");
      if (!article.querySelector(".mrg-search-flag-badge")) {
        const badge = document.createElement("span");
        badge.className = "mrg-search-flag-badge";
        badge.textContent = "Match";
        article.prepend(badge);
      }
      if (bySig.has(sig)) {
        bySig.get(sig).article = article;
      } else {
        const h = { article, author: author || "Unknown", sig };
        bySig.set(sig, h);
        hits.push(h);
        hitSigs.add(sig);
      }
    }

    const totalComments = findCommentArticles(root).length;
    const navHits = hits.filter((h) => h.article && h.article.isConnected);
    const stopped = wasAborted ? "Stopped — " : "";

    if (!hits.length) {
      toast(
        `${stopped}No matches for “${q}” in ${totalComments} comment${totalComments === 1 ? "" : "s"}.`
      );
      return;
    }

    searchHits = navHits.length ? navHits : hits;
    searchHitIndex = 0;
    ensureSearchNav();
    updateSearchNav();
    if (searchHits[0]?.article?.isConnected) focusSearchHit(0);

    const names = [...new Set(hits.map((h) => h.author))];
    const preview = names.slice(0, 5).join(", ");
    const more = names.length > 5 ? ` +${names.length - 5} more` : "";
    toast(
      `${stopped}Found ${hits.length} match${hits.length === 1 ? "" : "es"} for “${q}” (loaded ${totalComments} comments): ${preview}${more}. Use ▲/▼ to jump.`
    );
  }

  // Like every visible comment that isn't already liked.
  async function onLikeAllComments(btn) {
    const root = commentsRoot();
    const articles = findCommentArticles(root).slice(0, MAX_COMMENTS);
    if (!articles.length) {
      toast("No comments found. Open a post's comments first.", true);
      return;
    }

    const original = btn.textContent;
    btn.disabled = true;

    let liked = 0;
    let skipped = 0;
    for (let i = 0; i < articles.length; i++) {
      btn.textContent = `Liking… (${i + 1}/${articles.length})`;
      const article = articles[i];
      const toggle = findReactionToggle(article);
      // Skip anything already reacted to (Like, Love, Haha, …) so we never
      // change or remove an existing reaction.
      if (!toggle || isAlreadyReacted(toggle, article)) {
        skipped++;
        continue;
      }
      try {
        toggle.click();
        liked++;
        await sleep(250); // small gap so FB registers each click
      } catch (_) {
        skipped++;
      }
    }

    btn.disabled = false;
    btn.textContent = original;
    const msg =
      liked === 0 && skipped > 0
        ? `All ${skipped} comment${skipped === 1 ? "" : "s"} already liked (or had no Like control).`
        : `Liked ${liked} comment${liked === 1 ? "" : "s"}${
            skipped ? `, skipped ${skipped}` : ""
          }.`;
    // "Everything already liked" is success, not an error.
    toast(msg, liked === 0 && skipped === 0);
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

  // The composer's "Like" (thumbs-up) button — used to anchor our icon next to it.
  function findComposerLikeButton() {
    const composer = findComposer();
    if (!composer) return null;
    const cr = composer.getBoundingClientRect();
    const cands = [...document.querySelectorAll('[role="button"][aria-label]')].filter((el) => {
      if (!isVisible(el)) return false;
      if (!/\blike\b/i.test(el.getAttribute("aria-label") || "")) return false;
      const r = el.getBoundingClientRect();
      // Same row as the composer and to its right (the send-a-like control).
      return Math.abs(r.top - cr.top) < 80 && r.left >= cr.left;
    });
    return (
      cands.sort(
        (a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right
      )[0] || null
    );
  }

  function injectButton() {
    if (document.getElementById(BTN_ID)) return;
    // Messenger reply button only on the Messenger surface.
    if (!/\/messages(\/|$)/.test(location.pathname) && !/messenger\.com/.test(location.host))
      return;
    const like = findComposerLikeButton();
    if (!like) return; // wait until the composer toolbar is present

    const btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.type = "button";
    btn.textContent = "✨";
    btn.title = "Generate an AI reply based on this conversation";
    btn.addEventListener("click", () => onGenerate(btn));
    like.insertAdjacentElement("beforebegin", btn);
  }

  function injectCommentToolbar() {
    const hasComments = findCommentArticles(commentsRoot()).length > 0;
    if (!hasComments) {
      removeToolbar();
      return;
    }

    const actions = toolbarActionsEl();
    const modLog = isModerationActivityLogPage();

    // Log rows have no Reply/Like chrome — only Search + Check AI apply.
    if (modLog) {
      document.getElementById(COMMENTS_BTN_ID)?.remove();
      document.getElementById(LIKE_ALL_BTN_ID)?.remove();
    } else {
      if (!document.getElementById(COMMENTS_BTN_ID)) {
        const btn = document.createElement("button");
        btn.id = COMMENTS_BTN_ID;
        btn.type = "button";
        btn.textContent = "✨ Reply to all comments";
        btn.title = "Draft an AI reply under every visible comment, ready to review and send";
        btn.addEventListener("click", () => onGenerateComments(btn));
        actions.appendChild(btn);
      }

      if (!document.getElementById(LIKE_ALL_BTN_ID)) {
        const btn = document.createElement("button");
        btn.id = LIKE_ALL_BTN_ID;
        btn.type = "button";
        btn.textContent = "👍 Like all comments";
        btn.title = "Like every visible comment that isn't already liked";
        btn.addEventListener("click", () => onLikeAllComments(btn));
        actions.appendChild(btn);
      }
    }

    if (!document.getElementById(CHECK_AI_BTN_ID)) {
      const btn = document.createElement("button");
      btn.id = CHECK_AI_BTN_ID;
      btn.type = "button";
      btn.textContent = "🔍 Check AI comments";
      btn.title =
        "Load all comments, then highlight ones that say the post/images look AI-generated or fake";
      btn.addEventListener("click", () => {
        if (aiCheckRunning) {
          requestAiCheckAbort();
          return;
        }
        onCheckAiComments(btn);
      });
      actions.appendChild(btn);
    }

    if (!document.getElementById(SEARCH_BTN_ID)) {
      const btn = document.createElement("button");
      btn.id = SEARCH_BTN_ID;
      btn.type = "button";
      btn.textContent = "🔎 Search comments";
      btn.title = "Load all comments and search for a word or phrase";
      btn.addEventListener("click", () => {
        if (searchRunning) {
          requestSearchAbort();
          return;
        }
        openSearchPanel();
      });
      actions.appendChild(btn);
    }
  }

  // Add a small "✨ AI reply" control next to each comment's native Reply link.
  function injectPerCommentButtons() {
    if (isModerationActivityLogPage()) return;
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
    injectCommentToolbar();
    injectPerCommentButtons();
    updateChatWindowButtons();
  }

  // Facebook is a SPA; re-check periodically as the DOM changes.
  tick();
  let pending = false;
  const observer = new MutationObserver(() => {
    // FB mutates hundreds of times/sec; coalesce into one tick per frame.
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      tick();
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setInterval(tick, 2000);

  // Keep per-window buttons glued to their windows as they move/scroll.
  setInterval(repositionWindowButtons, 400);
  window.addEventListener("scroll", repositionWindowButtons, { passive: true, capture: true });
  window.addEventListener("resize", repositionWindowButtons, { passive: true });
})();
