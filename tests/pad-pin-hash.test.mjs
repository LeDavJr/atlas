import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const edge = readFileSync("supabase/functions/employee-pad-sync/index.ts", "utf8");
const helper = readFileSync("supabase/functions/_shared/pad-pin-hash.ts", "utf8");

assert.match(edge, /const PIN_PEPPER = Deno\.env\.get\("ATLAS_PIN_PEPPER"\) \?\? SERVICE_ROLE_KEY/);
assert.match(edge, /hashPadPinWithServerPepper\(PIN_PEPPER, legacyPinHash\)/,
  "kiosk PIN authentication must compare a server-peppered hash");
assert.match(edge, /\.in\("pin_hash", \[pinHash, legacyPinHash\]\)/,
  "legacy and peppered credentials must both be accepted during migration");
assert.match(edge, /if \(String\(credential\.pin_hash \|\| ""\) === legacyPinHash\)/,
  "legacy kiosk PIN hashes must be upgraded after successful authentication");
assert.match(edge, /hashPadPinWithServerPepper\(PIN_PEPPER, currentPinHash\)/);
assert.match(edge, /hashPadPinWithServerPepper\(PIN_PEPPER, newPinHash\)/);
assert.match(edge, /p_current_hash: storedCurrentHash/);
assert.match(edge, /p_new_hash: newPepperedHash/);
assert.match(edge, /p_pin_hash: pinHash/);
assert.match(edge, /expectedHash === pepperedPinHash \|\| expectedHash === legacyPinHash/);
assert.doesNotMatch(edge, /expectedHash === await sha256Hex\(pin\)/,
  "PIN verification must not rely only on an unkeyed SHA-256 hash");

assert.match(helper, /name: "HMAC", hash: "SHA-256"/);
assert.match(helper, /"atlas-pad-pin-v2:" \+ legacyHash/);
assert.match(helper, /if \(!secret\)/);

console.log("PASS: server-peppered PAD PIN credential checks");
