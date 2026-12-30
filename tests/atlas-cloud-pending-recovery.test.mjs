import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cloud = readFileSync("js/atlas-cloud.js", "utf8");

assert.match(cloud, /PENDING_BASE_PREFIX="atlasCloudPendingBaseV1:"/);
assert.match(cloud, /PENDING_PAYLOAD_PREFIX="atlasCloudPendingPayloadV1:"/);
assert.match(cloud, /function persistPendingBase\(basePayload/);
assert.match(cloud, /function readPendingSnapshot\(\)/);
assert.match(cloud, /function restorePendingSnapshot\(snapshot,remotePayload\)/);
assert.match(cloud, /const pendingSnapshot=readPendingSnapshot\(\)/,
  "Admin and employee initialization must capture unsynced local data before loading remote state");
assert.match(cloud, /pendingPayload=clone\(merged\)/);
assert.match(cloud, /persistPendingBase\(pendingBasePayload,snapshot\.scope\)/);
assert.match(cloud, /function persistPendingPayloadForScope\(scope,payload\)/,
  "pending payloads must be retained separately when switching restaurants or signing out");
assert.match(cloud, /if\(pendingPayload\)persistPendingBase\(lastSyncedPayload\)/,
  "a newer queued snapshot must rebase on a successful in-flight save");
assert.match(cloud, /else clearPendingBase\(\)/,
  "the durable pending marker must clear only after cloud confirmation");
assert.match(cloud, /persistPendingPayloadForScope\(saveScopeKey\(\),pendingPayload\|\|localState\(\)\)/,
  "sign-out must retain unsynced local data");
assert.match(cloud, /pendingSnapshotAwaitingAuth=pendingSnapshot/,
  "employee pending data must remain protected until PIN authentication");
assert.match(cloud, /restorePendingSnapshot\(pendingSnapshotAwaitingAuth\|\|readPendingSnapshot\(\),payload\)/,
  "employee pending data must restore after successful PIN authentication");

console.log("PASS: persisted cloud pending-save recovery checks");
