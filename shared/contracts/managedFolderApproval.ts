/** View-only exact-folder consent; never a task/candidate approval or durable ticket. */
export type ManagedFolderApproval={version:1;codingProjectId:string;path:string;allowedRoots:string[];areaId:string;areaRevision:number;peRevision:number;head:string;identityDigest:string;authorized:boolean};
export type ConversationFolderApproval={version:1;conversationId:string;expectedRevision:number;folder:ManagedFolderApproval};
