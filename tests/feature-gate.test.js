import { test } from "node:test";
import assert from "node:assert/strict";
import { setFeatureProvider, featureAllowed } from "../sheet/feature-gate.js";

test("feature-gate: chua biet quyen / loi -> cho chay; co quyen thi theo goi; tab dot 2 chi khoa khi server quan key", () => {
  setFeatureProvider(null);
  assert.equal(featureAllowed("channel-nurture"), true, "chua dat provider");
  setFeatureProvider(() => { throw new Error("x"); });
  assert.equal(featureAllowed("channel-nurture"), true, "provider loi");
  setFeatureProvider(() => ({ enforced: false, appFeatures: [] }));
  assert.equal(featureAllowed("trend-research"), true, "chua dang nhap / server cu");

  let p = { enforced: true, appFeatures: ["app:render"], knownKeys: null };
  setFeatureProvider(() => p);
  assert.equal(featureAllowed("trend-research"), false, "tab dot 1 khong duoc cap");
  assert.equal(featureAllowed("render"), true);
  assert.equal(featureAllowed("channel-nurture"), true, "server cu khong quan key dot 2");
  p = { enforced: true, appFeatures: ["app:render"], knownKeys: ["app:channel-nurture", "app:profiles", "app:onboard"] };
  assert.equal(featureAllowed("channel-nurture"), false);
  assert.equal(featureAllowed("profiles"), false);
  p = { ...p, appFeatures: ["app:channel-nurture"] };
  assert.equal(featureAllowed("channel-nurture"), true, "doc quyen moi nhat moi lan hoi");
  setFeatureProvider(null);
});
