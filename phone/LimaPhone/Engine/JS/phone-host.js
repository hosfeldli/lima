// The module host's page script (Engine/ModuleHost.swift). Lima's own modules
// load from lima-module://lima/shared/ as real ES modules, unchanged; the
// phone's glue modules (phone-*.js) sit beside this file and import them.
const loaded = new Map();
const load = name => {
  if (!/^[\w.-]+\.(m?js)$/.test(name)) throw new Error(`No module ${name}`);
  if (!loaded.has(name)) loaded.set(name, import(name.startsWith("phone-") ? `./${name}` : `./shared/${name}`));
  return loaded.get(name);
};

window.limaCall = async (module, name, args) => {
  const exports = await load(module);
  const fn = exports[name];
  if (typeof fn !== "function") throw new Error(`${module} has no function ${name}`);
  const result = await fn(...JSON.parse(args));
  return JSON.stringify(result === undefined ? null : result);
};

window.webkit.messageHandlers.limaReady.postMessage(true);
