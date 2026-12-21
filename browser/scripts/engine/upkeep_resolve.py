#!/usr/bin/env python3
"""Upkeep's conflict ladder: move lima-gecko onto a new Firefox tag and settle what it can.

  rung 1  git's own merge with histogram diffs and zdiff3 conflicts
  rung 2  git rerere: fixes recorded on lima/rerere (a beta's fix replays on release day)
  rung 3  Mergiraf (syntax-aware), only where it leaves no conflict at all
  rung 4  a coding agent (`--agent-cmd`), boxed in: it may only replace the
          conflict blocks of the conflicted files; anything else it touches is
          thrown away and the file stays with the owner

Each stop of the rebase (or the merge) goes down the ladder file by file. A
settled file is staged; when every file at a stop is settled the rebase
continues, and the next stop goes down the ladder again. A file no rung
settles leaves the operation stopped for the owner.

  upkeep_resolve.py run <lima-gecko> --tag T --base B [--mode rebase|merge]
        [--mergiraf BIN] [--agent-cmd CMD] [--report FILE]
                     exit 0: done, 2: files left for the owner (report lists them)
  upkeep_resolve.py plan --tags FILE --next-on T --release-on T [--requested T]
                     print what the watch may rebase, most urgent first:
                     tag, branch, base, source (tab-separated)
  upkeep_resolve.py mode <branch> <base> <tag>
                     print "merge" for a point release on lima/release, else "rebase"
  upkeep_resolve.py claude-agent [--claude BIN] [--model claude-opus-5-5]
                     rung 4 as an --agent-cmd: Claude Code with only Read and
                     Edit, Edit allowed only on the conflicted files, no shell,
                     no web, no MCP; needs ANTHROPIC_API_KEY
  upkeep_resolve.py rerere-load <lima-gecko> [--ref origin/lima/rerere]
                     copy the recorded fixes into .git/rr-cache (a missing ref is fine)
  upkeep_resolve.py rerere-save <lima-gecko> [--ref origin/lima/rerere] [--branch lima/rerere] [-m MSG]
                     commit .git/rr-cache onto the ref as local branch lima/rerere
                     (created as an orphan when the ref is missing); never pushes
  upkeep_resolve.py rerere-bootstrap <lima-gecko> [--ref origin/lima/rerere]
                     create local lima/rerere with only a README if the fork has
                     none; push it yourself (`git push origin lima/rerere`)

The agent command is run with the repository as its working directory and
UPKEEP_FILES (newline-separated paths), UPKEEP_CONTEXT (a file describing the
stop) in its environment. Its result counts toward the report's
agentChangedLines and always marks the report "agentUsed", which tier.py turns
into tier C: an agent's resolution is never shipped without the owner.
"""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile

MARKER = re.compile(r"^(?:<{7}|={7}|>{7}|\|{7})(?: |$)", re.M)
# Lines git writes for a conflict: <<<<<<< ours, ||||||| base, =======, >>>>>>> theirs.
OPEN, BASE, MID, CLOSE = "<" * 7, "|" * 7, "=" * 7, ">" * 7
# Mergiraf only where it parses the language; moz.build and *.configure are Python.
MERGIRAF_LANGUAGE = {"moz.build": "python", ".mozbuild": "python", ".configure": "python"}
MERGIRAF_SUFFIXES = {".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".c", ".h", ".cc", ".hh", ".cpp", ".hpp",
                     ".cxx", ".hxx", ".rs", ".py", ".json", ".toml", ".yml", ".yaml", ".xhtml",
                     ".xml", ".html", ".htm", ".java", ".kt", ".ini", ".properties", ".md", ".sh"}
MAX_STOPS = 400
AGENT_BUDGET_USD = "5"  # per stop; Claude Code stops the agent when it is spent
README = """# lima/rerere

Conflict fixes git rerere recorded while upkeep moved lima-gecko onto new
Firefox tags. `rr-cache/` is copied into `.git/rr-cache` before each rebase,
so a fix made for a beta replays when the same conflict comes back on release
day. Written only by upkeep (browser/scripts/engine/upkeep_resolve.py in
hosfeldli/lima); never merged anywhere.
"""


