/** Transient, exact-result advisory projection. Never an approval or durable state. */
export type CodingReviewView={version:1;access:string;conversationId:string;resultRevision:string;
 report:{version:1;kind:'coding-review-advisory';identity:{taskId:string;projectId:string;submission:{version:1;sha256:string};candidate:{fingerprint:string;contentDigest:string;bindingDigest:string};evidenceDigest:string;ownerSnapshotDigest:string};
 risk:{level:'LOW'|'MEDIUM'|'HIGH'};evidenceSufficiency:{meaningfulTests:'unverified';finalCandidateApplicability:'unverified'};
 outcome:'findings'|'no_findings';limitation:string;findings:{severity:'low'|'medium'|'high';explanation:string;location:{path:string;side:string;line:number};evidence:{source:string;index:number}[];validation:'references_valid_only'}[]};
 references:{text:string;evidence:{source:string;index:number;label:string;outcome:string;detail:string}[]}[]};
