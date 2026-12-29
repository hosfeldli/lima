// Sharing a linked container's sign-ins and passwords: what goes, what's
// taken in, who wins, and when a page may load again by itself.
import assert from "node:assert/strict";
import test from "node:test";
import { channelOf, cookieFromRecord, cookieID, cookieRecord, cookieVerdict, loginFromRecord, loginID, loginRecord, mayBeSignIn, mayRefresh, planLogin, planTakeIn,
  sameCookie, SESSION_AGE_MS } from "../overlay/lima/ui/sign-in-sync.sys.mjs";
import { kindIsOn, kindsOn, PRIVATE_KINDS, sharedWords, SYNC_KINDS } from "../overlay/lima/ui/sync-kinds.sys.mjs";

const NOW = 1_800_000_000_000, DAY = 86_400_000;
const cookie = (more = {}) => ({ host: ".bank.example", path: "/", name: "sid", value: "v1", secure: true, httpOnly: true, session: false, expiry: NOW + 30 * DAY,
  sameSite: 2, schemeMap: 2, partitioned: false, originAttributes: {}, changed: NOW - 1000, ...more });
const site = host => host.split(".").slice(-2).join(".");

test("both are off until you turn them on, and their switches say what they share", () => {
  assert.deepEqual(PRIVATE_KINDS, ["signIns", "passwords"]);
  for (const id of PRIVATE_KINDS) {
    assert.equal(kindIsOn({}, id), false);
    assert.equal(kindIsOn(undefined, id), false);
    assert.match(SYNC_KINDS.find(kind => kind.id === id).ask, /Any Mac paired with your sync code/);
  }
  assert.equal(kindIsOn({}, "cookbook"), true);
  assert.ok(!kindsOn({}).some(id => PRIVATE_KINDS.includes(id)));
});

test("a link says what its containers share", () => {
  assert.equal(sharedWords({}), "Sign-ins and saved passwords stay on each Mac.");
  assert.match(sharedWords({ signIns: true }), /sign-ins are shared too.*passwords stay/);
  assert.match(sharedWords({ passwords: true }), /passwords are shared too.*Sign-ins stay/);
  assert.match(sharedWords({ signIns: true, passwords: true }), /sign-ins and saved passwords are shared/);
});

test("a cookie crosses with every attribute it had", () => {
  for (const one of [cookie(), cookie({ session: true, expiry: 0 }), cookie({ partitioned: true, sameSite: 0, originAttributes: { partitionKey: "(https,shop.example)" } }),
    cookie({ host: "bank.example", secure: false, httpOnly: false, sameSite: 256, originAttributes: { firstPartyDomain: "bank.example" } })]) {
    const record = cookieRecord("c:work", one, NOW);
    const back = cookieFromRecord(JSON.parse(JSON.stringify(record)), NOW);
    const { changed, ...rest } = one;
    assert.deepEqual(back, { ...rest, expiry: one.session ? 0 : one.expiry });
    assert.equal(record.t, changed);
  }
});

test("a channel with a container's node id in it is read back whole", () => {
  const channel = "c:\u0002mac-1\u0001container\u0001Work";
  assert.equal(channelOf(cookieID(channel, cookie())), channel);
  assert.ok(cookieFromRecord(cookieRecord(channel, cookie(), NOW), NOW));
});

test("private windows' cookies, ones past their time and huge ones never go", () => {
  assert.equal(cookieRecord("c:work", cookie({ originAttributes: { privateBrowsingId: 1 } }), NOW), null);
  assert.equal(cookieRecord("c:work", cookie({ expiry: NOW - 1 }), NOW), null);
  assert.equal(cookieRecord("c:work", cookie({ value: "x".repeat(9000) }), NOW), null);
  assert.equal(cookieRecord(null, cookie(), NOW), null);
});

test("a record that isn't what its id says, or isn't a cookie, is refused", () => {
  const record = cookieRecord("c:work", cookie(), NOW);
  for (const v of [{ ...record.v, name: "other" }, { ...record.v, host: "evil.example" }, { ...record.v, path: "x" }, { ...record.v, value: "a\r\nb" },
    { ...record.v, value: "a;b" }, { ...record.v, sameSite: "2" }, { ...record.v, expiry: NOW - 1 }, { ...record.v, value: 5 }]) assert.equal(cookieFromRecord({ i: record.i, v }, NOW), null, JSON.stringify(v));
  assert.equal(cookieFromRecord({ i: record.i, v: null }, NOW), null);
});

test("an expiry a page keeps pushing on isn't news; a new value is", () => {
  const { v } = cookieRecord("c:work", cookie(), NOW);
  assert.ok(sameCookie(v, { ...v, expiry: v.expiry + DAY }, NOW));
  assert.ok(!sameCookie(v, { ...v, expiry: v.expiry + 10 * DAY }, NOW));
  assert.ok(!sameCookie(v, { ...v, value: "v2" }, NOW));
  assert.ok(!sameCookie(undefined, v, NOW));
  assert.ok(!sameCookie(v, { ...v, partitionKey: "x" }, NOW));
});

