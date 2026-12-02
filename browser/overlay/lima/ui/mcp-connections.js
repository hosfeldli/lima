import { bridge, call, el, errorText } from "./lib.js";
import { buildSchemaForm } from "./schema-form.sys.mjs";

const MCP_OPERATIONS = { inspect: "mcp.connection.inspect", tool: "mcp.connection.tool", resource: "mcp.connection.resource" };

export function mcpConnectionSettings() {
  const root = el("div", { class: "mcp-connections" });
  const list = el("div", { class: "mcp-connection-list" });
  const details = el("div", {});
  const status = el("p", { class: "muted", role: "status" });
  const cancel = el("button", { class: "ghost", text: "Cancel Request", hidden: true });
  const create = el("details", {}, el("summary", { text: "Add MCP Connection" }));
  const name = el("input", { required: true, maxlength: 80 });
  const transport = el("select", { "aria-label": "Transport" }, el("option", { value: "http", text: "Remote HTTP" }),
    el("option", { value: "stdio", text: "Local program" }));
  const endpoint = el("input", { type: "url", required: true, placeholder: "https://example.com/mcp" });
  const token = el("input", { type: "password", autocomplete: "off" });
  const executable = el("input", { placeholder: "/path/to/mcp-server" });
  const argumentsField = el("textarea", { rows: 3, placeholder: "One argument per line" });
  const remote = el("div", { class: "mcp-form" }, el("label", {}, "Endpoint", endpoint), el("label", {}, "Bearer token", token));
  const local = el("div", { class: "mcp-form", hidden: true }, el("label", {}, "Executable", executable),
    el("button", { class: "ghost", type: "button", text: "Choose Executable…", onclick: async () => {
      try { executable.value = await bridge.browser("mcpPickProgram", {}) || executable.value; }
      catch (error) { status.textContent = errorText(error); }
    } }),
    el("label", {}, "Arguments", argumentsField),
    el("small", { class: "muted", text: "Lima starts this program when you connect or run a tool." }));
  const mode = () => {
    const isLocal = transport.value === "stdio";
    endpoint.disabled = token.disabled = isLocal;
    local.hidden = !isLocal;
    executable.disabled = argumentsField.disabled = !isLocal;
    executable.required = isLocal;
    remote.hidden = isLocal;
  };
  transport.onchange = mode;
  mode();
  const form = el("form", { class: "mcp-form" }, el("label", {}, "Name", name), el("label", {}, "Transport", transport),
    remote, local, el("button", { type: "submit", text: "Add Connection" }));
  create.append(form);
  root.append(list, create, status, cancel, details);
  let running;

  async function request(operation, params) {
    if (running) return;
    const id = crypto.randomUUID();
    running = id;
    cancel.hidden = false;
    status.textContent = "Contacting server…";
    try {
      const result = await call(MCP_OPERATIONS[operation], { ...params, requestId: id });
      status.textContent = "Request complete";
      return result;
    } catch (error) {
      status.textContent = errorText(error);
    } finally {
      running = null;
      cancel.hidden = true;
    }
  }
  cancel.onclick = () => running && call("mcp.connection.cancel", { requestId: running }).catch(error => { status.textContent = errorText(error); });

  async function inspect(connection, selected) {
    const result = await request("inspect", { id: connection.id });
    if (!result) return;
    const output = el("pre", { class: "mcp-code", hidden: true });
    const toolFields = el("div", {});
    const show = value => { if (value !== undefined) { output.textContent = JSON.stringify(value, null, 2); output.hidden = false; } };
    const tools = el("select", { "aria-label": "MCP tool" }, el("option", { value: "", text: "Choose a tool…" }),
      result.tools.map(tool => el("option", { value: tool.name, text: tool.title || tool.name })));
    tools.onchange = () => {
      const tool = result.tools.find(entry => entry.name === tools.value);
      if (!tool) { toolFields.replaceChildren(); return; }
      // The same plain form ⌘K shows: nobody types JSON.
      const form = buildSchemaForm(document, tool.inputSchema ?? { type: "object", properties: {} }, { idPrefix: "mcp-form" });
      let pinned = (connection.pinned ?? []).includes(tool.name);
      const pin = el("button", { type: "button", class: "ghost", text: pinned ? "Unpin Tool" : "Pin Tool", onclick: async () => {
        pin.disabled = true;
        try {
          connection.pinned = await call("mcp.connection.pin", { id: connection.id, name: tool.name, pinned: !pinned });
          pinned = connection.pinned.includes(tool.name);
          pin.textContent = pinned ? "Unpin Tool" : "Pin Tool";
        } catch (error) { status.textContent = errorText(error); }
        finally { pin.disabled = false; }
      } });
      const inputs = el("form", { class: "mcp-form" }, tool.description ? el("p", { class: "muted", text: tool.description }) : null,
        form.node, el("div", { class: "row" }, el("button", { type: "submit", text: "Run Tool" }), pin));
      inputs.onsubmit = async event => {
        event.preventDefault();
        try {
          if (!form.check()) return;
          show(await request("tool", { id: connection.id, name: tool.name, arguments: form.read() }));
        } catch (error) { status.textContent = errorText(error); }
      };
      toolFields.replaceChildren(inputs);
    };
    details.replaceChildren(el("h3", { text: result.server?.title || result.server?.name || connection.name }),
      el("p", { class: "muted", text: "Protocol " + result.version }),
      result.tools.length ? el("div", {}, tools, toolFields) : null,
      result.resources.length ? el("details", {}, el("summary", { text: "Resources" }),
        result.resources.map(resource => el("button", { class: "ghost", text: resource.title || resource.name || resource.uri,
          onclick: async () => show(await request("resource", { id: connection.id, uri: resource.uri })) }))) : null,
      output);
    if (selected) {
      tools.value = selected;
      tools.onchange();
    }
  }

  async function refresh() {
    const connections = await call("mcp.connection.list");
    list.replaceChildren(...connections.map(connection => el("div", { class: "row" },
      el("span", { class: "grow", text: connection.name }),
      el("button", { class: "ghost", text: "Connect", onclick: () => inspect(connection).catch(error => { status.textContent = errorText(error); }) }),
      el("button", { class: "ghost", text: "Remove", onclick: async () => {
        if (!confirm("Remove “" + connection.name + "” and its saved credential?")) return;
        try {
          await call("mcp.connection.remove", { id: connection.id });
          details.replaceChildren();
          await refresh();
        } catch (error) { status.textContent = errorText(error); }
      } }))));
    return connections;
  }
  form.onsubmit = async event => {
    event.preventDefault();
    try {
      const config = transport.value === "stdio"
        ? { executable: executable.value, arguments: argumentsField.value.split("\n").filter(Boolean) }
        : { endpoint: endpoint.value, token: token.value };
      await call("mcp.connection.add", { name: name.value, transport: transport.value, ...config });
      form.reset();
      mode();
      create.open = false;
      await refresh();
    } catch (error) { status.textContent = errorText(error); }
  };
  refresh().then(connections => {
    const params = new URLSearchParams(location.search);
    const connection = connections.find(item => item.id === params.get("connection"));
    const tool = params.get("mcpTool");
    if (connection && tool) return inspect(connection, tool);
  }).catch(error => { status.textContent = errorText(error); });
  return root;
}
