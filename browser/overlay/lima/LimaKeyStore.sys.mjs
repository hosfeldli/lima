/* No Keychain for Firefox's encrypted storage (docs/architecture/secrets.md).
 *
 * On macOS, Firefox's OSKeyStore keeps a secret ("Zen Encrypted Storage") in
 * the login Keychain and uses it for saved card numbers, encrypted backups
 * and the password manager's "confirm it's you" steps; the first use writes
 * the Keychain item, and macOS can ask you to allow it. Lima replaces the
 * `@mozilla.org/security/oskeystore;1` service with this one before anything
 * uses it: the same interface (nsIOSKeyStore), with the secret kept in
 * Lima's own secrets store (SecretStore, sealed by the Secure Enclave in a
 * file) through the runtime's `keystore.*` methods, and AES-256-GCM done
 * here with Web Crypto. Nothing reads or writes the Keychain.
 *
 * Card numbers saved by Lima before 6.4 were sealed with the Keychain's
 * secret, which Lima doesn't read (the item may be the Zen browser's own),
 * so those need entering again. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  LimaBridge: "resource://lima/LimaBridge.sys.mjs",
});

export const KEYSTORE_CONTRACT = "@mozilla.org/security/oskeystore;1";
const CID = Components.ID("{3f6f3c1e-8d0b-4a5e-9a4f-6c1b7d2e5a91}");
const IV_BYTES = 12;

const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = text => Uint8Array.from(atob(String(text)), char => char.charCodeAt(0));
const checkLabel = label => {
  const value = String(label ?? "");
  if (!value || value.length > 200) throw Components.Exception("Bad key store label", Cr.NS_ERROR_INVALID_ARG);
  return value;
};

/** nsIOSKeyStore, with Lima's secrets store instead of the Keychain. */
export class LimaKeyStore {
  QueryInterface = ChromeUtils.generateQI(["nsIOSKeyStore"]);
  /** For Lima (and its checks) to reach this object through XPCOM. */
  get wrappedJSObject() { return this; }
  /** Secrets read this session, so each card fill doesn't ask the runtime. */
  #cache = new Map();
  /** Tests stand in for the runtime: { get(label), set(label, base64), delete(label) }. */
  backend = null;

  #request(method, params) {
    if (this.backend) return this.backend[method.split(".")[1]](params.label, params.secret);
    return lazy.LimaBridge.request(method, params);
  }

  async #secret(label) {
    if (this.#cache.has(label)) return this.#cache.get(label);
    const answer = await this.#request("keystore.get", { label });
    const secret = answer?.secret ? fromBase64(answer.secret) : null;
    if (secret?.length === 32) this.#cache.set(label, secret);
    return secret?.length === 32 ? secret : null;
  }

  async #store(label, secret) {
    await this.#request("keystore.set", { label, secret: toBase64(secret) });
    this.#cache.set(label, secret);
  }

  async #key(label, usage) {
    const secret = await this.#secret(label);
    if (!secret) throw Components.Exception("No secret for this label", Cr.NS_ERROR_NOT_AVAILABLE);
    return crypto.subtle.importKey("raw", secret, "AES-GCM", false, [usage]);
  }

  /** Makes a new secret (replacing any) and returns its recovery phrase. */
  async asyncGenerateSecret(label) {
    label = checkLabel(label);
    const secret = crypto.getRandomValues(new Uint8Array(32));
    await this.#store(label, secret);
    return toBase64(secret);
  }

  async asyncSecretAvailable(label) {
    return !!(await this.#secret(checkLabel(label)));
  }

  async asyncRecoverSecret(label, phrase) {
    label = checkLabel(label);
    const secret = fromBase64(phrase);
    if (secret.length !== 32) throw Components.Exception("Bad recovery phrase", Cr.NS_ERROR_INVALID_ARG);
    await this.#store(label, secret);
  }

  async asyncDeleteSecret(label) {
    label = checkLabel(label);
    this.#cache.delete(label);
    await this.#request("keystore.delete", { label });
  }

  async asyncGetRecoveryPhrase(label) {
    const secret = await this.#secret(checkLabel(label));
    if (!secret) throw Components.Exception("No secret for this label", Cr.NS_ERROR_NOT_AVAILABLE);
    return toBase64(secret);
  }

  /** base64(IV ‖ AES-GCM ciphertext and tag). */
  async asyncEncryptBytes(label, bytes) {
    const key = await this.#key(checkLabel(label), "encrypt");
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, Uint8Array.from(bytes ?? [])));
    const out = new Uint8Array(IV_BYTES + sealed.length);
    out.set(iv);
    out.set(sealed, IV_BYTES);
    return toBase64(out);
  }

  async asyncDecryptBytes(label, text) {
    const key = await this.#key(checkLabel(label), "decrypt");
    const data = fromBase64(text);
    if (data.length <= IV_BYTES) throw Components.Exception("Bad cipher text", Cr.NS_ERROR_FAILURE);
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.subarray(0, IV_BYTES) }, key, data.subarray(IV_BYTES));
      return [...new Uint8Array(plain)];
    } catch {
      throw Components.Exception("Decryption failed", Cr.NS_ERROR_FAILURE);
    }
  }
}

let instance = null;

/** Replaces Firefox's Keychain-backed service. Called once at startup,
 * before anything has asked for it. */
export function registerKeyStore() {
  if (instance) return instance;
  instance = new LimaKeyStore();
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  registrar.registerFactory(CID, "Lima key store (no Keychain)", KEYSTORE_CONTRACT, {
    createInstance: iid => instance.QueryInterface(iid),
  });
  return instance;
}
