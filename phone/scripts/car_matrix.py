#!/usr/bin/env python3
"""Runs YouTube in the car through what goes wrong on the road, on a simulator, with the
real app and the real YouTube: phone/scripts/car_matrix.py <simulator> [scenario words...]

Build first (make phone). Each scenario starts Lima anew, does to it what a car, a person
or iOS does (LimaPhone/CarPlay/CarDriver.swift, Debug only), and checks what plays. It
can't press the car's own screen, take a real call or lock the phone: those need a phone.
"""
import json, pathlib, subprocess, sys, time

APP = "dev.lima.phone"
BUNNY, SINTEL, TEARS = "aqz-KE-bpKQ", "eRsGyueVLvQ", "R6MlUcmOul8"  # Blender's, 10 to 15 minutes
SHORT = "jNQXAC9IVRw"  # 19 seconds
GONE = "aaaaaaaaaaa"   # no such video
FILM = "ZEw7M7W9BWQ"   # one YouTube sells, "Video unavailable" here

class Failed(Exception): pass

class Phone:
    def __init__(self, sim):
        self.sim, self.n, self.trace = sim, 0, []
        self.data = pathlib.Path(self.simctl("get_app_container", sim, APP, "data").strip()) / "Library/Caches"
        # Links to YouTube open in Lima's YouTube only once you turn that on: these scenarios are about that.
        file = self.data.parent / "Application Support/Lima/settings.json"
        try: settings = json.loads(file.read_text())
        except (OSError, ValueError): settings = {}
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(json.dumps({**settings, "youTubeLinksInYouTube": True}))

    def simctl(self, *args):
        return subprocess.run(["xcrun", "simctl", *args], capture_output=True, text=True).stdout

    def launch(self):
        self.simctl("launch", self.sim, APP, "-LimaCarDriver", "YES")
        # As soon as Lima hears: a command sent before that is lost.
        for _ in range(40):
            if self.do("state", wait=0.5): return
        raise Failed("Lima didn't start")
    def close(self): self.simctl("terminate", self.sim, APP); time.sleep(0.5)
    def leave(self): self.simctl("launch", self.sim, "com.apple.Preferences"); time.sleep(1.5)
    def leave_again(self):
        """In front for a moment, then away: the Simulator spends an app's 30 s in the background
        even while it plays (a phone doesn't), and freezes the page once they're gone."""
        self.launch(); self.leave()
    def forget(self):
        for name in ("last-played.json", "up-next.json"): (self.data / name).unlink(missing_ok=True)
    def last(self, video, position, duration):
        (self.data / "last-played.json").write_text(json.dumps({"position": position, "duration": duration,
            "video": {"id": video, "title": "Last", "channel": "", "length": "", "views": ""}}))

    def do(self, name, value="", wait=12):
        self.n += 1
        answer = self.data / "car-answer.json"
        (self.data / "car-command.json").write_text(json.dumps({"n": self.n, "do": name, "value": value}))
        self.simctl("spawn", self.sim, "notifyutil", "-p", "dev.lima.phone.car")
        until = time.time() + wait
        while time.time() < until:
            try: state = json.loads(answer.read_text())
            except (OSError, ValueError): state = {}
            if state.get("n") == self.n:
                page = state.get("page") or {}
                self.trace.append(f"{name} {value[:40]} -> {page.get('id')} at {round(page.get('position') or 0, 1)} of {round(page.get('duration') or 0, 1)} "
                                  f"{'playing' if page.get('playing') else 'silent'} wanted={page.get('wanted')} muted={page.get('muted')} "
                                  f"status={page.get('status')}/{page.get('state')} now={state.get('now')}")
                return state
            time.sleep(0.15)
        self.trace.append(f"{name} {value[:40]} -> no answer")
        return {}

    def js(self, script): return self.do("js", script)
    def seek_to_end(self):
        # A live stream's recording can't be taken to its end: an ordinary video instead.
        if ((self.do("state").get("page") or {}).get("duration") or 0) > 5400: self.do("choose", SINTEL); self.plays(SINTEL)
        # A long video's end can take a second try, as someone dragging the bar would.
        for _ in range(3):
            page = self.do("state").get("page") or {}
            if (page.get("duration") or 0) - (page.get("position") or 0) < 6: return
            self.js("window.__limaYT.seek(window.__limaYT.state().duration - 4)"); time.sleep(1)

    def plays(self, video=None, not_video=None, within=25, sound=True, after=None, before=None):
        """Waits until a video plays, and its position really moves."""
        until, seen = time.time() + within, None
        while time.time() < until:
            state = self.do("state"); page = state.get("page") or {}
            ok = page.get("playing") and not page.get("ad") and (not video or page.get("id") == video) and page.get("id") != not_video \
                and (not sound or page.get("muted") is False)
            if ok and seen and seen[0] == page["id"] and page["position"] > seen[1] + 0.3:
                if after is not None and page["position"] < after: raise Failed(f"at {page['position']:.0f}s, not after {after}")
                if before is not None and page["position"] > before: raise Failed(f"at {page['position']:.0f}s, not before {before}")
                if (page.get("sounding") or 0) > 1: raise Failed("two videos sound at once")
                if not (state.get("now") or {}).get("playing"): raise Failed("the app thinks nothing plays")
                if (state.get("now") or {}).get("id") != page["id"]: raise Failed("the app names another video")
                return state
            seen = (page["id"], page["position"]) if ok else None
            time.sleep(0.6)
        raise Failed(f"{video or 'a video'} didn't play in {within}s")

    def silent(self, seconds=8):
        """Nothing plays, now or in the next seconds."""
        until = time.time() + seconds
        while time.time() < until:
            if (self.do("state").get("page") or {}).get("playing"): raise Failed("it plays, and shouldn't")
            time.sleep(0.8)

