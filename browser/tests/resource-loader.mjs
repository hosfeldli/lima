// Lets Node tests import Lima's chrome modules: resource://lima/ and
// resource://lima-ui/ map to browser/overlay/lima/. Register it, set up the
// small globals a module touches at load (ChromeUtils, Services), then import
// the module dynamically:
//
//   import { register } from "node:module";
//   register("./resource-loader.mjs", import.meta.url);
//   const { haptic } = await import("../overlay/lima/LimaHaptics.sys.mjs");
const overlay = new URL("../overlay/lima/", import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("resource://lima-ui/")) return { url: overlay + "ui/" + specifier.slice("resource://lima-ui/".length), shortCircuit: true };
  if (specifier.startsWith("resource://lima/")) return { url: overlay + specifier.slice("resource://lima/".length), shortCircuit: true };
  return next(specifier, context);
}
