import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html=readFileSync("client.html","utf8");
const client=readFileSync("js/client-loyalty.js","utf8");
const edge=readFileSync("supabase/functions/atlas-loyalty-portal/index.ts","utf8");

assert.match(html,/<input name="consent_loyalty" type="checkbox" required/,
  "loyalty program consent must be an explicit required checkbox");
assert.match(html,/marketing" type="checkbox"[^>]*>J'accepte séparément/,
  "marketing consent must remain separate and optional");
assert.match(client,/consent_loyalty:values\.consent_loyalty==="on"/,
  "client must send the explicit loyalty consent value");
assert.match(edge,/body\.consent_loyalty !== true/,
  "server must reject registrations without explicit consent");
assert.match(edge,/consent_loyalty: body\.consent_loyalty === true/,
  "server must persist the actual consent value, not hardcode true");
assert.doesNotMatch(edge,/consent_loyalty: true/,
  "registration must never silently set loyalty consent to true");

console.log("PASS: explicit loyalty consent regression checks");
