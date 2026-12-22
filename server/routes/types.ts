import type { IncomingMessage, ServerResponse } from "node:http";
import type { URL } from "node:url";

export type SendJson = (
  response: ServerResponse,
  statusCode: number,
  body: unknown,
) => void;

export type ReadJson = (
  request: IncomingMessage,
) => Promise<Record<string, unknown>>;

export type StreamUpload = (
  request: IncomingMessage,
  destination: string,
  maxBytes?: number,
) => Promise<number>;

export type RouteContext = {
  /** The local, paired ZER0 Studio request receives this pathless read capability only. */
  installationDiagnosticsAdmission?: {home:string; configuration:string; root:string; check:() => void};
  /** Only application composition issues this pathless, current Admin/native handoff. */
  requestBackupFolderPicker?: () => Promise<boolean>;
  /** Issued only for a current, root-bound Mac Admin request. */
  importedSkillAdmission?: { owner: string; check: () => void };
  /** Issued by host composition only for a current, selected Mac Admin. */
  modelLibraryAdminAdmission?: { sessionId: string; check: () => void };
  contentScope?: import("../contentPartition.js").ContentScope;
  confirmEffect?: import("../nativeEffects.js").EffectConfirmation;
  /** Existing HTTP ticket, check-only: no authority issuance or own-ack privilege. */
  checkUploadAdmission?: () => void;
  ordinaryLease?: import("../ordinaryOperations.js").OrdinaryOperationLease;
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  sessionSecret: string;
  sendJson: SendJson;
  readJson: ReadJson;
  streamUpload: StreamUpload;
};

export type RouteHandler = (context: RouteContext) => Promise<boolean>;