SCENARIOS = {}
def scenario(words):
    def add(run): SCENARIOS[words] = run; return run
    return add
def check(ok, words):
    if not ok: raise Failed(words)

# --- Getting in
@scenario("closed app, car connects: last video plays on from its place")
def _(p): p.last(BUNNY, 120, 634); p.launch(); p.do("connect"); p.plays(BUNNY, after=115, before=170)
def something(p, within):
    """Something plays. On a phone that never watched anything YouTube lists nothing at
    all, so there's nothing to play: then a video chosen after that must."""
    try: p.plays(within=within)
    except Failed:
        state = p.do("state"); text = p.do("js", "document.body.innerText").get("result") or ""
        if state["feed"] or state["upNext"] or "Try searching to get started" not in text: raise
        p.do("choose", SINTEL); p.plays(SINTEL)
@scenario("closed app, car connects, nothing watched before: something plays")
def _(p): p.launch(); time.sleep(9); p.do("connect"); something(p, 25)
@scenario("closed app, car connects at once, nothing watched before: something plays")
def _(p): p.launch(); p.do("connect"); something(p, 30)
@scenario("closed app, car connects as Lima opens on the phone: one player")
def _(p): p.last(BUNNY, 60, 634); p.launch(); time.sleep(0.4); p.do("connect"); p.plays(BUNNY); time.sleep(4); s = p.plays(BUNNY); check(s["webViews"] <= 2, f"{s['webViews']} web views")
@scenario("closed app, car connects, a video is chosen at once")
def _(p): p.last(BUNNY, 60, 634); p.launch(); p.do("connect"); p.do("choose", SINTEL); p.plays(SINTEL); time.sleep(6); p.plays(SINTEL)
@scenario("closed app, chosen from the car's list with autoplay off")
def _(p): p.launch(); p.do("choose", SINTEL); p.plays(SINTEL)
@scenario("last video was finished: the car plays the next, not that one again")
def _(p): p.last(SHORT, 18.8, 19); p.launch(); time.sleep(6); p.do("connect"); p.plays(not_video=SHORT, within=30)
@scenario("app open and idle, car connects")
def _(p): p.last(BUNNY, 90, 634); p.launch(); time.sleep(8); p.do("connect"); p.plays(BUNNY, after=85)
@scenario("app in the background and idle, car connects")
def _(p): p.last(BUNNY, 90, 634); p.launch(); time.sleep(8); p.leave(); p.do("connect", wait=20); p.plays(BUNNY, after=85, within=30)
@scenario("video playing on the phone, car connects: it plays on")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); p.do("connect"); p.plays(BUNNY, after=199)
@scenario("video paused on the phone, car connects: it plays on from there")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); p.js("window.__limaYT.pause()"); time.sleep(1); p.do("connect"); p.plays(BUNNY, after=199)
@scenario("video closed on the phone, car connects: it plays on")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); time.sleep(2); p.do("close-video"); time.sleep(5); p.do("connect"); p.plays(BUNNY, after=195)
@scenario("killed while playing, car connects: its place is kept")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); time.sleep(14); p.close(); p.launch(); p.do("connect"); p.plays(BUNNY, after=205)

