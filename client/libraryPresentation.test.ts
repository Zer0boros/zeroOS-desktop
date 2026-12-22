import assert from 'node:assert/strict';
import test from 'node:test';
import { libraryRecords, selectLibraryRecords, normalizeLibraryPreferences, readLibraryPreferences } from '../src/lib/zeroos/libraryPresentation.ts';
import type { KnowledgeSource } from '../src/lib/zeroos/knowledgeApi.ts';
import type { PresentedAsset } from '../src/lib/zeroos/assetsApi.ts';
import type { Project } from '../src/lib/zeroos/types.ts';

const file = (id: string, name: string, sizeBytes: number, importedAt: number): KnowledgeSource => ({
  id, name, extension: '.pdf', mediaType: 'application/pdf', sourceType: 'imported', state: 'active',
  availability: 'available', availabilityChangedAt: 1, sizeBytes, sha256: 'a'.repeat(64), importedAt,
  indexedAt: 900_000, modifiedAt: 500_000, textChars: 4, chunks: 1, originalPath: name, extractedPath: name,
});
const image = (id: string, filename: string, createdAt: string): PresentedAsset => ({
  id, filename, createdAt, prompt: 'red apple', sha256: 'b'.repeat(64), width: 100, height: 100,
  source: 'image-generation', presentation: { state: 'active', references: [{ access: 'advanced', conversationId: 'c',
    conversationTitle: 'Garden chat', projectId: 'p', projectName: 'Orchard', messageId: 'm', occurrence: 0,
    role: 'assistant', state: 'active' }] },
});
const project = (id: string, name: string, updatedAt: number): Project => ({ id, name, note: 'Research notes', updatedAt,
  state: 'archived', chats: 0, files: 0, memory: 0, agents: 0, tasks: 0 });

test('All keeps source-qualified identities and metadata-only search/type filtering', () => {
  const rows = libraryRecords([file('same', 'Guide.pdf', 40, 10)], [image('same', 'apple.png', '2026-09-27T12:00:00Z')], [project('same', 'Atlas', 30)]);
  assert.deepEqual(rows.map(row => row.key), ['file:same', 'image:same', 'project:same']);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'all', query: 'orchard', type: 'all', sort: 'name', direction: 'asc' }).map(row => row.key), ['image:same']);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'all', query: '', type: 'file:.pdf', sort: 'name', direction: 'asc' }).map(row => row.key), ['file:same']);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'projects', query: 'research', type: 'all', sort: 'name', direction: 'asc' }).map(row => row.key), ['project:same']);
  assert.equal(rows[0].date, 10, 'file Date is import time, never index time');
  assert.equal(rows[1].size, undefined, 'image dimensions do not become byte size');
});

test('Name, Date and Size sorting keeps unknown metadata last in both directions', () => {
  const rows = libraryRecords([file('a', 'Alpha.pdf', 20, 10), file('b', 'Beta.pdf', 5, 20)],
    [image('img', 'Image.png', 'invalid date')], [project('p', 'Zulu', Number.NaN)]);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'all', query: '', type: 'all', sort: 'size', direction: 'asc' }).map(row => row.key),
    ['file:b', 'file:a', 'image:img', 'project:p']);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'all', query: '', type: 'all', sort: 'size', direction: 'desc' }).map(row => row.key),
    ['file:a', 'file:b', 'image:img', 'project:p']);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'all', query: '', type: 'all', sort: 'date', direction: 'desc' }).map(row => row.key),
    ['file:b', 'file:a', 'image:img', 'project:p']);
  assert.deepEqual(selectLibraryRecords(rows, { category: 'all', query: '', type: 'all', sort: 'name', direction: 'asc' }).map(row => row.key),
    ['file:a', 'file:b', 'image:img', 'project:p']);
});

test('validated session preferences restore safely and access changes cannot expose Images', () => {
  const prefs = { category: 'images', view: 'list', sort: 'date', direction: 'desc', type: 'image:.png' };
  assert.deepEqual(normalizeLibraryPreferences(prefs, 'advanced'), prefs);
  assert.deepEqual(normalizeLibraryPreferences(prefs, 'user'), { ...prefs, category: 'all', type: 'all' });
  assert.deepEqual(normalizeLibraryPreferences({ ...prefs, category: 'apps', sort: 'nonsense', type: 'file:.exe' }, 'advanced'),
    { category: 'all', view: 'list', sort: 'name', direction: 'desc', type: 'all' });
  const store = { getItem: () => JSON.stringify(prefs) };
  assert.deepEqual(readLibraryPreferences('advanced', store), prefs);
  assert.equal(readLibraryPreferences('advanced', { getItem: () => { throw new Error('blocked'); } }).category, 'all');
});