class GitError(RuntimeError):
    pass


def git(repo, *args, check=True, env=None, input=None):
    proc = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, env=env, input=input)
    if check and proc.returncode:
        raise GitError(f"git {' '.join(args)} failed ({proc.returncode}): {proc.stderr.strip()}")
    return proc


def git_dir(repo):
    return Path(git(repo, "rev-parse", "--absolute-git-dir").stdout.strip())


def configure(repo):
    """Rung 1's settings, and rerere on without auto-staging (the ladder stages what it checked)."""
    # A blobless clone fetches each missing blob on demand, and every one of
    # those fetches would otherwise start a background repack.
    for key, value in (("diff.algorithm", "histogram"), ("merge.conflictStyle", "zdiff3"),
                       ("rerere.enabled", "true"), ("rerere.autoUpdate", "false"),
                       ("gc.auto", "0"), ("maintenance.auto", "false")):
        git(repo, "config", key, value)


def has_markers(text):
    return bool(MARKER.search(text))


def mergiraf_language(path):
    name = Path(path).name
    if name in MERGIRAF_LANGUAGE:
        return MERGIRAF_LANGUAGE[name]
    suffix = Path(path).suffix
    if suffix in MERGIRAF_LANGUAGE:
        return MERGIRAF_LANGUAGE[suffix]
    return "" if suffix in MERGIRAF_SUFFIXES else None


def split_conflicts(text):
    """[(kept text, None), (None, conflict block), ...] for a file with git's markers.

    Raises ValueError for a marker out of order: such a file isn't a plain conflict."""
    parts, keep, block, state = [], [], [], None
    for line in text.splitlines(keepends=True):
        word = line[:7]
        tail = line[7:8]
        is_marker = word in (OPEN, BASE, MID, CLOSE) and tail in ("", " ", "\n", "\r")
        if state is None:
            if is_marker and word == OPEN:
                parts.append(("".join(keep), None))
                keep, block, state = [], [line], OPEN
            elif is_marker:
                raise ValueError(f"stray {word} outside a conflict")
            else:
                keep.append(line)
            continue
        block.append(line)
        if not is_marker:
            continue
        order = {OPEN: (BASE, MID), BASE: (MID,), MID: (CLOSE,)}[state]
        if word not in order:
            raise ValueError(f"{word} after {state}")
        state = word
        if word == CLOSE:
            parts.append((None, "".join(block)))
            block, state = [], None
    if state is not None:
        raise ValueError("conflict without its closing marker")
    parts.append(("".join(keep), None))
    return parts


def agent_edit_problem(before, after):
    """Why `after` isn't `before` with only its conflict blocks replaced, or None.

    Every line outside a conflict must survive, in order: the first kept
    stretch starts the file, the last ends it, and each conflict block's
    replacement sits between its neighbours."""
    if has_markers(after):
        return "conflict markers are left"
    try:
        parts = split_conflicts(before)
    except ValueError as error:
        return f"the conflicted file isn't plain ({error})"
    kept = [text for text, block in parts if block is None]
    if len(kept) < 2:
        return "the file had no conflict"
    if not after.startswith(kept[0]) or not after.endswith(kept[-1]) or len(kept[0]) + len(kept[-1]) > len(after):
        return "text outside the conflicts changed"
    at = len(kept[0])
    stop = len(after) - len(kept[-1])
    for text in kept[1:-1]:
        found = after.find(text, at, stop) if text else at
        if found < 0:
            return "text outside the conflicts changed"
        at = found + len(text)
    return None


def changed_lines(before, after):
    """Lines the agent wrote in place of the conflict blocks."""
    kept = sum(len(text.splitlines()) for text, block in split_conflicts(before) if block is None)
    return max(0, len(after.splitlines()) - kept)


def in_progress(repo):
    gd = git_dir(repo)
    if (gd / "rebase-merge").is_dir() or (gd / "rebase-apply").is_dir():
        return "rebase"
    if (gd / "MERGE_HEAD").is_file():
        return "merge"
    return None


def unmerged(repo):
    out = git(repo, "diff", "--name-only", "-z", "--diff-filter=U").stdout
    return sorted({path for path in out.split("\0") if path})


