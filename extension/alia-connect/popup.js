const $ = id => document.getElementById(id);
let currentOrigin = "";
async function init() {
  $("extensionId").textContent = chrome.runtime.id;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  try {
    currentOrigin = new URL(tab.url).origin;
    $("siteTitle").textContent = tab.title || "Site actuel";
    $("siteOrigin").textContent = currentOrigin;
    const { allowedOrigins = [] } = await chrome.storage.local.get("allowedOrigins");
    const allowed = allowedOrigins.includes(currentOrigin) && await chrome.permissions.contains({ origins: [currentOrigin + "/*"] });
    $("allowSite").hidden = allowed;
    $("revokeSite").hidden = !allowed;
    $("status").textContent = allowed ? "Ce site est autorisé pour Alia." : "Ce site n’est pas encore autorisé.";
  } catch {
    $("siteOrigin").textContent = "Ouvre d’abord un site web dans cet onglet.";
    $("allowSite").disabled = true;
  }
}
$("copyId").addEventListener("click", async () => {
  await navigator.clipboard.writeText(chrome.runtime.id);
  $("status").textContent = "Identifiant copié. Colle-le dans les paramètres Chrome d’Alia.";
});
$("allowSite").addEventListener("click", async () => {
  if (!currentOrigin) return;
  const granted = await chrome.permissions.request({ origins: [currentOrigin + "/*"] });
  if (!granted) { $("status").textContent = "Autorisation refusée."; return; }
  const { allowedOrigins = [] } = await chrome.storage.local.get("allowedOrigins");
  if (!allowedOrigins.includes(currentOrigin)) allowedOrigins.push(currentOrigin);
  await chrome.storage.local.set({ allowedOrigins });
  $("allowSite").hidden = true; $("revokeSite").hidden = false;
  $("status").textContent = "Accès autorisé. Alia pourra lire le texte de cet onglet quand tu le lui demanderas.";
});
$("revokeSite").addEventListener("click", async () => {
  await chrome.permissions.remove({ origins: [currentOrigin + "/*"] });
  const { allowedOrigins = [] } = await chrome.storage.local.get("allowedOrigins");
  await chrome.storage.local.set({ allowedOrigins: allowedOrigins.filter(x => x !== currentOrigin) });
  $("allowSite").hidden = false; $("revokeSite").hidden = true;
  $("status").textContent = "Accès révoqué.";
});
init();
