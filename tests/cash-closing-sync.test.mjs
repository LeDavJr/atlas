import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cash = readFileSync("js/cash-closing.js", "utf8");

assert.match(cash, /return window\.AtlasCloud\.flush\(\)/, "cash save must expose the cloud flush result");
assert.match(cash, /const synced=await save\(p\);if\(synced!==true\)/,
  "cash closure must require a confirmed cloud save");
assert.match(cash, /if\(synced!==true\)\{close\(\);render\(\);alert\("La clôture n’est pas encore confirmée par le cloud/,
  "an unconfirmed closure must not generate a final report");
assert.ok(
  cash.indexOf("if(synced!==true){close();render();alert(") < cash.indexOf("lastReport=record;close();render();reportDialog(record)"),
  "the final closure report must be shown only after cloud confirmation"
);
assert.match(cash, /const synced=await save\(n\);if\(synced!==true\)/,
  "cash settings must report a failed cloud confirmation");
assert.match(cash, /save\(p\)\.then\(saved=>\{if\(saved!==true\)console\.warn/,
  "automatic cash-cycle initialization must detect failed cloud saves");

console.log("PASS: cash closure requires confirmed cloud synchronization");