def play(p, video=BUNNY):
    p.launch(); p.do("choose", video); return p.plays(video)

# --- Endings and what's next
@scenario("video ends: another plays")
def _(p): play(p); p.seek_to_end(); p.plays(not_video=BUNNY, within=40)
@scenario("YouTube goes on by itself and its player stops dead: the new one plays")
def _(p):
    play(p); time.sleep(2)
    p.js(f"document.getElementById('movie_player').stopVideo(); history.pushState(null, '', '/watch?v={SINTEL}'); document.body.append(document.createElement('i')); 1")
    p.plays(SINTEL, within=40)
@scenario("video ends in the background: another plays")
def _(p): play(p); p.leave(); p.plays(BUNNY); p.seek_to_end(); p.plays(not_video=BUNNY, within=40)
@scenario("three videos end in a row in the background")
def _(p):
    s = play(p); p.leave()
    for _ in range(3): was = s["page"]["id"]; p.leave_again(); p.seek_to_end(); s = p.plays(not_video=was, within=40)
@scenario("video ends with one queued: the queued one plays")
def _(p): play(p); p.do("queue", SINTEL); p.seek_to_end(); s = p.plays(SINTEL, within=40); time.sleep(6); s = p.plays(SINTEL); check(not s["queue"], "still queued")
@scenario("two queued play in order in the background")
def _(p): play(p); p.do("queue", SINTEL); p.do("queue", TEARS); p.leave(); p.seek_to_end(); p.plays(SINTEL, within=40); p.leave_again(); p.seek_to_end(); p.plays(TEARS, within=40)
@scenario("a short video ends by itself: another plays")
def _(p): play(p, SHORT); p.plays(not_video=SHORT, within=60)
@scenario("next from the car plays another")
def _(p): play(p); p.js("window.__limaYT.next()"); p.plays(not_video=BUNNY)
@scenario("next from the car in the background, three times")
def _(p):
    # In and out between them: the Simulator freezes an app after about 30 s of loading in
    # the background even while it plays, which an iPhone doesn't.
    s = play(p)
    for _ in range(3): p.launch(); p.leave(); was = s["page"]["id"]; p.js("window.__limaYT.next()"); s = p.plays(not_video=was, within=30)
@scenario("next pressed quickly three times: ends on one playing")
def _(p):
    play(p)
    for _ in range(3): p.js("window.__limaYT.next()")
    a = p.plays(not_video=BUNNY); time.sleep(5); p.plays(a["page"]["id"])
