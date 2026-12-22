import process from "node:process";
import { controlledOfflineToolKey, OFFLINE_TOOLING_ENV } from "./offline-tooling.mjs";

for (const name of Object.keys(process.env)) {
  if (controlledOfflineToolKey(name)) delete process.env[name];
}
Object.assign(process.env, OFFLINE_TOOLING_ENV);
