import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-browser-release-sync";
export const version = "quickjs-emscripten 0.32.0 (singlefile-browser-release-sync)";
export function loadQuickJS() { return newQuickJSWASMModuleFromVariant(variant); }
export { shouldInterruptAfterDeadline };
