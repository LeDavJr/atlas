import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { TimestampVerifier } from "npm:ask-sdk-express-adapter@2.14.0";
import forge from "npm:node-forge@1.3.1";
import { rootCertificates } from "node:tls";

const { pki } = forge as any;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_PUBLIC_KEY = "sb_publishable_eOtXEoW3qa0M0wniO_wkHg_cKiJjDPV";
const SKILL_ID = "amzn1.ask.skill.3b9ab626-097c-4106-b66d-12207d4e6e8f";
const timestampVerifier = new TimestampVerifier();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

function speech(text: string, end = false, reprompt = "") {
  const response: any = {
    version: "1.0",
    response: {
      outputSpeech: { type: "PlainText", text: String(text).slice(0, 7800) },
      shouldEndSession: end
    }
  };
  if (reprompt && !end) response.response.reprompt = { outputSpeech: { type: "PlainText", text: reprompt } };
  return json(response);
}

function getAccessToken(envelope: any) {
  return String(envelope?.context?.System?.user?.accessToken || envelope?.session?.user?.accessToken || "");
}

function getIntentText(intent: any) {
  const name = String(intent?.name || "DemandeAlia");
  const slots = intent?.slots && typeof intent.slots === "object" ? intent.slots : {};
  const values = Object.entries(slots).map(([key, value]: [string, any]) => {
    const v = String(value?.value || value?.resolutions?.resolutionsPerAuthority?.[0]?.values?.[0]?.value?.name || "").trim();
    return v ? key + ": " + v : "";
  }).filter(Boolean);
  return values.length
    ? "Intention Alexa : " + name + ". " + values.join(". ") + ". Réponds à la demande du restaurateur."
    : "Intention Alexa : " + name + ". Le restaurateur demande de traiter cette intention. Si le besoin exact manque, pose une question courte.";
}

function pemBlocks(pem: string): string[] {
  return pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
}

