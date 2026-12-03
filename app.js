(() => {
  "use strict";
  const API = "https://swnbmeuszifhypbmxzcu.supabase.co/functions/v1/glasses-api";
  const POLL_MS = 3000, TIMEOUT_MS = 180000, HIST_MAX = 8;
  const $ = (id) => document.getElementById(id);
  const el = { q: $("q"), a: $("a"), out: $("out"), ask: $("ask"), send: $("send"), nw: $("new"),
    hist: $("hist"), speak: $("speak"), mic: $("mic"), badge: $("badge"), home: $("home"), history: $("history"),
    list: $("list"), back: $("back") };

  // ---- storage (can fail; handle gracefully) ----
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  };

  // ---- access token from ?k=..., then remove it from the visible URL ----
  const params = new URLSearchParams(location.search);
  if (params.get("k")) { store.set("alfred_k", params.get("k")); }
  const KEY = params.get("k") || store.get("alfred_k", "");

  let busy = false, pollTimer = null, current = null; // current = {id, question, answer, status, at}

  function setAnswer(text, cls) {
    el.a.className = "a" + (cls ? " " + cls : "");
    el.a.textContent = text;
  }
  function show(item) {
    el.q.textContent = item && item.question ? "❓ " + item.question : "";
    if (!item) { setAnswer("Нажмите на поле ниже и задайте вопрос голосом.", "muted"); return; }
    if (item.status === "pending") { el.a.className = "a muted"; el.a.innerHTML = '<span class="dots">Альфред думает</span>'; }
    else if (item.status === "answered") setAnswer(item.answer || "(пустой ответ)");
    else if (item.status === "timeout") setAnswer("Ответ не пришёл за 3 минуты. Попробуйте ещё раз или посмотрите позже в «Истории».", "err");
    else setAnswer(item.answer || "Не получилось получить ответ.", "err");
    el.out.scrollTop = 0;
    el.speak.hidden = !(window.speechSynthesis && item.status === "answered" && item.answer);
  }

  // ---- history ----
  function hist() { return store.get("alfred_hist", []); }
  function saveItem(item) {
    const h = hist().filter((x) => x.id !== item.id);
    h.unshift({ id: item.id, question: item.question, answer: item.answer || "", status: item.status, at: item.at });
    store.set("alfred_hist", h.slice(0, HIST_MAX));
  }
  function renderHistory() {
    const h = hist();
    el.list.innerHTML = "";
    if (!h.length) { const li = document.createElement("li"); li.textContent = "Пока пусто."; el.list.appendChild(li); return; }
    h.forEach((x) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button"; b.className = "item";
      b.textContent = x.question;
      const s = document.createElement("small");
      s.textContent = x.status === "answered" ? (x.answer || "").slice(0, 90) + ((x.answer || "").length > 90 ? "…" : "")
        : x.status === "pending" ? "ждём ответ…" : "нет ответа";
      b.appendChild(s);
      b.addEventListener("click", () => { history.back(); openItem(x); });
      li.appendChild(b); el.list.appendChild(li);
    });
  }
  function openItem(x) {
    stopPoll(); current = x; show(x);
    if (x.status === "pending" || x.status === "timeout") { busy = x.status === "pending"; poll(true); }
  }

  // ---- screens + Back (browser history) ----
  function renderScreen(state) {
    const s = (state && state.screen) || "home";
    el.home.hidden = s !== "home"; el.history.hidden = s !== "history";
    if (s === "history") { renderHistory(); (el.list.querySelector("button") || el.back).focus(); }
  }
  history.replaceState({ screen: "home" }, "", location.pathname);
  window.addEventListener("popstate", (e) => renderScreen(e.state));

  // ---- API ----
  async function api(route, body) {
    const r = await fetch(API + "/" + route, { method: "POST", headers: { "content-type": "application/json", "x-glasses-key": KEY },
      body: JSON.stringify(body) });
    let data = {}; try { data = await r.json(); } catch { /* ignore */ }
    return { ok: r.ok, status: r.status, data };
  }

  function badge(t) { el.badge.textContent = t || ""; }
  function stopPoll() { if (pollTimer) clearTimeout(pollTimer); pollTimer = null; }

  async function send(text, source) {
    const question = (typeof text === "string" ? text : el.ask.value).trim();
    if (!question || busy) return false;
    if (!KEY) { setAnswer("Нет ключа доступа. Откройте приложение по полной ссылке от Альфреда.", "err"); return; }
    busy = true; el.ask.value = ""; stopPoll();
    current = { id: null, question, status: "pending", at: Date.now() };
    show(current); badge("отправляю…");
    try {
      const r = await api("ask", { question, source: source || "dictation" });
      if (r.status === 401) { busy = false; badge(""); current.status = "error"; current.answer = "Ключ доступа не подошёл."; show(current); return; }
      if (!r.ok || !r.data.id) {
        busy = false; badge(""); current.status = "error";
        current.answer = r.status === 429 ? "Слишком много вопросов подряд, подождите минуту." : "Не удалось отправить вопрос. Проверьте связь и попробуйте ещё раз.";
        if (r.data.id) { current.id = r.data.id; saveItem(current); }
        show(current); return;
      }
      current.id = r.data.id; saveItem(current); poll(false); return true;
    } catch {
      busy = false; badge(""); current.status = "error"; current.answer = "Нет связи с сервером. Попробуйте ещё раз."; show(current);
    }
  }

  async function poll(resumed) {
    const item = current; if (!item || !item.id) return;
    const waited = Date.now() - item.at;
    if (waited > TIMEOUT_MS && !resumed) {
      busy = false; badge(""); item.status = "timeout"; saveItem(item); show(item); return;
    }
    badge(Math.round(waited / 1000) + " с");
    try {
      const r = await api("status", { id: item.id });
      if (current !== item) return;
      if (r.ok && r.data.status && r.data.status !== "pending") {
        busy = false; badge("");
        item.status = r.data.status === "answered" ? "answered" : "error";
        item.answer = r.data.answer || ""; saveItem(item); show(item); return;
      }
      if (resumed && item.status === "timeout") { badge(""); return; } // one check for old timed-out items
    } catch { /* keep polling */ }
    if (current === item) pollTimer = setTimeout(() => poll(false), POLL_MS);
  }

  // ---- events ----
  el.ask.addEventListener("change", () => send());           // glasses composer commits text -> send automatically
  el.ask.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  el.send.addEventListener("click", () => { if (el.ask.value.trim()) send(); else el.ask.focus(); });
  el.nw.addEventListener("click", () => { stopPoll(); busy = false; current = null; badge(""); el.ask.value = ""; show(null); el.ask.focus(); });
  el.hist.addEventListener("click", () => { history.pushState({ screen: "history" }, ""); renderScreen({ screen: "history" }); });
  el.back.addEventListener("click", () => history.back());
  el.speak.addEventListener("click", () => {
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(el.a.textContent); u.lang = "ru-RU"; speechSynthesis.speak(u); } catch { /* ignore */ }
  });


  // ---- voice input outside the glasses (phone / desktop browser): Web Speech API, ru-RU / en-US ----
  // Glasses web apps have no microphone access, and navigator.install exists only in the glasses runtime.
  const onGlasses = typeof navigator.install !== "undefined";
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR && !onGlasses) {
    let lang = store.get("alfred_lang", "ru-RU"), rec = null;
    const label = () => { el.mic.textContent = "🎤 " + (lang === "ru-RU" ? "RU" : "EN"); };
    el.mic.hidden = false; label();
    let pressTimer = null;
    el.mic.addEventListener("click", () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = lang; rec.interimResults = true; rec.maxAlternatives = 1; rec.continuous = false;
      let finalText = "";
      rec.onresult = (e) => { let t = ""; for (const r of e.results) { t += r[0].transcript; if (r.isFinal) finalText = t; } el.ask.value = t; };
      rec.onerror = (e) => { setAnswer(e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture"
        ? "Нет доступа к микрофону. Разрешите его для этой страницы." : "Не удалось распознать речь (" + e.error + ").", "err"); };
      rec.onend = () => { rec = null; el.mic.textContent = "🎤 " + (lang === "ru-RU" ? "RU" : "EN"); const t = (finalText || el.ask.value).trim(); if (t) send(t, "voice"); };
      el.mic.textContent = "● слушаю"; try { rec.start(); } catch { rec = null; label(); }
    });
    // long-press / right-click toggles RU <-> EN
    const toggle = () => { lang = lang === "ru-RU" ? "en-US" : "ru-RU"; store.set("alfred_lang", lang); label(); };
    el.mic.addEventListener("contextmenu", (e) => { e.preventDefault(); toggle(); });
    el.mic.addEventListener("pointerdown", () => { pressTimer = setTimeout(toggle, 700); });
    ["pointerup", "pointerleave", "pointercancel"].forEach((n) => el.mic.addEventListener(n, () => clearTimeout(pressTimer)));
  }

  // ---- WebMCP: lets Meta AI (which understands Russian speech) hand the question to Alfred ----
  async function registerTools() {
    if (!document.modelContext || !document.modelContext.registerTool) return;
    try {
      await document.modelContext.registerTool({
        name: "ask_alfred",
        description: "Send the user's question to Alfred, the user's personal assistant, and show Alfred's answer on screen. " +
          "Use this for ANY question or request the user speaks while this app is open. Pass the question verbatim, in the language the user spoke (usually Russian).",
        inputSchema: { type: "object", properties: { question: { type: "string", description: "The user's question, verbatim, in their language." } }, required: ["question"] },
        async execute(input, { signal } = {}) {
          const q = String((input && input.question) || "").trim();
          if (!q) return { error: "empty", message: "Вопрос пустой.", next_action: "Ask the user to repeat the question." };
          if (busy) return { error: "busy", message: "Альфред ещё отвечает на предыдущий вопрос.", next_action: "Tell the user to wait a moment." };
          const ok = await send(q, "voice");
          if (!ok) return { error: "send_failed", message: "Не удалось отправить вопрос Альфреду.", next_action: "Tell the user it failed." };
          const item = current, t0 = Date.now();
          while (Date.now() - t0 < 6500 && !(signal && signal.aborted)) {
            if (item.status === "answered") return { answered: true, answer: item.answer, next_action: "Read the answer aloud briefly; it is also on screen." };
            if (item.status === "error") break;
            await new Promise((r) => setTimeout(r, 400));
          }
          return { sent: true, message: "Вопрос отправлен Альфреду, ответ появится на экране очков примерно через минуту.",
            next_action: "Say only that the question was sent and the answer will appear on the screen. Do not answer the question yourself." };
        },
      });
    } catch (e) { /* WebMCP unavailable: the text field still works */ }
  }
  registerTools();

  // ---- start ----
  if (!KEY) { show(null); setAnswer("Нет ключа доступа. Откройте приложение по полной ссылке от Альфреда.", "err"); }
  else {
    const last = hist()[0];
    if (last && last.status === "pending" && Date.now() - last.at < TIMEOUT_MS) { current = last; busy = true; show(last); poll(false); }
    else if (last) { current = last; show(last); }
    else show(null);
  }
  el.ask.focus();
})();
