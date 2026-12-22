export type ConfigurationFailure = "invalid_json" | "invalid_schema" | "permission" | "io" | "invalid_write";
export class ConfigurationError extends Error {
  readonly code = "ZEROOS-CONFIG-FAULT";
  constructor(readonly kind: ConfigurationFailure, detail: string) {
    super(`Configuration ${kind}: ${detail}`);
    this.name = "ConfigurationError";
  }
}