@scenario("previous in the first seconds of the first video: still plays")
def _(p): play(p); p.js("window.__limaYT.seek(0)"); p.js("window.__limaYT.previous()"); time.sleep(3); p.plays()
@scenario("previous goes back to the video before")
def _(p): play(p); p.do("choose", SINTEL); p.plays(SINTEL); p.js("window.__limaYT.seek(0)"); p.js("window.__limaYT.previous()"); p.plays(BUNNY)
@scenario("previous later in a video: back to its start")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); time.sleep(2); p.js("window.__limaYT.previous()"); p.plays(BUNNY, before=30)
@scenario("repeat plays the same video again")
def _(p): play(p); p.do("repeat"); p.seek_to_end(); time.sleep(8); p.plays(BUNNY, before=60)
@scenario("repeat ends when another video is chosen")
def _(p): play(p); p.do("repeat"); p.do("choose", SINTEL); s = p.plays(SINTEL); check(not s["repeating"], "still repeating"); p.seek_to_end(); p.plays(not_video=SINTEL, within=40)
@scenario("speed holds for the next video")
def _(p): play(p); p.do("rate"); p.do("choose", SINTEL); p.plays(SINTEL); time.sleep(2); s = p.do("state"); check(abs(s["page"]["rate"] - s["rate"]) < 0.01, f"plays at {s['page']['rate']}, the car says {s['rate']}")

STOP_SHORT = "(()=>{const v=[...document.querySelectorAll('video')].find(v=>!v.paused);v.currentTime=v.duration-0.4;v.pause();return 1})()"
@scenario("a video stops just short of its end in the background: another plays")
def _(p): play(p); p.leave(); p.js(STOP_SHORT); p.plays(not_video=BUNNY, within=40)
@scenario("a video stops just short of its end on the phone, one queued")
def _(p): play(p); p.do("queue", SINTEL); p.js(STOP_SHORT); p.plays(SINTEL, within=40)
@scenario("a call right at a video's end: silent during it, then another plays")
def _(p): play(p); p.do("interrupt"); p.js("(()=>{const v=document.querySelector('video');v.currentTime=v.duration-0.2;return 1})()"); p.silent(6); p.do("interrupt-over"); p.plays(not_video=BUNNY, within=40)
@scenario("paused by you at a video's end: nothing starts")
def _(p): play(p); p.seek_to_end(); p.js("window.__limaYT.pause()"); p.silent(9)
@scenario("YouTube's own places fill: Subscriptions, You, History, and Home again")
def _(p):
    p.launch(); time.sleep(6)
    for path in ("/feed/subscriptions", "/feed/library", "/feed/history", "/", "/feed/history"):
        p.js(f"window.__limaGo('{path}')"); time.sleep(8)
        found = p.js("[location.pathname, (document.querySelector('.page-container')?.innerText || '').trim().length].join(' ')").get("result", "")
        # Signed out, as here, YouTube's sign-in page stands in for yours.
        check(found.startswith("/feed/library" if path != "/" else "/") and int(found.split()[1]) > 10, f"{path}: {found}")

@scenario("YouTube's Autoplay is off: nothing follows")
def _(p):
    play(p); time.sleep(3)
    p.js("document.querySelector('.ytwAutonavToggleButtonHost[aria-pressed=\"true\"]')?.click();1"); time.sleep(1)
    try:
        check(p.js("document.querySelector('.ytwAutonavToggleButtonHost')?.getAttribute('aria-pressed')").get("result") == "false", "the switch isn't there")
        p.seek_to_end(); time.sleep(5); p.silent(16)
    finally: p.js("document.querySelector('.ytwAutonavToggleButtonHost[aria-pressed=\"false\"]')?.click();1"); time.sleep(1)

# --- Siri
@scenario("left as the car connects, five times: the app knows it plays")
def _(p):
    for _ in range(5):
        p.close(); play(p); p.do("connect"); p.leave(); time.sleep(1); wrong = 0
        for _ in range(6):
            s = p.do("state"); wrong += bool(s["page"]["playing"]) != bool((s.get("now") or {}).get("playing")); time.sleep(0.3)
        check(wrong < 3, f"the app and the page disagree, {wrong} of 6 times")
@scenario("Siri plays number two of the car's list in the background")
def _(p):
    play(p); p.do("connect"); p.leave(); p.plays(BUNNY); second = p.do("state")["list"][1]
    p.do("interrupt"); time.sleep(1); p.do("say", "number two"); p.do("interrupt-over"); p.plays(second, within=40)
