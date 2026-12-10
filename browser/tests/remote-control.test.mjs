// The bridge never hands a remote-controlled release browser your runtime (L-6).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isolatedRuntime, remoteControlOn } from "../overlay/lima/LimaRemoteControl.sys.mjs";

const home = "/Users/you";
const key = "/var/folders/xy/T/tmp1/key";

test("Marionette counts as soon as it is enabled, before it listens", () => {
  assert.equal(remoteControlOn({ marionette: { enabled: true, running: false } }), true);
  assert.equal(remoteControlOn({ agent: { enabled: true } }), true);
  assert.equal(remoteControlOn({ marionette: { running: true } }), true);
  assert.equal(remoteControlOn({ env: { MOZ_MARIONETTE: "1" } }), true);
  assert.equal(remoteControlOn({ marionette: {}, agent: {}, env: { MOZ_MARIONETTE: "" } }), false);
});

test("only a runtime with its own data folder and key file is isolated", () => {
  assert.equal(isolatedRuntime({ dataDir: "/var/folders/xy/T/tmp1/runtime", keyFile: key, home }), true);
  assert.equal(isolatedRuntime({ dataDir: "", keyFile: key, home }), false);
  assert.equal(isolatedRuntime({ dataDir: "/var/folders/xy/T/tmp1/runtime", keyFile: "", home }), false);
  assert.equal(isolatedRuntime({ dataDir: "runtime", keyFile: key, home }), false);
  assert.equal(isolatedRuntime({ dataDir: `${home}/Library/Application Support/Lima Browser/Runtime`, keyFile: key, home }), false);
  assert.equal(isolatedRuntime({ dataDir: `/tmp/..${home}/Library/Application Support/Lima Browser/./Runtime`, keyFile: key, home }), false);
  assert.equal(isolatedRuntime({ dataDir: home, keyFile: key, home }), false);
  assert.equal(isolatedRuntime({ dataDir: "/tmp/x", keyFile: `${home}/Library/Application Support/Lima Browser/Runtime/device-key`, home }), false);
  // Symlinks are resolved by the caller's canonical().
  const canonical = path => path.replace("/tmp/link", `${home}/Library/Application Support/Lima Browser/Runtime`);
  assert.equal(isolatedRuntime({ dataDir: "/tmp/link", keyFile: key, home, canonical }), false);
});

test("the bridge checks remote control on every request, not just at start", () => {
  const bridge = readFileSync(new URL("../overlay/lima/LimaBridge.sys.mjs", import.meta.url), "utf8");
  const request = bridge.slice(bridge.indexOf("async request("), bridge.indexOf("onEvent("));
  assert.match(request, /LimaRemoteControl\.refusal\(\)[\s\S]*#proc\.kill\(\)[\s\S]*#ensureStarted\(\)/);
  assert.doesNotMatch(bridge, /Services\.marionette/);
  const guard = readFileSync(new URL("../overlay/lima/LimaRemoteControl.sys.mjs", import.meta.url), "utf8");
  assert.match(guard, /read\(marionette, "enabled"\)/);
  assert.match(guard, /read\(agent, "enabled"\)/);
});
