// No Keychain anywhere (docs/architecture/secrets.md): no Lima code reads or
// writes the macOS Keychain or can make macOS ask about it, except the
// one-time move of what earlier versions kept there. And only Lima's unlock
// card asks for Touch ID (macOS's own sheet only as its fallback).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");

function files(folder, extensions, skip = []) {
  const out = [];
  const walk = path => {
    for (const name of readdirSync(new URL(path, root))) {
      const child = `${path}/${name}`;
      if (skip.some(prefix => child.startsWith(prefix))) continue;
      if (statSync(new URL(child, root)).isDirectory()) walk(child);
      else if (extensions.some(extension => name.endsWith(extension))) out.push(child);
    }
  };
  walk(folder);
  return out;
}

const KEYCHAIN = /\bSecItem[A-Za-z]*\b|\bSecKeychain[A-Za-z]*\b|\bkSecClass[A-Za-z]*\b|\bkSecAttrService\b|\bkSecAttrAccessGroup\b|\bkSecMatch[A-Za-z]*\b|(find|add|delete)-(generic|internet)-password|\/usr\/bin\/security\b|\bSecTrustSettings[A-Za-z]*\b/;
/** The one-time move out of the Keychain, and release signing at build time. */
const ALLOWED = [
  "native/Sources/LimaStorage/KeychainMigration.swift",
  "native/Sources/LimaStorage/KeyProvider.swift",
  "native/Tests/",
  "browser/scripts/release/",
  "browser/scripts/lima_codesign.py",
];

const stripComment = line => line.replace(/\/\/.*$/, "").replace(/^\s*#.*$/, "");

test("no Lima code calls the Keychain outside the one-time move", () => {
  const scanned = [
    ...files("native/Sources", [".swift"]),
    ...files("native/Extensions", [".swift"]),
    ...files("browser/overlay", [".mjs", ".js", ".cfg"], ["browser/overlay/lima/ui/bundle.js", "browser/overlay/lima/ui/icons.js"]),
    ...files("browser/launcher", [".swift", ".m", ".c", ".sh", ".py"]),
    ...files("browser/scripts", [".py", ".sh"]),
  ];
  assert.ok(scanned.length > 100, "the scan found Lima's code");
  const found = [];
  for (const path of scanned) {
    if (ALLOWED.some(allowed => path.startsWith(allowed))) continue;
    read(path).split("\n").forEach((line, index) => {
      if (KEYCHAIN.test(stripComment(line))) found.push(`${path}:${index + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(found, [], "Keychain use outside the one-time move");
});

test("Firefox's Keychain paths are off or replaced", () => {
  const cfg = read("browser/overlay/lima.cfg");
  // Client certificates sign with Keychain keys, and macOS asks.
  assert.match(cfg, /lockPref\("security\.osclientcerts\.autoload", false\)/);
  // The Mac's certificate authorities only when you turn them on.
  assert.match(cfg, /defaultPref\("security\.enterprise_roots\.enabled", false\)/);
  assert.match(cfg, /lockPref\("security\.certerrors\.mitm\.auto_enable_enterprise_roots", false\)/);
  // Firefox's OSKeyStore (card numbers, backups, password reauth) would keep
  // its secret in the Keychain: Lima's replacement is registered at startup.
  const startup = read("browser/overlay/lima/LimaStartup.sys.mjs");
  assert.match(startup, /LimaKeyStore\.sys\.mjs"\)\.registerKeyStore\(\)/);
  const store = read("browser/overlay/lima/LimaKeyStore.sys.mjs");
  assert.match(store, /KEYSTORE_CONTRACT = "@mozilla\.org\/security\/oskeystore;1"/);
  for (const method of ["asyncGenerateSecret", "asyncSecretAvailable", "asyncRecoverSecret", "asyncDeleteSecret",
    "asyncEncryptBytes", "asyncDecryptBytes", "asyncGetRecoveryPhrase"]) {
    assert.match(store, new RegExp(`async ${method}\\(`), `${method} is implemented`);
  }
  // gws keeps its sign-in in files Lima seals, never the Keychain.
  assert.match(read("native/Sources/LimaRuntime/GoogleCLI.swift"), /GOOGLE_WORKSPACE_CLI_KEYRING_BACKEND"\] = "file"/);
});

test("only Lima's unlock card asks for Touch ID", () => {
  const overlay = files("browser/overlay/lima", [".mjs", ".js"], ["browser/overlay/lima/ui/bundle.js"]);
  const asking = overlay.filter(path => /osreauthenticator|asyncReauthenticateUser/.test(read(path)));
  assert.deepEqual(asking, ["browser/overlay/lima/LimaUnlockCard.sys.mjs"]);
  const native = files("native/Sources", [".swift"]).filter(path => /\.evaluatePolicy\(/.test(read(path)));
  // The card itself, and macOS's prompt for builds without the helper app.
  assert.deepEqual(native.sort(), ["native/Sources/LimaHost/UnlockCardPanel.swift", "native/Sources/LimaStorage/SealedKey.swift"]);
  for (const module of ["LimaAppLock", "LimaCensor", "LimaVault"]) {
    assert.match(read(`browser/overlay/lima/${module}.sys.mjs`), /LimaUnlockCard|vault\.unlock/, `${module} asks through the card`);
  }
  // Touch ID in the card is LocalAuthenticationEmbeddedUI's view, so macOS shows no sheet.
  assert.match(read("native/Sources/LimaHost/UnlockCardPanel.swift"), /LAAuthenticationView\(context: context/);
});
