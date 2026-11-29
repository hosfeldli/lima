import assert from "node:assert/strict";
import test from "node:test";
import { closeButtonMode, domainExtraHeight, domainsFit, LAZY_ROW_THRESHOLD, shouldLazyRender, tabDomain } from "../overlay/lima/ui/sidebar-appearance.sys.mjs";

test("tab domains show only a web address's hostname", () => {
  assert.equal(tabDomain("HTTPS://www.example.org.:8443/some/page"), "example.org");
  assert.equal(tabDomain("https://user:password@docs.example.org/"), "docs.example.org");
  assert.equal(tabDomain("https://[::1]/"), "[::1]");
  for (const spec of ["about:lima", "file:///tmp/example", "http://", " https://example.org", undefined]) {
    assert.equal(tabDomain(spec), "");
  }
});

test("a domain subtitle fits at 24 px and needs no added height at 32 px", () => {
  assert.equal(domainsFit(23), false);
  assert.equal(domainsFit(24), true);
  assert.equal(domainExtraHeight(26), 6);
  assert.equal(domainExtraHeight(30), 2);
  assert.equal(domainExtraHeight(32), 0);
});

test("lazy rows activate at the threshold only when enabled", () => {
  assert.equal(shouldLazyRender(LAZY_ROW_THRESHOLD - 1), false);
  assert.equal(shouldLazyRender(LAZY_ROW_THRESHOLD), true);
  assert.equal(shouldLazyRender(LAZY_ROW_THRESHOLD + 1, false), false);
});

test("unknown close button preferences fall back to hover", () => {
  for (const mode of ["hover", "always", "never"]) assert.equal(closeButtonMode(mode), mode);
  assert.equal(closeButtonMode("invalid"), "hover");
});
