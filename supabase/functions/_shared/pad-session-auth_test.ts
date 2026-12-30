import { base64UrlDecode, base64UrlEncode, createPadSessionToken, verifyPadSessionToken } from "./pad-session-auth.ts";

Deno.test("PAD session token round-trips base64url bytes", () => {
  const input = new Uint8Array([0xfb, 0xff, 0x00, 0x41]);
  const encoded = base64UrlEncode(input);
  const decoded = base64UrlDecode(encoded);
  if (encoded.includes("+") || encoded.includes("/") || encoded.includes("=")) {
    throw new Error("base64url output contains non-url-safe characters");
  }
  if (decoded.length !== input.length || decoded.some((value, index) => value !== input[index])) {
    throw new Error("base64url round-trip changed the bytes");
  }
});

Deno.test("PAD session token is valid only for its employee, restaurant, and lifetime", async () => {
  const secret = "test-only-signing-secret-not-used-in-production";
  const inviteId = "employee_invite_1234567890";
  const restaurantId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const now = 1_800_000_000_000;
  const resetGeneration = "reset-v1";
  const token = await createPadSessionToken(secret, inviteId, restaurantId, resetGeneration, now);

  if (!await verifyPadSessionToken(secret, token, inviteId, restaurantId, resetGeneration, now + 1000)) {
    throw new Error("valid PAD session token was rejected");
  }
  if (await verifyPadSessionToken(secret, token, inviteId, restaurantId, "after-admin-reset", now + 1000)) {
    throw new Error("token remained valid after an administrator PIN reset");
  }
  if (await verifyPadSessionToken(secret, token, "another_employee_123456", restaurantId, resetGeneration, now + 1000)) {
    throw new Error("token was accepted for another employee");
  }
  if (await verifyPadSessionToken(secret, token, inviteId, "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", resetGeneration, now + 1000)) {
    throw new Error("token was accepted for another restaurant");
  }
  if (await verifyPadSessionToken(secret, token, inviteId, restaurantId, resetGeneration, now + 12 * 60 * 60 * 1000 + 1)) {
    throw new Error("expired token was accepted");
  }
  const [encodedPayload, encodedSignature] = token.split(".");
  const tamperedSignature = (encodedSignature.startsWith("a") ? "b" : "a") + encodedSignature.slice(1);
  const tampered = encodedPayload + "." + tamperedSignature;
  if (await verifyPadSessionToken(secret, tampered, inviteId, restaurantId, resetGeneration, now + 1000)) {
    throw new Error("tampered token was accepted");
  }
  if (await verifyPadSessionToken(secret + "-wrong", token, inviteId, restaurantId, resetGeneration, now + 1000)) {
    throw new Error("token was accepted with the wrong signing secret");
  }

  const managerToken = await createPadSessionToken(secret, inviteId, restaurantId, "manager:manager-pin-hash", now, 30 * 60 * 1000);
  if (!await verifyPadSessionToken(secret, managerToken, inviteId, restaurantId, "manager:manager-pin-hash", now + 1000)) {
    throw new Error("valid manager session token was rejected");
  }
  if (await verifyPadSessionToken(secret, managerToken, inviteId, restaurantId, "manager:manager-pin-hash", now + 30 * 60 * 1000 + 1)) {
    throw new Error("manager session token exceeded its 30-minute lifetime");
  }
});
