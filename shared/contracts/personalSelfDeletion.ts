/** G9 native P3 account deletion v1. See the architecture gate for signing transcripts. */
export const PERSONAL_SELF_DELETE = Object.freeze({
  begin: '/account/delete/begin',
  finish: '/account/delete/finish',
  status: '/account/delete/status',
} as const);

export type SelfDeletePrepared = {
  operationId: string;
  challengeId: string;
  challenge: string;
  confirmation: string;
  expiresInSeconds: number;
  accountLabel: string;
  receipt: string;
};

export type SelfDeleteStatus =
  | {operationId: string; status: 'notAccepted'}
  | {operationId: string; status: 'pending'; retryAfterSeconds: number}
  | {operationId: string; status: 'localDeleted'; localDeletedAt: string; retryAfterSeconds: number}
  | {operationId: string; status: 'deleted'; completedAt: string};
