export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function createPadSessionToken(
  secret: string,
  inviteId: string,
  restaurantId: string,
  pinResetAt = "",
  now = Date.now()
): Promise<string> {
  if (!secret) throw new Error("PAD session signing secret is missing.");
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({
    version: 1,
    inviteId,
    restaurantId,
    pinResetAt: String(pinResetAt || ""),
    expiresAt: now + 12 * 60 * 60 * 1000
  })));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return payload + "." + base64UrlEncode(new Uint8Array(signature));
}

export async function verifyPadSessionToken(
  secret: string,
  token: string,
  inviteId: string,
  restaurantId: string,
  pinResetAt = "",
  now = Date.now()
): Promise<boolean> {
  if (!secret || !token || token.length > 2048) return false;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const validSignature = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(parts[1]),
      new TextEncoder().encode(parts[0])
    );
    if (!validSignature) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    return payload?.version === 1 &&
      payload?.inviteId === inviteId &&
      payload?.restaurantId === restaurantId &&
      payload?.pinResetAt === String(pinResetAt || "") &&
      Number(payload?.expiresAt) > now;
  } catch {
    return false;
  }
}


export async function createManagerSessionToken(
  secret: string,
  inviteId: string,
  restaurantId: string,
  pinResetAt: string,
  managerPinHash: string,
  now = Date.now()
): Promise<string> {
  if (!secret || !/^[a-f0-9]{64}$/i.test(managerPinHash)) throw new Error("Manager session signing inputs are invalid.");
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({
    version: 1, scope: "manager", inviteId, restaurantId,
    pinResetAt: String(pinResetAt || ""), managerPinHash: managerPinHash.toLowerCase(),
    expiresAt: now + 30 * 60 * 1000
  })));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return payload + "." + base64UrlEncode(new Uint8Array(signature));
}

export async function verifyManagerSessionToken(
  secret: string, token: string, inviteId: string, restaurantId: string,
  pinResetAt: string, managerPinHash: string, now = Date.now()
): Promise<boolean> {
  if (!secret || !token || token.length > 2048 || !/^[a-f0-9]{64}$/i.test(managerPinHash)) return false;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return false;
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!await crypto.subtle.verify("HMAC", key, base64UrlDecode(parts[1]), new TextEncoder().encode(parts[0]))) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    return payload?.version === 1 && payload?.scope === "manager" &&
      payload?.inviteId === inviteId && payload?.restaurantId === restaurantId &&
      payload?.pinResetAt === String(pinResetAt || "") &&
      payload?.managerPinHash === managerPinHash.toLowerCase() && Number(payload?.expiresAt) > now;
  } catch { return false; }
}