@scenario("Siri pauses: it stays paused once Siri is done")
def _(p): play(p); p.do("interrupt"); p.do("say", "pause"); p.do("interrupt-over"); p.silent(); p.do("say", "resume"); p.plays(BUNNY)
@scenario("Siri's next video plays once Siri is done")
def _(p): play(p); p.do("interrupt"); time.sleep(1); p.do("say", "next"); p.do("interrupt-over"); p.plays(not_video=BUNNY, within=40)
@scenario("closed app, Siri resumes: the last video from its place")
def _(p): p.last(BUNNY, 120, 634); p.launch(); p.do("say", "resume"); p.plays(BUNNY, after=115)
def playable(video):
    """What YouTube says of a video to an iPhone's browser."""
    agent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"
    page = subprocess.run(["curl", "-sL", "-A", agent, f"https://m.youtube.com/watch?v={video}"], capture_output=True, text=True).stdout
    return '"playabilityStatus":{"status":"UNPLAYABLE"' not in page
@scenario("Siri finds a video that isn't listed, numbered in the car, and plays number two")
def _(p):
    play(p); p.do("connect"); s = p.do("say", "sintel blender open movie", wait=30)
    p.plays(BUNNY if s["found"] else None)
    if s["found"]:
        check(s["list"][:len(s["found"])] == s["found"], "the car's numbers aren't Siri's")
        p.do("say", "2")
        try: p.plays(s["found"][1], within=40)
        except Failed:
            # One YouTube keeps for its own app: another must play instead.
            if playable(s["found"][1]): raise
            p.plays(not_video=BUNNY)
        check(not p.do("state")["found"], "still shown as found")

NUMBERS = "JSON.stringify([...document.querySelectorAll('[data-lima-number]')].map(a => [a.dataset.limaNumber, new URL(a.href).searchParams.get('v')]))"
def numbered(p, where):
    """The numbers drawn are 1, 2, 3 and so on, and the ones Siri goes by."""
    for _ in range(20):
        shown = json.loads(p.do("front-js", NUMBERS).get("result") or "[]"); listed = p.do("state")["list"]
        if shown and [v for _, v in shown] == listed: break
        time.sleep(1)
    check(shown, f"no numbers on {where}")
    check([n for n, _ in shown] == [str(i + 1) for i in range(len(shown))], f"numbers out of order on {where}: {shown}")
    check([v for _, v in shown] == listed, f"Siri counts otherwise on {where}: {shown} {listed}")
    return shown
@scenario("Siri's numbers are the ones on the page: a video, then search results, and a number plays")
def _(p):
    play(p); p.do("tab", "youtube"); numbered(p, "a video's page")
    p.do("search", "blender open movie"); until, where = time.time() + 20, ""
    while "/results" not in where and time.time() < until: time.sleep(0.5); where = str(p.do("front-js", "location.href").get("result"))
    check("/results" in where, f"the search isn't in front: {where} {p.do('state')}"); shown = numbered(p, "results")
    p.do("say", "the third one"); p.plays(shown[2][1], within=40)
def front(p, what, within=20):
    until = time.time() + within
    while time.time() < until:
        state = p.do("state")
        if what in state["front"] and state["tab"] == "youtube": return state
        time.sleep(0.5)
    raise Failed(f"{what} isn't in front: {state['tab']} {state['front']}")
@scenario("a search while YouTube's Home is still starting: its results show")
def _(p):
    play(p); p.do("tab", "youtube")
    for wait in (0.2, 0.8, 1.6):
        p.do("small"); time.sleep(wait); p.do("search", "blender open movie"); front(p, "/results"); time.sleep(4); front(p, "/results", 1)
        p.close(); play(p); p.do("tab", "youtube")
@scenario("YouTube puts its first address back over a search: the results show")
def _(p):
    play(p); p.do("tab", "youtube"); p.do("small"); time.sleep(8); p.do("search", "blender open movie")
    p.do("front-js", "history.replaceState(null, '', '/?ra=m')"); time.sleep(1); front(p, "/results"); time.sleep(4); front(p, "/results", 1)
