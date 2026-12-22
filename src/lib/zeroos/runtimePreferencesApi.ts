import type {RuntimePreferencesPatch, RuntimePreferencesView} from "../../../shared/contracts/runtimePreferences";
import {boundedJsonRead} from "./boundedJsonRead";

const endpoint = "http://127.0.0.1:8787/runtime/preferences";
/** UIP rev1 N6: transport failures and timeouts show one sentence, never a raw error. */
export const RUNTIME_PREFERENCES_UNREACHABLE = "Runtime settings are unavailable. Check that zeroOS is running, then try again.";

type Body = {ok?:boolean; data?:RuntimePreferencesView; error?:{message?:string}};

async function request(patch?: RuntimePreferencesPatch): Promise<RuntimePreferencesView> {
  let read: {response: Response; body: Body};
  try {
    read = await boundedJsonRead<Body>(
      endpoint, {
        method: patch ? "POST" : "GET",
        cache: "no-store",
        credentials: "include",
        redirect: "error",
        ...(patch ? {headers:{"Content-Type":"application/json"},body:JSON.stringify(patch)} : {}),
      }, {timeoutMs:15_000}, "Runtime settings request",
    );
  } catch {
    throw new Error(RUNTIME_PREFERENCES_UNREACHABLE);
  }
  const {response, body} = read;
  if (response.ok && body.ok && body.data) return body.data;
  // The route answers 403 and 409 with one sentence (server/routes/ram.ts).
  if ((response.status === 403 || response.status === 409) && typeof body?.error?.message === "string"
    && /^[A-Z].*[.!]$/.test(body.error.message)) throw new Error(body.error.message);
  throw new Error("Runtime settings are unavailable.");
}

export const runtimePreferencesApi = {
  get: () => request(),
  update: (patch: RuntimePreferencesPatch) => request(patch),
};
