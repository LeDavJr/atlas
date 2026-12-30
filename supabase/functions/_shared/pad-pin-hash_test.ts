import { hashPadPinWithServerPepper } from "./pad-pin-hash.ts";

Deno.test("PAD PIN hashes are server-peppered and stable for the same secret", async () => {
  const sha256PinHash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const first = await hashPadPinWithServerPepper("test-pepper", sha256PinHash);
  const second = await hashPadPinWithServerPepper("test-pepper", sha256PinHash);
  const otherPepper = await hashPadPinWithServerPepper("different-test-pepper", sha256PinHash);

  if (!/^[a-f0-9]{64}$/.test(first)) throw new Error("peppered PIN hash is not a SHA-256-sized hex value");
  if (first !== second) throw new Error("same PIN and pepper produced different hashes");
  if (first === otherPepper) throw new Error("different peppers produced the same hash");
  if (first === sha256PinHash) throw new Error("peppered PIN hash equals the legacy unkeyed hash");
});

Deno.test("PAD PIN hashing rejects missing peppers and malformed legacy hashes", async () => {
  let missingPepperRejected = false;
  let malformedHashRejected = false;
  try { await hashPadPinWithServerPepper("", "0".repeat(64)); } catch { missingPepperRejected = true; }
  try { await hashPadPinWithServerPepper("test-pepper", "1234"); } catch { malformedHashRejected = true; }
  if (!missingPepperRejected || !malformedHashRejected) throw new Error("invalid PIN hash input was accepted");
});
