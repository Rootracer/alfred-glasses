(() => {
  "use strict";
  const API = "https://swnbmeuszifhypbmxzcu.supabase.co/functions/v1/glasses-api";
  const POLL_MS = 3000, TIMEOUT_MS = 180000, HIST_MAX = 8;
  const $ = (id) => document.getElementById(id);
  const el = { q: $("q"), a: $("a"), out: $("out"), ask: $("ask"), send: $("send"), nw: $("new"),
    hist: $("hist"), speak: $("speak"), badge: $("badge"), home: $("home"), history: $("history"),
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

  async function send() {
    const question = el.ask.value.trim();
    if (!question || busy) return;
    if (!KEY) { setAnswer("Нет ключа доступа. Откройте приложение по полной ссылке от Альфреда.", "err"); return; }
    busy = true; el.ask.value = ""; stopPoll();
    current = { id: null, question, status: "pending", at: Date.now() };
    show(current); badge("отправляю…");
    try {
      const r = await api("ask", { question });
      if (r.status === 401) { busy = false; badge(""); current.status = "error"; current.answer = "Ключ доступа не подошёл."; show(current); return; }
      if (!r.ok || !r.data.id) {
        busy = false; badge(""); current.status = "error";
        current.answer = r.status === 429 ? "Слишком много вопросов подряд, подождите минуту." : "Не удалось отправить вопрос. Проверьте связь и попробуйте ещё раз.";
        if (r.data.id) { current.id = r.data.id; saveItem(current); }
        show(current); return;
      }
      current.id = r.data.id; saveItem(current); poll(false);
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
  el.ask.addEventListener("change", send);           // glasses composer commits text -> send automatically
  el.ask.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  el.send.addEventListener("click", () => { if (el.ask.value.trim()) send(); else el.ask.focus(); });
  el.nw.addEventListener("click", () => { stopPoll(); busy = false; current = null; badge(""); el.ask.value = ""; show(null); el.ask.focus(); });
  el.hist.addEventListener("click", () => { history.pushState({ screen: "history" }, ""); renderScreen({ screen: "history" }); });
  el.back.addEventListener("click", () => history.back());
  el.speak.addEventListener("click", () => {
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(el.a.textContent); u.lang = "ru-RU"; speechSynthesis.speak(u); } catch { /* ignore */ }
  });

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
