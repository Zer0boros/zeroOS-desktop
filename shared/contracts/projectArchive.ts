export type ProjectChatKey = { access: 'user' | 'advanced' | 'admin'; id: string };
export type ProjectArchiveReview = {
  project: { id: string; name: string; state: 'active' | 'archived' | 'deleted' };
  token: string;
  revisions: Record<ProjectChatKey['access'],number>;
  members: (ProjectChatKey & {title:string})[];
};
