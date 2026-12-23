const ATLAS_ORIGIN = "https://ledavjr.github.io";

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  (async () => {
    if (sender.origin !== ATLAS_ORIGIN) {
      sendResponse({ ok: false, error: "Origine ATLAS non autorisée." });
      return;
    }
    if (message?.type === "ALIA_PING") {
      sendResponse({ ok: true, extension: "Alia Connect", version: chrome.runtime.getManifest().version });
      return;
    }
    if (message?.type !== "ALIA_READ_ACTIVE_TAB") {
      sendResponse({ ok: false, error: "Commande inconnue." });
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
      sendResponse({ ok: false, error: "Aucun onglet web actif exploitable." });
      return;
    }
    const origin = new URL(tab.url).origin;
    const permission = await chrome.permissions.contains({ origins: [origin + "/*"] });
    const { allowedOrigins = [] } = await chrome.storage.local.get("allowedOrigins");
    if (!permission || !allowedOrigins.includes(origin)) {
      sendResponse({ ok: false, error: "Ce site n’est pas autorisé. Ouvre Alia Connect depuis l’onglet fournisseur et autorise ce site." });
      return;
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({
        title: document.title || "",
        url: location.href,
        text: (document.body?.innerText || "").slice(0, 12000)
      })
    });
    sendResponse({ ok: true, page: result?.result || null });
  })().catch(error => sendResponse({ ok: false, error: error?.message || "Erreur de connexion Chrome." }));
  return true;
});