test("the later change wins, and a sign-out only removes what was shared", () => {
  assert.equal(cookieVerdict({ v: {}, t: 10 }, { mine: 5 }), "apply");
  assert.equal(cookieVerdict({ v: {}, t: 10 }, { mine: 15 }), "keep");
  assert.equal(cookieVerdict({ v: null, t: 10 }, { had: true }), "remove");
  assert.equal(cookieVerdict({ v: null, t: 10 }, { had: false }), "keep");
  assert.equal(cookieVerdict({ v: null, t: 10 }, { had: true, mine: 11 }), "keep");
});

test("when containers first meet, each site's later sign-in wins whole and both Macs agree", () => {
  const make = (host, name, changed, more = {}) => cookieRecord("c:work", cookie({ host, name, changed, value: `${name}@${changed}`, ...more }), NOW);
  const a = [make("bank.example", "sid", NOW - 5000), make("bank.example", "count", NOW - 10, { httpOnly: false }), make("a.example", "sid", NOW - 9000)];
  const b = [make("bank.example", "sid", NOW - 3000), make("www.bank.example", "csrf", NOW - 4000), make("b.example", "sid", NOW - 9000)];
  const atA = planTakeIn(a, b, site, NOW), atB = planTakeIn(b, a, site, NOW);
  // B signed in to the bank later; A's fresher counter doesn't change that.
  assert.deepEqual(atA.apply.map(record => record.v.name + record.v.host), ["sidbank.example", "csrfwww.bank.example", "sidb.example"]);
  assert.deepEqual(atA.send.map(record => record.v.host), ["a.example"]);
  assert.deepEqual(atB.apply.map(record => record.v.host), ["a.example"]);
  assert.deepEqual(atB.send.map(record => record.v.host).sort(), ["b.example", "bank.example", "www.bank.example"]);
  assert.ok(atB.send.filter(record => record.v.host.endsWith("bank.example")).every(record => record.t === NOW), "the winner's go out as the newest");
  // A session cookie from long ago is over; tombstones take nothing in.
  const old = make("c.example", "sid", NOW - SESSION_AGE_MS - 1, { session: true });
  assert.deepEqual(planTakeIn([], [old, { i: old.i, v: null, t: NOW }], site, NOW), { apply: [], send: [] });
});

const login = (more = {}) => ({ origin: "https://bank.example", formActionOrigin: "https://bank.example", httpRealm: null, username: "alice", password: "pw1", usernameField: "u",
  passwordField: "p", changed: 1000, tags: [5], guid: "{1}", ...more });

test("a login crosses, and only a website's", () => {
  const record = loginRecord("c:work", login());
  const { tags, guid, ...rest } = login();
  assert.deepEqual(loginFromRecord(record), rest);
  assert.equal(record.t, 1000);
  assert.equal(loginRecord("c:work", login({ origin: "chrome://FirefoxAccounts" })), null);
  assert.equal(loginFromRecord({ i: record.i, v: { ...record.v, username: "bob" } }), null);
  assert.equal(loginFromRecord({ i: record.i, v: { ...record.v, httpRealm: "both" } }), null);
  assert.equal(loginFromRecord({ i: record.i, v: { ...record.v, password: "" } }), null);
  assert.notEqual(loginID("c:work", login()), loginID("c:work", login({ formActionOrigin: null, httpRealm: "" })));
});

test("passwords settle by when they changed, in this container only", () => {
  const record = loginRecord("c:work", login({ password: "pw2", changed: 2000 }));
  const plan = (logins, options) => planLogin(record, logins, 5, options).action;
  assert.equal(plan([]), "add");
  assert.equal(plan([login()]), "update");
  assert.equal(plan([login({ password: "pw2", changed: 2000 })]), "none");
  assert.equal(plan([login({ password: "pw3", changed: 3000 })]), "send", "this Mac's changed later");
  assert.equal(plan([login({ tags: [6] })]), "apart", "another container's login is left be");
  assert.equal(plan([login({ tags: [] })]), "apart", "and so is one saved outside containers");
  assert.equal(plan([login({ username: "bob" })]), "add");
});

test("a removed login goes only where it was shared, and only from this container", () => {
  const gone = { i: loginID("c:work", login()), v: null, t: 5000 };
  assert.equal(planLogin(gone, [login()], 5, { had: true }).action, "remove");
  assert.equal(planLogin(gone, [login()], 5, { had: false }).action, "none");
  assert.equal(planLogin(gone, [login({ tags: [5, 6] })], 5, { had: true }).action, "untag");
  assert.equal(planLogin(gone, [login({ tags: [6] })], 5, { had: true }).action, "none");
  assert.equal(planLogin(gone, [login({ changed: 6000 })], 5, { had: true }).action, "send");
});

test("a page loads again by itself only behind others, untouched and silent", () => {
  assert.ok(mayBeSignIn({ httpOnly: true }, false));
  assert.ok(!mayBeSignIn({ httpOnly: true }, true) && !mayBeSignIn({ httpOnly: false }, false));
  const quiet = { visible: false, loaded: true, call: false, media: false, touched: false, typed: false, asks: false, posted: false, last: 0 };
  assert.ok(mayRefresh(quiet, NOW));
  for (const [key, value] of Object.entries({ visible: true, loaded: false, call: true, media: true, touched: true, typed: true, asks: true, posted: true, last: NOW - 60_000 })) {
    assert.ok(!mayRefresh({ ...quiet, [key]: value }, NOW), key);
  }
  assert.ok(!mayRefresh({}, NOW), "not knowing is no");
});
