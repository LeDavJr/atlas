export async function hashPadPinWithServerPepper(secret: string, legacySha256Hash: string): Promise<string> {
  const legacyHash = String(legacySha256Hash || "").toLowerCase();
  if (!secret) throw new Error("PAD PIN pepper is not configured.");
  if (!/^[a-f0-9]{64}$/.test(legacyHash)) throw new Error("Invalid PAD PIN hash input.");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode("atlas-pad-pin-v2:" + legacyHash)
  );
  return Array.from(new Uint8Array(signature)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}
