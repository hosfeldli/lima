import assert from "node:assert/strict";
import test from "node:test";
import { chatMarkers, duration, editedFiles, summarizeSteps } from "../overlay/lima/ui/chat-activity.sys.mjs";

const cwd = "/Users/me/project";
const step = (tool, input) => ({ tool: `${tool}: ${JSON.stringify(input)}` });

test("work is summed up in the order it started", () => {
  const steps = [step("Bash", { command: "ls" }), step("Edit", { file_path: `${cwd}/a.js` }), step("Bash", { command: "npm test" }),
    step("Edit", { file_path: `${cwd}/a.js` }), step("Write", { file_path: `${cwd}/b.js` })];
  assert.equal(summarizeSteps(steps, { cwd }), "Ran 2 commands and edited 2 files");
  assert.equal(summarizeSteps([step("Read", { file_path: `${cwd}/a.js` })], { cwd }), "Read 1 file");
  assert.equal(summarizeSteps([step("WebFetch", { url: "https://a.example/x" }), step("WebFetch", { url: "https://a.example/x" })]), "Reviewed 1 webpage");
  assert.equal(summarizeSteps([step("mcp__lima__agent_spawn", { name: "x" })]), "Started 1 agent");
  assert.equal(summarizeSteps([{ tool: "Mystery" }, { tool: "Mystery" }]), "2 steps");
  assert.equal(summarizeSteps([]), "");
});

test("only edits of files in the project are listed, once each", () => {
  const steps = [step("Edit", { file_path: `${cwd}/src/a.js` }), step("MultiEdit", { file_path: `${cwd}/src/a.js` }),
    step("Read", { file_path: `${cwd}/read.js` }), step("Write", { file_path: "/etc/hosts" }), step("Write", { file_path: `${cwd}/../up.js` }),
    step("Bash", { command: "rm src/c.js" }), { tool: `file_change: ${cwd}/b.swift, ${cwd}/c.swift` }];
  assert.deepEqual(editedFiles(steps, { cwd }), ["src/a.js", "b.swift", "c.swift"]);
});

test("markers skip short chats and queued messages", () => {
  const message = (id, role, extra = {}) => ({ id, role, text: `text ${id}`, status: "complete", ...extra });
  assert.deepEqual(chatMarkers([message("a", "user"), message("b", "assistant")]), []);
  const markers = chatMarkers([message("a", "user"), message("b", "assistant", { steps: [{ tool: "Bash" }] }), message("c", "user"),
    message("d", "assistant", { status: "failed", text: "", error: { message: "It broke" } }), message("e", "user"),
    message("f", "assistant", { status: "failed", error: { kind: "cancelled" } }), message("g", "assistant", { status: "streaming" }),
    message("h", "user", { status: "queued" })]);
  assert.deepEqual(markers.map(marker => marker.kind), ["user", "work", "user", "error", "user", "reply", "active"]);
  assert.equal(markers[3].label, "Failed: It broke");
});

test("durations", () => {
  assert.deepEqual([0, 59_000, 139_000, 3_720_000].map(duration), ["0s", "59s", "2m 19s", "1h 2m"]);
});