@scenario("a YouTube link from another app, Lima closed: it plays, full")
def _(p): p.launch(); p.do("link", "https://youtu.be/" + BUNNY + "?si=x&t=60"); s = p.plays(BUNNY, after=55); check(s["tab"] == "youtube" and s["watching"], f"{s['tab']} {s['front']}")
@scenario("a YouTube link from another app over another video: the new one plays, full")
def _(p): play(p); p.do("tab", "search"); p.do("link", "https://www.youtube.com/watch?v=" + SINTEL); s = p.plays(SINTEL); check(s["tab"] == "youtube" and s["watching"], f"{s['tab']} {s['front']}")
@scenario("a YouTube link tapped on a website: it plays in YouTube, and the website stays")
def _(p):
    p.launch(); p.do("link", "https://example.org/"); time.sleep(5)
    for target in ("", "_blank"):
        p.do("tab", "search"); video = SINTEL if target else BUNNY
        p.do("web-js", f"(() => {{ const a = document.createElement('a'); a.href = 'https://www.youtube.com/watch?v={video}'; a.target = '{target}'; document.body.append(a); a.click(); return 1 }})()")
        s = p.plays(video); check(s["tab"] == "youtube" and s["watching"], f"{s['tab']} {s['front']}")
        where = p.do("web-js", "location.href").get("result"); check(where == "https://example.org/", f"the website went to {where}")
@scenario("a link to the paused video on screen: it plays on")
def _(p): play(p); p.js("window.__limaYT.seek(100)"); time.sleep(2); p.js("window.__limaYT.pause()"); time.sleep(2); p.do("link", "https://youtu.be/" + BUNNY); p.plays(BUNNY, after=95)
@scenario("links to a channel and a playlist open in YouTube, and the video plays on")
def _(p):
    p.launch(); p.do("link", "https://www.youtube.com/@BlenderOfficial"); front(p, "/@BlenderOfficial")
    p.do("choose", BUNNY); p.plays(BUNNY); p.do("link", "https://www.youtube.com/@BlenderOfficial"); front(p, "/@BlenderOfficial"); p.plays(BUNNY)
@scenario("Siri is told a number past the list, and nothing changes")
def _(p): play(p); said = p.do("say", "number 90").get("result") or ""; check("only goes up to" in said, said); p.plays(BUNNY)
@scenario("Siri goes back to the video before")
def _(p): play(p); p.do("choose", SINTEL); p.plays(SINTEL); time.sleep(4); p.js("window.__limaYT.seek(1)"); p.do("say", "previous"); p.plays(BUNNY, within=40)

# --- Choosing
@scenario("chosen in the background, from Home")
def _(p): p.launch(); time.sleep(8); p.leave(); p.do("choose", SINTEL, wait=20); p.plays(SINTEL, within=30)
@scenario("three chosen quickly: the last one plays")
def _(p):
    p.launch(); time.sleep(6)
    for v in (BUNNY, SINTEL, TEARS): p.do("choose", v)
    p.plays(TEARS); time.sleep(6); p.plays(TEARS)
@scenario("the one playing is chosen again: it goes on playing")
def _(p): play(p); p.do("choose", BUNNY); time.sleep(3); p.plays(BUNNY)
@scenario("a paused video is chosen again: it plays")
def _(p): play(p); p.js("window.__limaYT.pause()"); time.sleep(1); p.do("choose", BUNNY); p.plays(BUNNY)
@scenario("a video that can't play is chosen: the next one plays")
def _(p): play(p); p.do("choose", GONE); p.plays(not_video=GONE, within=45)
@scenario("a video that can't play is queued: the car isn't left silent")
def _(p): play(p); p.do("queue", GONE); p.seek_to_end(); time.sleep(8); p.plays(within=45)
@scenario("a film YouTube doesn't play in browsers is chosen: something else plays")
def _(p): play(p); time.sleep(3); p.do("choose", FILM); p.plays(not_video=FILM, within=35)
@scenario("such a film is chosen first thing: something else plays")
def _(p): p.launch(); time.sleep(6); p.do("choose", FILM); p.plays(not_video=FILM, within=40)
@scenario("the page is on Google sign-in when a video is chosen")
def _(p): p.launch(); time.sleep(6); p.js("location.assign('https://accounts.google.com/')"); time.sleep(5); p.do("choose", SINTEL); p.plays(SINTEL)

