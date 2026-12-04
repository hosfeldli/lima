/* Pages Browsing Rewind never takes a picture of: sign-in, account,
 * checkout and payment pages, banks, mail and messages, health and tax
 * pages, and any address carrying a token or one-time code. Words are
 * matched whole, so /syntax and /authors aren't mistaken for tax or auth.
 * Pure, so node tests it. */

const WORDS = ["login", "log-in", "logon", "signin", "sign-in", "sign_in", "signup", "sign-up", "auth", "oauth", "oauth2", "sso", "saml", "2fa", "mfa",
  "otp", "account", "accounts", "myaccount", "password", "passwords", "reset-password", "checkout", "payment", "payments", "pay", "billing",
  "invoice", "invoices", "wallet", "bank", "banking", "onlinebanking", "inbox", "mail", "webmail", "messages", "messaging", "health",
  "patient", "patients", "medical", "mychart", "tax", "taxes", "security", "settings", "verify", "verification", "recovery"];
const WORD_SET = new Set(WORDS);
/** Hosts (their first label) that are for these things themselves. */
const HOSTS = /^(accounts?|login|auth|id|sso|signin|secure|pay|payments?|checkout|billing|bank(ing)?|mail|webmail|inbox|outlook|messages|chat|health|mychart|portal|vault)\./;
/** Sites that are banks, mail or health as a whole. */
const SITES = /(^|\.)(paypal\.com|venmo\.com|stripe\.com|wise\.com|revolut\.com|chase\.com|bankofamerica\.com|wellsfargo\.com|citi\.com|capitalone\.com|americanexpress\.com|schwab\.com|fidelity\.com|vanguard\.com|robinhood\.com|coinbase\.com|mail\.google\.com|outlook\.live\.com|outlook\.office\.com|mail\.yahoo\.com|icloud\.com|proton\.me|fastmail\.com|1password\.com|bitwarden\.com|lastpass\.com|irs\.gov|hmrc\.gov\.uk|turbotax\.intuit\.com|mychart\.com|zocdoc\.com|web\.whatsapp\.com|messages\.google\.com|discord\.com|slack\.com)$/;
/** Parameters that carry a secret or a one-time code. */
const SECRET_PARAMS = /^(token|access_token|id_token|refresh_token|auth|code|otp|session|sessionid|sid|key|apikey|api_key|password|pwd|secret|signature|sig|ticket|nonce|state|magic|reset)$/i;

/** True when Rewind should take no picture of `url`. */
export function sensitiveURL(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return true; }
  if (!/^https?:$/.test(parsed.protocol)) return true;
  if (parsed.username || parsed.password) return true;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (HOSTS.test(host) || SITES.test(host)) return true;
  let path = parsed.pathname;
  try { path = decodeURIComponent(path); } catch {}
  const tokens = `${host.split(".").slice(0, -1).join(".")}/${path}`.toLowerCase().split(/[^a-z0-9_-]+/).filter(Boolean);
  const words = [...tokens, ...tokens.flatMap(token => token.split(/[-_]+/))];
  if (words.some(word => WORD_SET.has(word) || WORD_SET.has(word.replace(/s$/, "")))) return true;
  for (const name of parsed.searchParams.keys()) if (SECRET_PARAMS.test(name)) return true;
  // A fragment can carry a token too (#access_token=…).
  if (/(^|[#&])(access_token|id_token|token|code)=/i.test(parsed.hash)) return true;
  return false;
}
