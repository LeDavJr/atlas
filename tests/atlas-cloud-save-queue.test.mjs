import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cloud = readFileSync("js/atlas-cloud.js", "utf8");

assert.match(cloud, /function requeueFailedSave\(failedPayload,basePayload\)/);
assert.match(cloud, /pendingPayload=mergeConcurrentPayload\(basePayload\|\|\{\},pendingPayload,failed\)/,
  "newer pending snapshots must win while failed changes are requeued");
assert.match(cloud, /function scheduleSaveRetry\(delay\)/);
assert.match(cloud, /Math\.min\(Math\.max\(saveRetryDelay\*2,500\),30000\)/,
  "retry delay must use bounded backoff");

const failedSaveCatchCount = [...cloud.matchAll(/catch\(error\)\{\s*requeueFailedSave\(payload,basePayload\)/g)].length;
assert.ok(failedSaveCatchCount >= 2, "both employee PAD and Admin save failures must restore their payloads");
assert.match(cloud, /if\(lastSaveSucceeded&&pendingPayload\)return flushSave\(\)/,
  "a failed in-flight save must not immediately recurse into another request");
assert.match(cloud, /if\(previousSaved&&pendingPayload\)return flushEmployeeSave\(\)/,
  "a failed employee save must leave retry work queued for the backoff timer");
assert.match(cloud, /lastSyncedPayload=clone\(next\)/,
  "successful employee saves must advance the merge base");
assert.match(cloud, /emit\(remote,\{revision,source:"conflict"\}\);\s*emit\(pendingPayload,\{revision,source:"local-retry"\}\)/,
  "the latest local snapshot must be re-applied after a remote conflict");
assert.match(cloud, /if\(pendingPayload&&!saveTimer\)scheduleSaveRetry\(saved\?250:undefined\)/,
  "pending failed saves must be retried automatically");

console.log("PASS: Atlas cloud save queue recovery regression checks");
