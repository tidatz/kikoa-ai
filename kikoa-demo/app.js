"use strict";
const $ = (s, scope = document) => scope.querySelector(s);
const draftKey = "kikoa-studio-demo-draft-v1";
const promptField = $("#prompt");
const log = $("#chat-log");
const dialog = $("#preview-dialog");
const frame = $("#preview-frame");
const links = [...document.querySelectorAll("[data-preview]")];
const studioTitle = $("#studio-title");
let opener = null;
function saveDraft() {
  try {
    if (promptField.value) localStorage.setItem(draftKey, promptField.value);
    else localStorage.removeItem(draftKey);
  } catch {}
}
try { promptField.value = localStorage.getItem(draftKey) || ""; } catch {}
promptField.addEventListener("input", saveDraft);
const studioSections = new Set(["#studio", "#templates", "#workflow"]);
function syncStage(focus = false) {
  const hash = window.location.hash;
  const studio = studioSections.has(hash);
  document.body.classList.toggle("studio-view", studio);
  document.body.classList.toggle("landing-view", !studio);
  if (!focus) return;
  if (hash === "#studio") {
    window.scrollTo(0, 0);
    studioTitle.focus({preventScroll: true});
  } else if (hash === "#mwanzo" || !hash) {
    window.scrollTo(0, 0);
    $(".art-start").focus({preventScroll: true});
  } else if (studio) {
    $(hash).scrollIntoView();
  }
}
syncStage();
window.addEventListener("hashchange", () => syncStage(true));
const menu = $(".hero-menu");
menu.querySelectorAll("nav a").forEach(a => a.addEventListener("click", () => { menu.open = false; }));
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && menu.open && !dialog.open) {
    menu.open = false;
    $("summary",menu).focus();
  }
});
document.querySelectorAll("[data-fill]").forEach(button => {
  button.addEventListener("click", () => {
    promptField.value = button.dataset.fill;
    saveDraft();
    promptField.focus();
  });
});
function addMessage(text, type) {
  const p = document.createElement("p");
  p.className = "message " + type;
  p.textContent = text;
  log.append(p);
  while (log.children.length > 13) log.children[1].remove();
  log.scrollTop = log.scrollHeight;
  return p;
}
function chooseTemplate(text) {
  const normalized = text.toLowerCase();
  if (/mgahawa|restaurant|menu|menyu|chakula|café|cafe|coffee|hotel/i.test(normalized)) return "mgahawa";
  if (/duka|shop|store|bidhaa|katalogi|cart|kikapu|ecommerce|e-commerce/i.test(normalized)) return "duka";
  if (/miadi|booking|muda|salon|appointment|reservation|clinic|kliniki|nafasi/i.test(normalized)) return "miadi";
  return null;
}
$("#chat-form").addEventListener("submit", e => {
  e.preventDefault();
  const text = promptField.value.trim();
  if (!text) { promptField.focus(); return; }
  addMessage(text,"user");
  promptField.value = "";
  saveDraft();
  const id = chooseTemplate(text);
  document.querySelectorAll(".template-card").forEach(card => card.classList.toggle("recommended", card.dataset.template === id));
  if (id) {
    const anchor = $(".template-card.recommended [data-preview]");
    const msg = addMessage("Kwa maneno uliyotumia, anza na template ya " + anchor.dataset.preview + ". Huu ni mfano uliopo tayari, haujazalishwa na AI.", "assistant");
    const link = document.createElement("a");
    link.href = anchor.getAttribute("href");
    link.textContent = "Fungua mfano ↗";
    link.addEventListener("click", ev => previewClick(ev, anchor, link));
    msg.append(document.createElement("br"), link);
  } else {
    addMessage("Hatujatengeneza tovuti mpya kwa prompt hii. Unaweza kuangalia template tatu hapa chini, au kutaja ikiwa unahitaji mgahawa, duka au miadi.", "assistant");
  }
  log.scrollTop = log.scrollHeight;
  promptField.focus();
});
$("#clear-chat").addEventListener("click", () => {
  while(log.children.length > 1) log.lastElementChild.remove();
  document.querySelectorAll(".recommended").forEach(card => card.classList.remove("recommended"));
  promptField.value = "";
  saveDraft();
  promptField.focus();
});
function mode(phone) {
  frame.classList.toggle("phone",phone);
  $("#desktop-view").setAttribute("aria-pressed", String(!phone));
  $("#mobile-view").setAttribute("aria-pressed", String(phone));
}
function previewClick(e, anchor, trigger = anchor) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !dialog.showModal) return;
  e.preventDefault();
  opener = trigger;
  const url = anchor.href;
  const label = anchor.dataset.preview;
  $("#preview-title").textContent = label;
  $("#open-preview").href = url;
  frame.title = "Preview ya " + label;
  frame.src = url;
  mode(window.matchMedia("(max-width: 600px)").matches);
  dialog.showModal();
  $("#close-preview").focus();
}
links.forEach(a => a.addEventListener("click", e => previewClick(e, a)));
$("#desktop-view").addEventListener("click", () => mode(false));
$("#mobile-view").addEventListener("click", () => mode(true));
$("#close-preview").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", e => { if (e.target === dialog) dialog.close(); });
dialog.addEventListener("close", () => {
  frame.removeAttribute("src");
  if (opener) opener.focus();
});