def rerere_remaining(repo):
    return set(git(repo, "rerere", "remaining").stdout.split("\n")) - {""}


def stopped_at(repo, op):
    gd = git_dir(repo)
    head = gd / ("REBASE_HEAD" if op == "rebase" else "MERGE_HEAD")
    sha = head.read_text().split()[0] if head.is_file() else ""
    subject = git(repo, "log", "-1", "--format=%s", sha).stdout.strip() if sha else ""
    return sha, subject


def both_sides(repo, path):
    """True when the index holds ours and theirs (a content conflict rerere can record)."""
    stages = {line.split()[2] for line in git(repo, "ls-files", "-u", "--", path).stdout.splitlines() if line}
    return {"2", "3"} <= stages


def read(repo, path):
    file = Path(repo) / path
    return file.read_text(errors="surrogateescape") if file.is_file() and not file.is_symlink() else None


def write(repo, path, text):
    (Path(repo) / path).write_text(text, errors="surrogateescape")


def try_mergiraf(repo, path, mergiraf):
    language = mergiraf_language(path)
    if not mergiraf or language is None:
        return False
    # `mergiraf solve` refuses zdiff3 conflicts, so merge the three index
    # stages instead; the conflicted file in the work tree stays as git wrote it
    # unless Mergiraf settles every conflict.
    stages = {}
    for line in git(repo, "ls-files", "-u", "-z", "--", path).stdout.split("\0"):
        if line:
            meta, _ = line.split("\t", 1)
            _, sha, stage = meta.split()
            stages[stage] = sha
    if set(stages) != {"1", "2", "3"}:
        return False
    with tempfile.TemporaryDirectory(prefix="upkeep-mergiraf-") as folder:
        names = []
        for stage, label in (("1", "base"), ("2", "ours"), ("3", "theirs")):
            file = Path(folder) / label
            file.write_bytes(subprocess.run(["git", "-C", str(repo), "cat-file", "blob", stages[stage]],
                                            capture_output=True, check=True).stdout)
            names.append(str(file))
        out = Path(folder) / "out"
        args = [mergiraf, "merge", *names, "-o", str(out), "-p", path]
        if language:
            args += ["-L", language]
        proc = subprocess.run(args, capture_output=True, text=True)
        if proc.returncode or not out.is_file():
            return False
        merged = out.read_text(errors="surrogateescape")
    if has_markers(merged):
        return False
    write(repo, path, merged)
    return True