function pemToDer(pem: string): Uint8Array {
  const base64 = pem.replace(/-----BEGIN PUBLIC KEY-----/g, "").replace(/-----END PUBLIC KEY-----/g, "").replace(/\s/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function verifyAlexaSignature(rawBody: string, headers: Headers): Promise<void> {
  const certUrl = headers.get("signaturecertchainurl");
  const signature = headers.get("signature-256") || headers.get("signature");
  if (!certUrl || !signature) throw new Error("En-têtes de signature Alexa manquants.");

  const parsed = new URL(certUrl);
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.toLowerCase() !== "s3.amazonaws.com" ||
    !parsed.pathname.startsWith("/echo.api/") ||
    (parsed.port !== "" && parsed.port !== "443") ||
    parsed.username !== "" || parsed.password !== "" || parsed.hash !== ""
  ) throw new Error("URL du certificat de signature Alexa invalide.");

  const certResponse = await fetch(parsed.toString(), { method: "GET", redirect: "error" });
  if (!certResponse.ok) throw new Error("Impossible de récupérer le certificat de signature Alexa.");
  const pemChain = await certResponse.text();
  if (pemChain.length > 100_000) throw new Error("Chaîne de certificats trop volumineuse.");

  const blocks = pemBlocks(pemChain);
  if (blocks.length === 0) throw new Error("Aucun certificat PEM trouvé.");
  const certificates = blocks.map((block) => pki.certificateFromPem(block));
  const signingCert = certificates[0];

  const now = Date.now();
  if (now < signingCert.validity.notBefore.getTime() || now > signingCert.validity.notAfter.getTime()) {
    throw new Error("Certificat de signature Alexa expiré ou pas encore valide.");
  }

  const san = signingCert.getExtension("subjectAltName") as any;
  const hasAlexaDomain = san?.altNames?.some((entry: any) =>
    entry.type === 2 && entry.value === "echo-api.amazon.com"
  );
  if (!hasAlexaDomain) throw new Error("Le certificat ne correspond pas au domaine echo-api.amazon.com.");

  if (!Array.isArray(rootCertificates) || rootCertificates.length === 0) throw new Error("Certificats racines du runtime Node indisponibles.");
  const caStore = pki.createCaStore([]);
  let trustedRootsLoaded = 0;
  for (const rootPem of rootCertificates) {
    try {
      const rootCert = pki.certificateFromPem(rootPem);
      caStore.addCertificate(rootCert);
      trustedRootsLoaded++;
    } catch {
      // Ignore root formats unsupported by node-forge; never trust an unparsed certificate.
    }
  }
  if (trustedRootsLoaded === 0) throw new Error("Aucun certificat racine compatible disponible.");
  pki.verifyCertificateChain(caStore, certificates);

  const publicKeyPem = pki.publicKeyToPem(signingCert.publicKey);
  const publicKey = await crypto.subtle.importKey(
    "spki", pemToDer(publicKeyPem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["verify"]
  );
  const signatureBytes = Uint8Array.from(atob(signature), (character) => character.charCodeAt(0));
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", publicKey, signatureBytes, new TextEncoder().encode(rawBody)
  );
  if (!valid) throw new Error("La signature cryptographique de la requête Alexa est invalide.");
}

Deno.serve(async (req: Request) => {
  if (req.method === "GET") return json({ ok: true, service: "alexa-skill", skillId: SKILL_ID });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée." }, 405);
  if (!SUPABASE_URL) return json({ error: "Configuration Supabase indisponible." }, 503);

  try {
    const declaredLength = Number(req.headers.get("content-length") || 0);
    if (Number.isFinite(declaredLength) && declaredLength > 256_000) {
      return json({ error: "Requête vide ou trop volumineuse." }, 413);
    }
    if (!req.body) return json({ error: "Requête vide ou trop volumineuse." }, 400);
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > 256_000) {
          await reader.cancel();
          return json({ error: "Requête vide ou trop volumineuse." }, 413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (totalBytes === 0) return json({ error: "Requête vide ou trop volumineuse." }, 400);
    const bodyBytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bodyBytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const rawBody = new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes);
    await verifyAlexaSignature(rawBody, req.headers);
    await timestampVerifier.verify(rawBody);

    const envelope = JSON.parse(rawBody);
    const appId = String(envelope?.context?.System?.application?.applicationId || envelope?.session?.application?.applicationId || "");
    if (appId !== SKILL_ID) return json({ error: "Skill ID invalide." }, 400);

    const request = envelope?.request || {};
    const requestType = String(request.type || "");
    if (requestType === "LaunchRequest") {
      return speech("Bonjour, je suis Alia, l'assistante ATLAS. Que souhaitez-vous savoir ou faire dans votre restaurant ?", false, "Vous pouvez me demander le chiffre d'affaires, le stock ou les réservations.");
    }
    if (requestType === "SessionEndedRequest") return json({ version: "1.0", response: { shouldEndSession: true } });
    if (requestType !== "IntentRequest") return speech("Je n'ai pas reconnu cette demande. Pouvez-vous la reformuler ?", false, "Dites simplement ce que vous souhaitez demander à Alia.");

    const intentName = String(request?.intent?.name || "");
    if (intentName === "AMAZON.StopIntent" || intentName === "AMAZON.CancelIntent") return speech("À bientôt. Alia reste à votre disposition.", true);
    if (intentName === "AMAZON.HelpIntent") return speech("Je peux vous aider à consulter les informations de votre restaurant dans ATLAS. Demandez par exemple le chiffre d'affaires du jour ou l'état du stock.", false, "Que voulez-vous consulter ?");

    const accessToken = getAccessToken(envelope);
    if (!accessToken) return json({
      version: "1.0",
      response: {
        outputSpeech: { type: "PlainText", text: "Pour utiliser Alia, reliez d'abord votre compte ATLAS dans l'application Alexa." },
        card: { type: "LinkAccount" }, shouldEndSession: true
      }
    });

    const userMessage = getIntentText(request?.intent);
    const response = await fetch(SUPABASE_URL + "/functions/v1/atlas-intelligence", {
      method: "POST",
      headers: { "authorization": "Bearer " + accessToken, "apikey": SUPABASE_PUBLIC_KEY, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: userMessage }] })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result?.ok) return speech(String(result?.error || "Le service ATLAS est momentanément indisponible."), false, "Vous pouvez réessayer dans un instant.");

    let reply = String(result.reply || "");
    if (result.proposal) reply = (reply ? reply + " " : "") + "J'ai préparé une proposition. Pour éviter toute modification involontaire, veuillez la vérifier et la confirmer dans ATLAS.";
    if (!reply) reply = "Je n'ai pas obtenu de réponse exploitable. Pouvez-vous reformuler ?";
    return speech(reply, false, "Souhaitez-vous autre chose ?");
  } catch (error) {
    console.error("Alexa skill request rejected or failed:", error);
    return speech("Je n'ai pas pu traiter cette demande de manière sécurisée. Veuillez réessayer.", true);
  }
});