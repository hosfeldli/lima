import assert from "node:assert/strict";
import test from "node:test";
import { sensitiveURL } from "../overlay/lima/ui/rewind-privacy.sys.mjs";

test("Rewind takes no picture of sign-in, account, payment, bank, mail, health or tax pages", () => {
  for (const url of [
    "https://example.com/login", "https://example.com/users/sign-in?next=/", "https://accounts.google.com/v3/signin",
    "https://id.example.com/", "https://example.com/my-account/orders", "https://shop.example/checkout/step-2",
    "https://example.com/settings/security", "https://github.com/settings/tokens", "https://www.paypal.com/myaccount/summary",
    "https://secure.chase.com/web/auth/dashboard", "https://mail.google.com/mail/u/0/#inbox", "https://outlook.live.com/mail/0/",
    "https://mychart.example-health.org/MyChart/", "https://www.irs.gov/payments", "https://example.com/patients/123",
    "https://app.example.com/callback?code=abc123&state=xyz", "https://example.com/reset?token=s3cret",
    "https://example.com/#access_token=abc", "https://user:pass@example.com/", "about:preferences", "not a url",
    "https://example.com/password-reset", "https://bank.example.co.uk/home",
  ]) assert.equal(sensitiveURL(url), true, url);
});

test("ordinary pages keep their pictures, even when a word only looks alike", () => {
  for (const url of [
    "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Lexical_grammar#syntax", "https://example.com/syntax-highlighting",
    "https://news.example.com/authors/jane", "https://example.com/taxonomy/birds", "https://github.com/owner/repo/pull/12",
    "https://www.youtube.com/watch?v=abc", "https://en.wikipedia.org/wiki/Lime", "https://example.com/search?q=lima",
    "https://www.nytimes.com/2026/12/02/world/story.html", "https://example.com/paying-it-forward", "https://example.com/letterbox-ideas",
  ]) assert.equal(sensitiveURL(url), false, url);
});