# --- Pausing
@scenario("paused from the car: stays paused, also in and out of Lima")
def _(p): play(p); p.js("window.__limaYT.pause()"); p.silent(6); p.leave(); p.launch(); p.silent(8)
@scenario("paused right after it starts: stays paused")
def _(p): p.last(BUNNY, 60, 634); p.launch(); time.sleep(5); p.do("connect"); p.plays(BUNNY); p.js("window.__limaYT.pause()"); p.silent(9)
@scenario("paused, then play from the car")
def _(p): play(p); p.js("window.__limaYT.pause()"); time.sleep(3); p.js("window.__limaYT.play()"); p.plays(BUNNY)
@scenario("getting out of the car pauses it")
def _(p): play(p); p.do("route-gone"); time.sleep(1); p.silent(9)
@scenario("getting out while a video still loads: it stays silent")
def _(p): p.last(BUNNY, 60, 634); p.launch(); time.sleep(5); p.do("connect"); p.do("route-gone"); time.sleep(1); p.silent(14)
@scenario("out of the car and back in: it plays on")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); p.do("route-gone"); time.sleep(4); p.do("connect"); p.plays(BUNNY, after=199)

# --- Calls, Siri, other apps
@scenario("a call: silent during it, plays on after")
def _(p): play(p); p.do("interrupt"); p.silent(8); p.do("interrupt-over"); p.plays(BUNNY)
@scenario("a call while paused: stays paused after")
def _(p): play(p); p.js("window.__limaYT.pause()"); p.do("interrupt"); time.sleep(2); p.do("interrupt-over"); p.silent(9)
@scenario("another app takes the sound, then a video is chosen in the car")
def _(p): play(p); p.do("interrupt"); time.sleep(3); p.do("choose", SINTEL); p.plays(SINTEL)
@scenario("another app takes the sound, then next in the car")
def _(p): play(p); p.do("interrupt"); time.sleep(3); p.js("window.__limaYT.next()"); p.plays(not_video=BUNNY)
@scenario("another app took over for good: Lima doesn't start again by itself")
def _(p): play(p); p.do("interrupt"); time.sleep(3); p.do("interrupt-over-no-resume"); p.silent(9)
@scenario("a call as the car connects: plays after it")
def _(p): p.last(BUNNY, 60, 634); p.launch(); time.sleep(5); p.do("interrupt"); p.do("connect"); time.sleep(4); p.do("interrupt-over"); p.plays(BUNNY)

# --- Signal, memory, moving about
@scenario("no signal as the car connects, back 12 s later: it plays")
def _(p): p.last(BUNNY, 60, 634); p.launch(); p.do("offline", "on"); p.do("connect"); time.sleep(12); p.do("offline", "off"); p.plays(BUNNY, within=45)
@scenario("no signal when a video is chosen, back 12 s later: it plays")
def _(p): p.launch(); time.sleep(7); p.do("offline", "on"); p.do("choose", SINTEL); time.sleep(12); p.do("offline", "off"); p.plays(SINTEL, within=45)
@scenario("no signal as the car's Home loads: it fills once there is")
def _(p):
    p.launch(); p.do("offline", "on"); p.do("feeds"); time.sleep(12); p.do("offline", "off"); time.sleep(3)
    for _ in range(12):
        p.do("feeds"); s = p.do("state")
        if s.get("feed"): return
        time.sleep(2)
    raise Failed("Home stays empty")
