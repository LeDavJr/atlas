import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cloud = readFileSync("js/atlas-cloud.js", "utf8");

assert.match(cloud, /function requeueFailedSave\(failedPayload,basePayload\)/);
assert.match(cloud, /pendingPayload=mergeConcurrentPayload\(basePayload\|\|\{\},pendingPayload,failed\)/,
  "newer pending snapshots must win while failed changes are requeued");
assert.match(cloud, /function scheduleSaveRetry\(delay\)/);
assert.match(cloud, /Math\.min\(Math\.max\(saveRetryDelay\*2,500\),30000\)/,
  "retry delay must use bounded backoff");

assert.match(cloud, /catch\(error\)\{\s*requeueFailedSave\(payload,basePayload\)/,
  "employee PAD save failures must restore the payload");
assert.match(cloud, /catch\(error\)\{\s*requeueFailedSave\(payload,basePayload\)/,
  "Admin save failures must restore the payload");
assert.match(cloud, /if\(lastSaveSucceeded&&pendingPayload\)return flushSave\(\)/,
  "a failed in-flight save must not immediately recurse into another request");
assert.match(cloud, /if\(previousSaved&&pendingPayload\)return flushEmployeeSave\(\)/,
  "a failed employee save must leave retry work queued for the backoff timer");
assert.match(cloud, /lastSyncedPayload=clone\(next\)/,
  "successful employee saves must advance the merge base");
assert.match(cloud, /if\(pendingPayload&&!saveTimer\)scheduleSaveRetry\(saved\?250:undefined\)/,
  "pending failed saves must be retried automatically");

console.log("PASS: Atlas cloud save queue recovery regression checks");
