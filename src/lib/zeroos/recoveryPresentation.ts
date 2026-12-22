import type { AccessLevel, Conversation, Project } from './types';

export type RecoverySort = 'soonest' | 'latest' | 'name-asc' | 'name-desc' | 'recently-deleted' | 'oldest-deleted';
export type RecoveryFilter = 'all' | 'chat' | 'project';
export type RecoveryItem = {
  key: string;
  kind: 'chat' | 'project';
  id: string;
  title: string;
  access?: AccessLevel;
  projectId?: string;
  projectName?: string;
  deletedAt?: number;
  purgeAfter?: number;
};

export function recoveryScopes(access: AccessLevel): AccessLevel[] {
  return access === 'admin' ? ['user', 'advanced', 'admin'] : [access];
}

export function recoveryRemaining(purgeAfter: number | undefined, now = Date.now()) {
  if (typeof purgeAfter !== 'number' || !Number.isFinite(purgeAfter))
    return { text: 'Recovery deadline unavailable', tone: 'muted' as const };
  const remaining = purgeAfter - now;
  if (remaining <= 0) return { text: 'deletion pending', tone: 'fail' as const };
  const days = Math.ceil(remaining / 86_400_000);
  if (days >= 2) return { text: `${days} days left`, tone: days <= 7 ? 'warn' as const : 'muted' as const };
  if (remaining >= 3_600_000) {
    const hours = Math.ceil(remaining / 3_600_000);
    return { text: `${hours} hours left`, tone: 'fail' as const };
  }
  const minutes = Math.max(1, Math.ceil(remaining / 60_000));
  return { text: `${minutes} minutes left`, tone: 'fail' as const };
}

export function recoveryItems(projects: Project[], chatsByAccess: Partial<Record<AccessLevel, Conversation[]>>): RecoveryItem[] {
  const names = new Map(projects.map(project => [project.id, project.name]));
  const projectRows: RecoveryItem[] = projects.filter(project => project.state === 'deleted').map(project => ({
    key: `project:${project.id}`, kind: 'project', id: project.id, title: project.name,
    deletedAt: project.deletedAt, purgeAfter: project.purgeAfter,
  }));
  const chatRows: RecoveryItem[] = Object.entries(chatsByAccess).flatMap(([access, conversations]) =>
    (conversations ?? []).filter(chat => chat.state === 'deleted' ||
      ('effectiveState' in chat && chat.effectiveState === 'deleted')).map(chat => ({
      key: `chat:${access}:${chat.id}`, kind: 'chat', access: access as AccessLevel, id: chat.id,
      title: chat.title, projectId: chat.projectId,
      projectName: chat.projectId ? names.get(chat.projectId) : undefined,
      deletedAt: chat.deletedAt, purgeAfter: chat.purgeAfter,
    })));
  return [...projectRows, ...chatRows];
}

function timestamp(value: number | undefined, missing: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : missing;
}

export function visibleRecoveryItems(items: RecoveryItem[], filter: RecoveryFilter, query: string, sort: RecoverySort) {
  const q = query.trim().toLocaleLowerCase();
  const selected = items.filter(item => (filter === 'all' || item.kind === filter)
    && (!q || item.title.toLocaleLowerCase().includes(q)));
  const tie = (a: RecoveryItem, b: RecoveryItem) => a.key.localeCompare(b.key);
  return selected.sort((a, b) => {
    if (sort === 'name-asc' || sort === 'name-desc') {
      const cmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      return (sort === 'name-asc' ? cmp : -cmp) || tie(a, b);
    }
    const field = sort === 'recently-deleted' || sort === 'oldest-deleted' ? 'deletedAt' : 'purgeAfter';
    const ascending = sort === 'soonest' || sort === 'oldest-deleted';
    const av = timestamp(a[field], ascending ? Infinity : -Infinity);
    const bv = timestamp(b[field], ascending ? Infinity : -Infinity);
    return (ascending ? av - bv : bv - av) || tie(a, b);
  });
}