def worktree_state(repo, skip):
    """Every changed or untracked path outside `skip`, with its content hash."""
    out = git(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all").stdout
    paths = sorted({entry[3:] for entry in out.split("\0") if len(entry) > 3} - set(skip))
    state = {}
    for path in paths:
        full = Path(repo) / path
        state[path] = git(repo, "hash-object", "--", path).stdout.strip() if full.is_file() else "-"
    return state


def write_context(repo, op, sha, files, folder, tag, base):
    lines = [f"# Upkeep conflict: {op} onto {tag}", ""]
    if sha:
        lines += ["The commit being applied:", "", "```", git(repo, "show", "-s", "--format=%H%n%B", sha).stdout, "```", ""]
        for path in files:
            patch = git(repo, "show", "--format=", sha, "--", path, check=False).stdout
            lines += [f"Its change to {path}:", "", "```diff", patch[:20000], "```", ""]
    for path in files:
        upstream = git(repo, "diff", base, tag, "--", path, check=False).stdout
        lines += [f"Firefox's change to {path} from {base} to {tag}:", "", "```diff", upstream[:20000], "```", ""]
    context = Path(folder) / "context.md"
    context.write_text("\n".join(lines))
    return context


def try_agent(repo, files, agent_cmd, op, sha, tag, base, log):
    """Run the agent once for every file left at this stop; keep only edits inside the conflicts."""
    before = {path: read(repo, path) for path in files}
    for path, text in before.items():
        if text is None or not has_markers(text):
            log(f"  rung 4 skips {path}: no conflict markers to resolve (a delete or rename conflict)")
    targets = [path for path, text in before.items() if text is not None and has_markers(text)]
    if not targets:
        return {}, 0
    outside = worktree_state(repo, targets)
    with tempfile.TemporaryDirectory(prefix="upkeep-agent-") as folder:
        context = write_context(repo, op, sha, targets, folder, tag, base)
        env = dict(os.environ, UPKEEP_FILES="\n".join(targets), UPKEEP_CONTEXT=str(context))
        proc = subprocess.run(agent_cmd, shell=True, cwd=repo, env=env)
        if proc.returncode:
            log(f"  rung 4: the agent exited {proc.returncode}")
    if worktree_state(repo, targets) != outside:
        # It reached outside its files: nothing it did can be trusted.
        log("  rung 4: the agent changed files outside the conflicts; discarding all of it")
        for path, text in before.items():
            if text is not None:
                write(repo, path, text)
        restore_outside(repo, outside)
        return {}, 0
    settled, lines = {}, 0
    for path in targets:
        after = read(repo, path)
        problem = "the file is gone" if after is None else agent_edit_problem(before[path], after)
        if problem:
            log(f"  rung 4 rejected for {path}: {problem}")
            write(repo, path, before[path])
            continue
        settled[path] = after
        lines += changed_lines(before[path], after)
    return settled, lines


AGENT_PROMPT = """\
You are resolving git conflicts while Lima's fork of Firefox (lima-gecko) moves
onto a new Firefox tag. Only these files have conflicts:

{files}

Read {context} first: it has the commit being applied, its change to each
file, and Firefox's own change to each file. In a rebase, the side above the
||||||| marker is Firefox (with the Lima commits already applied) and the side
below ======= is the Lima or Zen commit being applied; in a merge it is the
other way round.

Rules:
- Edit only the text between <<<<<<< and >>>>>>> (and remove those markers).
  Every line outside a conflict block must stay exactly as it is; an edit
  outside a block makes the whole file go to a person instead.
- Keep both intents: Firefox's change and the Lima/Zen commit's change. Don't
  add features, comments or clean-ups.
- If you aren't sure what a block should be, leave that file untouched.
- Don't explain; just make the edits.
"""


def claude_args(claude, files, context, model):
    """The Claude Code command line for rung 4: Read and Edit only, Edit only on the conflicted files."""
    prompt = AGENT_PROMPT.format(files="\n".join(f"- {path}" for path in files), context=context)
    # Read only the work tree and the context folder (never /proc or the
    # runner's files, where the API key could be read); everything not allowed
    # here is refused without asking.
    folder = Path(context).parent.as_posix().lstrip("/")
    allowed = ",".join(["Read(./**)", f"Read(//{folder}/**)"] + [f"Edit(./{path})" for path in files])
    return [claude, "--print", prompt, "--bare", "--model", model, "--tools", "Read,Edit",
            "--allowedTools", allowed, "--permission-mode", "dontAsk", "--permission-prompts", "none",
            "--strict-mcp-config", "--add-dir", str(Path(context).parent), "--max-budget-usd", AGENT_BUDGET_USD,
            "--no-session-persistence", "--output-format", "json"]


def claude_agent(claude, model):
    """Run Claude Code on the stop the resolver described in UPKEEP_FILES and UPKEEP_CONTEXT."""
    files = [path for path in os.environ["UPKEEP_FILES"].split("\n") if path]
    if not os.environ.get("ANTHROPIC_API_KEY"):
        print("rung 4: ANTHROPIC_API_KEY isn't set; skipping the agent", file=sys.stderr)
        return 1
    proc = subprocess.run(claude_args(claude, files, os.environ["UPKEEP_CONTEXT"], model), capture_output=True, text=True)
    try:
        result = json.loads(proc.stdout)
    except ValueError:
        print(f"rung 4: Claude Code exited {proc.returncode}: {proc.stderr[-2000:]}", file=sys.stderr)
        return proc.returncode or 1
    # Claude Code exits 0 even when the API refused it; the result says so.
    print(f"rung 4: {result.get('num_turns', '?')} turns, ${result.get('total_cost_usd', 0):.2f}, "
          f"{result.get('terminal_reason') or result.get('subtype')}", file=sys.stderr)
    if result.get("is_error"):
        print(f"rung 4: {str(result.get('result', ''))[:500]}", file=sys.stderr)
        return 1
    return proc.returncode


def restore_outside(repo, outside):
    """Put back anything the agent touched outside its files.

    Tracked files come back from the index (which holds every file this stop
    already settled), new files are removed."""
    now = worktree_state(repo, [])
    for path in {p for p in set(now) | set(outside) if now.get(p) != outside.get(p)}:
        if git(repo, "ls-files", "--error-unmatch", "--", path, check=False).returncode:
            (Path(repo) / path).unlink(missing_ok=True)
        else:
            git(repo, "checkout", "--", path, check=False)


def settle_stop(repo, op, args, report, log):
    """Take one stop down rungs 2-4. Returns the paths still left."""
    sha, subject = stopped_at(repo, op)
    files = unmerged(repo)
    stop = {"commit": sha, "subject": subject, "files": []}
    report["stops"].append(stop)
    if not files:
        return []
    remaining = rerere_remaining(repo)
    left = []
    for path in files:
        entry = {"path": path, "rung": None}
        stop["files"].append(entry)
        text = read(repo, path)
        if path not in remaining and both_sides(repo, path) and text is not None and not has_markers(text):
            entry["rung"] = 2
        elif text is not None and has_markers(text) and try_mergiraf(repo, path, args.mergiraf):
            entry["rung"] = 3
        else:
            left.append(entry)
            continue
        git(repo, "add", "--sparse", "--", path)
    if left and args.agent_cmd:
        report["agentUsed"] = True
        settled, lines = try_agent(repo, [e["path"] for e in left], args.agent_cmd, op, sha, args.tag, args.base, log)
        report["agentChangedLines"] += lines
        for entry in left:
            if entry["path"] in settled:
                entry["rung"] = 4
                git(repo, "add", "--sparse", "--", entry["path"])
        left = [entry for entry in left if entry["rung"] is None]
    for entry in stop["files"]:
        log(f"  {entry['path']}: {'rung %d' % entry['rung'] if entry['rung'] else 'left for the owner'}")
    return [entry["path"] for entry in left]


def proceed(repo, op):
    """Finish the current stop. True when git took it (it may have stopped again)."""
    head = git(repo, "rev-parse", "HEAD").stdout.strip()
    if op == "rebase":
        proc = git(repo, "-c", "core.editor=true", "rebase", "--continue", check=False)
    else:
        proc = git(repo, "-c", "core.editor=true", "commit", "--no-edit", check=False)
    moved = git(repo, "rev-parse", "HEAD").stdout.strip() != head
    return proc.returncode == 0 or moved or bool(unmerged(repo)), proc


def run(args, log=lambda message: print(message, file=sys.stderr)):
    repo = Path(args.repo)
    configure(repo)
    report = {"mode": args.mode, "tag": args.tag, "base": args.base, "stops": [], "left": [],
              "agentUsed": False, "agentChangedLines": 0, "settled": {"2": 0, "3": 0, "4": 0}}
    if args.mode == "merge":
        start = git(repo, "merge", "--no-ff", "--no-edit", "-m", f"Merge Firefox {args.tag}", args.tag, check=False)
    else:
        start = git(repo, "rebase", "--empty=drop", "--onto", args.tag, args.base, check=False)
    if start.returncode and not in_progress(repo):
        raise GitError(f"{args.mode} onto {args.tag} failed before any conflict: {start.stderr.strip()}")
    for _ in range(MAX_STOPS):
        op = in_progress(repo)
        if not op:
            break
        log(f"stop {len(report['stops']) + 1} ({op}) at {stopped_at(repo, op)[1] or '?'}")
        left = settle_stop(repo, op, args, report, log)
        if left:
            report["left"] = left
            break
        took, proc = proceed(repo, op)
        if not took:
            raise GitError(f"{op} --continue failed with nothing left to resolve: {proc.stderr.strip()}")
    else:
        raise GitError(f"more than {MAX_STOPS} stops")
    for stop in report["stops"]:
        for entry in stop["files"]:
            if entry["rung"]:
                report["settled"][str(entry["rung"])] += 1
    if args.report:
        Path(args.report).write_text(json.dumps(report, indent=2) + "\n")
    return report


def mode_for(branch, base, tag):
    """A point release on lima/release descends from its release tag: merge it, don't rebase."""
    point = re.fullmatch(r"(FIREFOX_\d+_\d+)_\d+_RELEASE", tag)
    if branch == "lima/release" and point and (base == point.group(1) + "_RELEASE" or base.startswith(point.group(1) + "_")):
        return "merge"
    return "rebase"


RELEASE = re.compile(r"FIREFOX_(\d+)_(\d+)(?:_(\d+))?_RELEASE")
BETA = re.compile(r"FIREFOX_(\d+)_0b(\d+)_RELEASE")
CANDIDATE = re.compile(r"FIREFOX_(\d+)_0_BUILD(\d+)")


def version(tag):
    """A sortable (major, minor, patch, stage, number) for a Firefox tag, or None.

    `sort -V` puts FIREFOX_162_0_RELEASE after FIREFOX_162_0_1_RELEASE, so the
    watch can't use it: a point release would never look newest."""
    if match := RELEASE.fullmatch(tag or ""):
        major, minor, patch = match.groups()
        return (int(major), int(minor), int(patch or 0), 3, 0)
    if match := CANDIDATE.fullmatch(tag or ""):
        return (int(match.group(1)), 0, 0, 2, int(match.group(2)))
    if match := BETA.fullmatch(tag or ""):
        return (int(match.group(1)), 0, 0, 1, int(match.group(2)))
    return None


def plan(tags, next_on, release_on):
    """What the watch may rebase, most urgent first: [(tag, branch, base, source)].

    branch is where the result belongs (and the pull request's base), source
    the branch that is rebased: until lima/next exists, betas start from
    lima/release. Only tags newer than what the branch is on qualify."""
    tags = set(tags)
    on_release = version(release_on)
    out = []
    if on_release is None:
        return out
    releases = [t for t in tags if RELEASE.fullmatch(t)]
    if releases:
        newest = max(releases, key=version)
        if version(newest) > on_release:
            out.append((newest, "lima/release", release_on, "lima/release"))
    candidates = [t for t in tags if CANDIDATE.fullmatch(t)]
    if candidates:
        newest = max(candidates, key=version)
        released = f"FIREFOX_{CANDIDATE.fullmatch(newest).group(1)}_0_RELEASE"
        # Once the release is tagged it is the release above, not its candidate.
        if released not in tags and version(newest) > on_release:
            out.append((newest, "lima/release", release_on, "lima/release"))
    betas = [t for t in tags if BETA.fullmatch(t)]
    if betas:
        newest = max(betas, key=version)
        if next_on and version(next_on) and version(newest) > version(next_on) and version(newest) > on_release:
            out.append((newest, "lima/next", next_on, "lima/next"))
        elif not next_on and version(newest) > on_release:
            out.append((newest, "lima/next", release_on, "lima/release"))
    return out


def requested(tag, next_on, release_on):
    """The (tag, branch, base, source) for a manual run."""
    if BETA.fullmatch(tag):
        return (tag, "lima/next", next_on, "lima/next") if next_on else (tag, "lima/next", release_on, "lima/release")
    return (tag, "lima/release", release_on, "lima/release")


def ref_exists(repo, ref):
    return git(repo, "rev-parse", "--verify", "--quiet", ref + "^{commit}", check=False).returncode == 0


def rerere_load(repo, ref):
    cache = git_dir(repo) / "rr-cache"
    if not ref_exists(repo, ref):
        return 0
    listing = git(repo, "ls-tree", "-r", "-z", "--format=%(objectname) %(path)", ref, "--", "rr-cache").stdout
    count = 0
    for entry in filter(None, listing.split("\0")):
        sha, path = entry.split(" ", 1)
        target = cache.parent / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(subprocess.run(["git", "-C", str(repo), "cat-file", "blob", sha],
                                          capture_output=True, check=True).stdout)
        count += 1
    return count


def commit_tree(repo, ref, branch, message, files):
    """Commit {path: bytes} as the whole tree of `branch`, on top of `ref` if it exists."""
    with tempfile.TemporaryDirectory() as folder:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(folder) / "index"))
        for path, data in sorted(files.items()):
            sha = subprocess.run(["git", "-C", str(repo), "hash-object", "-w", "--stdin"], input=data,
                                 capture_output=True, check=True).stdout.decode().strip()
            git(repo, "update-index", "--add", "--cacheinfo", f"100644,{sha},{path}", env=env)
        tree = git(repo, "write-tree", env=env).stdout.strip()
    parents = ["-p", ref] if ref_exists(repo, ref) else []
    if parents and git(repo, "rev-parse", ref + "^{tree}").stdout.strip() == tree:
        git(repo, "branch", "-f", branch, ref)
        return None
    commit = git(repo, "commit-tree", tree, *parents, "-m", message).stdout.strip()
    git(repo, "update-ref", f"refs/heads/{branch}", commit)
    return commit


