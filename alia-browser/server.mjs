import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HOST = "127.0.0.1";
const PORT = Number(process.env.ALIA_BROWSER_PORT || 3210);
const TOKEN = process.env.ALIA_BROWSER_TOKEN || crypto.randomBytes(32).toString("hex");
const PROFILE = fileURLToPath(new URL("./chrome-profile/", import.meta.url));
const ALLOWED_ORIGINS = new Set(["https://ledavjr.github.io", "http://localhost:5500", "http://127.0.0.1:5500"]);
let context, page, busy = false;

console.log("\nALIA BROWSER — compagnon local");
console.log("Jeton de connexion (à conserver privé) : " + TOKEN);
console.log("Ce jeton donne accès au navigateur contrôlé par Alia. Ne le partage pas.\n");

async function ensureBrowser() {
  if (context) return;
  context = await chromium.launchPersistentContext(PROFILE, {
    channel: "chrome",
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ["--start-maximized"]
  });
  page = context.pages()[0] || await context.newPage();
  context.on("page", p => { page = p; });
}
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}
function safeUrl(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch { throw new Error("Adresse Web invalide."); }
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Seules les adresses HTTP et HTTPS sont autorisées.");
  const host = u.hostname.toLowerCase();
  const privateIp = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host);
  if (["localhost", "::1"].includes(host) || host.endsWith(".local") || privateIp) throw new Error("Accès aux services locaux ou réseaux privés interdit.");
  return u.href;
}
const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Alia-Token");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true, service: "alia-browser", browser: !!context });
  if (req.method !== "POST" || req.url !== "/action") return send(res, 404, { ok: false, error: "Route inconnue." });
  if (!ALLOWED_ORIGINS.has(origin)) return send(res, 403, { ok: false, error: "Origine non autorisée." });
  const supplied = Buffer.from(String(req.headers["x-alia-token"] || ""));
  const expected = Buffer.from(TOKEN);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return send(res, 401, { ok: false, error: "Jeton Alia invalide." });
  if (busy) return send(res, 409, { ok: false, error: "Le navigateur traite déjà une demande." });
  busy = true;
  try {
    let raw = "";
    for await (const chunk of req) { raw += chunk; if (raw.length > 20000) throw new Error("Demande trop volumineuse."); }
    const input = JSON.parse(raw || "{}");
    await ensureBrowser();
    const action = String(input.action || "");
    let result;
    if (action === "navigate") {
      const url = safeUrl(input.url);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      result = { url: page.url(), title: await page.title(), text: (await page.locator("body").innerText({ timeout: 10000 })).slice(0, 12000) };
    } else if (action === "read") {
      result = { url: page.url(), title: await page.title(), text: (await page.locator("body").innerText({ timeout: 10000 })).slice(0, 12000) };
    } else if (action === "click") {
      const target = String(input.target || "").trim().slice(0, 200);
      if (!target) throw new Error("Cible de clic manquante.");
      const normalizedTarget = target.toLocaleLowerCase("fr-FR");
      if (/\b(acheter|commander|passer commande|valider la commande|payer|paiement|checkout|place order|submit|soumettre|confirmer l'achat)\b/i.test(normalizedTarget)) {
        throw new Error("Action bloquée : Alia peut préparer le panier, mais ne peut pas valider une commande ni effectuer un paiement.");
      }
      const cartAction = /\b(ajouter au panier|ajout(er)? au panier|add to cart|add to basket)\b/i.test(normalizedTarget);
      if (cartAction && !/^https:\/\//i.test(page.url())) throw new Error("L'ajout au panier est autorisé uniquement sur une page HTTPS.");
      if (cartAction) {
        // Extraire le produit du contexte fourni par Alia, puis cibler sa carte.
        const productMatch = target.match(/(?:résultats|results)\\s*[«"“]([\\s\\S]*?)[»"”]/i);
        const productTitle = productMatch?.[1]?.trim().replace(/\\s+/g, " ");
        let cartButton = null;
        const addToCartName = /ajouter au panier|add to cart|add to basket/i;
        if (productTitle) {
          const searchCards = page.locator('[data-component-type="s-search-result"], .s-result-item');
          const needle = productTitle.slice(0, Math.min(48, productTitle.length)).toLocaleLowerCase("fr-FR");
          const cardCount = await searchCards.count();
          let matchingCards = [];
          for (let i = 0; i < Math.min(cardCount, 60); i++) {
            const card = searchCards.nth(i);
            const cardText = (await card.innerText().catch(() => "")).replace(/\\s+/g, " ").toLocaleLowerCase("fr-FR");
            if (needle.length >= 12 && cardText.includes(needle)) matchingCards.push(card);
          }
          if (matchingCards.length === 1) {
            const card = matchingCards[0];
            const roleButton = card.getByRole("button", { name: addToCartName }).first();
            if (await roleButton.count()) cartButton = roleButton;
            if (!cartButton) {
              const inputButton = card.locator('input[type="submit"], input[type="button"], button').filter({ has: page.locator("text=Ajouter au panier") }).first();
              if (await inputButton.count()) cartButton = inputButton;
            }
          }
        }
        if (!cartButton) {
          const candidates = page.getByRole("button", { name: addToCartName });
          const count = await candidates.count();
          if (count === 1) cartButton = candidates.first();
          else if (count > 1) throw new Error("Plusieurs boutons « Ajouter au panier » sont visibles. Alia doit ouvrir la fiche exacte du produit avant de cliquer.");
        }
        if (!cartButton) throw new Error("Je n’ai pas identifié un bouton unique pour le produit demandé. Ouvre sa fiche produit, puis demande à Alia de l’ajouter au panier.");
        await cartButton.click({ timeout: 20000 });
      } else {
        const button = page.getByRole("button", { name: target, exact: false }).first();
        if (await button.count()) {
          await button.click({ timeout: 15000 });
        } else {
          await page.getByText(target, { exact: false }).first().click({ timeout: 15000 });
        }
      }
      await page.waitForTimeout(1200);
      result = { url: page.url(), title: await page.title(), text: (await page.locator("body").innerText()).slice(0, 8000) };
    } else if (action === "fill") {
      const selector = String(input.selector || "").slice(0, 300);
      const value = String(input.value || "").slice(0, 2000);
      if (!selector) throw new Error("Sélecteur du champ manquant.");
      await page.locator(selector).first().fill(value, { timeout: 10000 });
      result = { url: page.url(), title: await page.title(), message: "Champ rempli. Le formulaire n'a pas été envoyé." };
    } else {
      throw new Error("Action non autorisée. Actions disponibles : navigate, read, click, fill.");
    }
    send(res, 200, { ok: true, result });
  } catch (error) {
    send(res, 400, { ok: false, error: error.message || "Erreur navigateur." });
  } finally { busy = false; }
});
server.listen(PORT, HOST, () => {
  console.log("Compagnon actif sur http://" + HOST + ":" + PORT);
  console.log("Ouvre ATLAS Admin dans Chrome, puis demande à Alia de naviguer.");
  console.log("Connecte-toi aux sites dans la fenêtre Chrome Alia qui vient de s'ouvrir.");
});
process.on("SIGINT", async () => { if (context) await context.close(); server.close(() => process.exit(0)); });