@scenario("iOS ends the page while it plays: it plays on from its place")
def _(p): play(p); p.js("window.__limaYT.seek(200)"); time.sleep(12); p.do("kill-page"); time.sleep(2); p.plays(BUNNY, after=200, within=40)
@scenario("iOS ends the page in the background while idle, car connects")
def _(p): p.last(BUNNY, 90, 634); p.launch(); time.sleep(6); p.do("kill-page"); p.do("connect"); p.plays(BUNNY, after=85, within=40)
@scenario("moving between Lima's tabs: it plays on")
def _(p):
    play(p)
    for tab in ("youtube", "search", "youtube", "notebook"): p.do("tab", tab); time.sleep(1.5)
    p.plays(BUNNY)
@scenario("in and out of Lima five times: it plays on")
def _(p):
    play(p)
    for _ in range(5): p.leave(); p.launch()
    p.plays(BUNNY)
@scenario("plays for a while in the background without stopping")
def _(p): play(p); p.leave(); a = p.plays(BUNNY); t = time.time(); time.sleep(65); b = p.plays(BUNNY); gone = b["page"]["position"] - a["page"]["position"]; check(abs(gone - (time.time() - t)) < 6, f"played {gone:.0f}s of {time.time()-t:.0f}s")

@scenario("the car goes as an interruption, back in, a video is chosen")
def _(p): play(p); p.do("route-gone-interrupt"); time.sleep(1); p.silent(5); p.do("connect"); p.do("choose", SINTEL); p.plays(SINTEL)
@scenario("previous twice goes back two videos")
def _(p):
    play(p)
    for v in (SINTEL, TEARS): p.do("choose", v); p.plays(v)
    p.js("window.__limaYT.previous()"); p.plays(SINTEL)  # A press while the page loads is lost.
    p.js("window.__limaYT.seek(0)"); p.js("window.__limaYT.previous()"); p.plays(BUNNY)
@scenario("connects, goes and connects again quickly")
def _(p):
    p.last(BUNNY, 60, 634); p.launch(); time.sleep(5)
    for _ in range(3): p.do("connect"); time.sleep(0.7); p.do("route-gone"); time.sleep(0.7)
    p.do("connect"); p.plays(BUNNY); time.sleep(5); p.plays(BUNNY)
@scenario("signal lost while playing for 30 s: it plays on")
def _(p): play(p); p.do("offline", "on"); time.sleep(30); p.do("offline", "off"); p.plays(BUNNY, within=60)
@scenario("iOS ends the page three times while playing in the background")
def _(p):
    play(p); p.leave()
    for _ in range(3): p.leave_again(); p.do("kill-page"); time.sleep(1); p.plays(BUNNY, within=40)
@scenario("paused in the background, play again a while later")
def _(p): play(p); p.leave(); p.js("window.__limaYT.pause()"); time.sleep(4); p.launch(); p.js("window.__limaYT.play()"); p.plays(BUNNY)

LINES = 7
def main():
    global LINES
    if "--trace" in sys.argv: sys.argv.remove("--trace"); LINES = 60
    phone, words = Phone(sys.argv[1]), sys.argv[2:]
    share = next((w for w in words if w.startswith("--share=")), None)
    words = [w for w in words if w != share]
    names = [n for n in SCENARIOS if not words or any(w in n for w in words)]
    if share: k, of = map(int, share[8:].split("/")); names = names[k::of]
    failed = 0
    for name in names:
        phone.close(); phone.forget(); phone.trace = []
        began = time.time()
        try: SCENARIOS[name](phone); line = f"ok    {name}"
        except Failed as why:
            failed += 1; line = f"FAIL  {name}: {why}\n" + "\n".join("        " + t[:230] for t in phone.trace[-LINES:])
        except (KeyError, TypeError) as why: failed += 1; line = f"FAIL  {name}: no state ({why!r})\n" + "\n".join("        " + t[:230] for t in phone.trace[-LINES:])
        print(f"{line}  ({time.time() - began:.0f}s)", flush=True)
    phone.do("offline", "off", wait=2); phone.close()
    print(f"{len(names) - failed} of {len(names)} passed", flush=True)
    sys.exit(bool(failed))
if __name__ == "__main__": main()