def rerere_files(repo):
    cache = git_dir(repo) / "rr-cache"
    files = {"README.md": README.encode()}
    if cache.is_dir():
        for path in sorted(cache.rglob("*")):
            if path.is_file():
                files["rr-cache/" + path.relative_to(cache).as_posix()] = path.read_bytes()
    return files


def rerere_save(repo, ref, branch, message):
    return commit_tree(repo, ref, branch, message, rerere_files(repo))


def rerere_bootstrap(repo, ref, branch):
    if ref_exists(repo, ref):
        return None
    return commit_tree(repo, ref, branch, "Start lima/rerere: upkeep's recorded conflict fixes", {"README.md": README.encode()})


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("run")
    p.add_argument("repo")
    p.add_argument("--tag", required=True)
    p.add_argument("--base", required=True)
    p.add_argument("--mode", choices=("rebase", "merge"), default="rebase")
    p.add_argument("--mergiraf", default="")
    p.add_argument("--agent-cmd", default="")
    p.add_argument("--report")
    p = sub.add_parser("mode")
    p.add_argument("branch")
    p.add_argument("base")
    p.add_argument("tag")
    p = sub.add_parser("plan")
    p.add_argument("--tags", required=True, help="file with one Firefox tag per line")
    p.add_argument("--next-on", default="")
    p.add_argument("--release-on", default="")
    p.add_argument("--requested", default="")
    p = sub.add_parser("claude-agent")
    p.add_argument("--claude", default="claude")
    p.add_argument("--model", default="claude-opus-5-5")
    for name in ("rerere-load", "rerere-save", "rerere-bootstrap"):
        p = sub.add_parser(name)
        p.add_argument("repo")
        p.add_argument("--ref", default="origin/lima/rerere")
        p.add_argument("--branch", default="lima/rerere")
        p.add_argument("-m", "--message", default="Record conflict fixes")
    args = parser.parse_args(argv[1:])
    if args.command == "mode":
        print(mode_for(args.branch, args.base, args.tag))
        return 0
    if args.command == "plan":
        if args.requested:
            if not re.fullmatch(r"FIREFOX_[0-9A-Za-z_]+", args.requested):
                sys.exit("not a Firefox tag")
            rows = [requested(args.requested, args.next_on, args.release_on)]
        else:
            rows = plan(Path(args.tags).read_text().split(), args.next_on, args.release_on)
        for row in rows:
            print("\t".join(row))
        return 0
    if args.command == "claude-agent":
        return claude_agent(args.claude, args.model)
    if args.command == "rerere-load":
        print(f"{rerere_load(args.repo, args.ref)} recorded-fix files loaded from {args.ref}")
        return 0
    if args.command == "rerere-save":
        commit = rerere_save(args.repo, args.ref, args.branch, args.message)
        print(f"{args.branch} {'at ' + commit if commit else 'unchanged'}")
        return 0
    if args.command == "rerere-bootstrap":
        commit = rerere_bootstrap(args.repo, args.ref, args.branch)
        print(f"created {args.branch} at {commit}; push it with: git push origin {args.branch}" if commit
              else f"{args.ref} exists; nothing to do")
        return 0
    if args.agent_cmd:
        shlex.split(args.agent_cmd)  # fail early on a malformed command
    report = run(args)
    print(json.dumps({k: report[k] for k in ("settled", "left", "agentUsed", "agentChangedLines")}))
    return 2 if report["left"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
