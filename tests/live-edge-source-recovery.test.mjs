import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const slugs = ["atlas-loyalty-portal", "public-reservation", "alexa-skill", "alexa-alia"];
const source = Object.fromEntries(slugs.map(slug => [
  slug,
  readFileSync("supabase/functions/" + slug + "/index.ts", "utf8")
]));

for (const slug of slugs) {
  assert.ok(source[slug].length > 1000, slug + " deployed source must be restored");
  assert.match(source[slug], /Deno\.serve\(/, slug + " must expose its Edge Function handler");
  assert.doesNotMatch(source[slug], /service_role_[A-Za-z0-9]{20,}/, slug + " must not contain a hardcoded service-role key");
  if (slug === "alexa-skill") {
    assert.match(source[slug], /SUPABASE_PUBLIC_KEY/,
      "Alexa Skill must use its linked-user public key rather than a service-role key");
  } else {
    assert.match(source[slug], /SUPABASE_SERVICE_ROLE_KEY/,
      slug + " must read service credentials from environment");
  }
}

assert.match(source["public-reservation"], /save_restaurant_app_state/,
  "public reservation must keep revision-checked cloud persistence");
assert.match(source["public-reservation"], /bookingAt\.getTime\(\)<=Date\.now\(\)/,
  "public reservations must reject past booking times");

assert.match(source["atlas-loyalty-portal"], /auth\.getUser\(accessToken\)/,
  "loyalty profile requests must validate the bearer token");
assert.match(source["atlas-loyalty-portal"], /atlas_loyalty_accounts/,
  "loyalty customer data must be scoped through a linked account");

assert.match(source["alexa-skill"], /verifyAlexaSignature/,
  "Alexa requests must validate the cryptographic signature");
assert.match(source["alexa-alia"], /code_challenge/);
assert.match(source["alexa-alia"], /AES-GCM/,
  "Alexa refresh tokens must remain encrypted at rest");

console.log("PASS: recovered deployed Edge Function source checks");
