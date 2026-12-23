// What a dev server does before the app: Fast Refresh joins (or makes) the hook.
import * as Refresh from "react-refresh/runtime";
Refresh.injectIntoGlobalHook(window);
/** For the importer to use, so that a bundler keeps this module. */
export const joined = true;
