import { fileURLToPath } from "node:url";

import { startupMark } from "./startupTrace.mjs";

const [role, ...forwardedArgs] = process.argv.slice(2);

if (role === "api") {
  startupMark("node_entry");
  startupMark("tsx_loader_ready");
  startupMark("application_import_begin");
  await import("../server/index.ts");
  startupMark("application_import_end");
} else if (role === "ui") {
  const viteBin = fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url));
  process.argv = [process.argv[0], viteBin, ...forwardedArgs];
  startupMark("node_entry");
  startupMark("vite_cli_import_begin");
  await import(viteBin);
  startupMark("vite_cli_import_end");
} else {
  throw new Error("startup-entry requires an api or ui role");
}
