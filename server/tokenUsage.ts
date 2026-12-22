import {lstatSync, realpathSync, type Stats} from 'node:fs';
import path from 'node:path';
import type {TokenUsage} from '../shared/contracts/tokenUsage.js';
import {readOwnedSettingsFile} from './ownedSettingsFile.js';
import {durableWriteChecked} from './lifecycleStoreIO.js';
import {configFilePath} from './config.js';

const FILE = 'token-usage.json';
type Lane = 'chat' | 'coding';
type Counts = {mode?: string; promptTokens?: number; usagePromptTokens?: number; generationTokens?: number};
export type RecordUsage = (counts: Counts) => void;

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function decode(bytes: string | null): TokenUsage {
  if (bytes === null) return {since:null, chat:0, coding:0};
  const data = JSON.parse(bytes);
  if (!data || Object.keys(data).sort().join(',') !== 'chat,coding,since' ||
      !count(data.since) || !count(data.chat) || !count(data.coding) ||
      !count(data.chat + data.coding) || data.since > 8.64e15) {
    throw Error('Recorded token totals are unavailable.');
  }
  return {since:data.since, chat:data.chat, coding:data.coding};
}

export function createTokenUsage(directory = () => path.dirname(configFilePath()), now = Date.now) {
  let writer: Promise<void> = Promise.resolve();
  const readFile = (root: string) => readOwnedSettingsFile(root, FILE, 512);

  function bind(lane: Lane): RecordUsage {
    let root: string, snapshot: Stats;
    try {
      root = directory();
      snapshot = lstatSync(root);
      if (!snapshot.isDirectory() || snapshot.uid !== process.getuid?.() ||
          (Number(snapshot.mode) & 0o022) || realpathSync(root) !== root) throw Error();
    } catch { return () => {}; }
    function check() {
      const current = lstatSync(root);
      if (directory() !== root || current.dev !== snapshot.dev || current.ino !== snapshot.ino ||
          current.uid !== snapshot.uid || current.mode !== snapshot.mode || realpathSync(root) !== root) {
        throw Error('Token counter directory changed.');
      }
    }
    return (sample) => {
      const promptTokens = sample.mode === 'reasoning' ? sample.usagePromptTokens : sample.promptTokens;
      const {generationTokens} = sample;
      if (!count(promptTokens) || !count(generationTokens)) return;
      const amount = promptTokens + generationTokens;
      if (!count(amount)) return;
      const pending = writer.then(async () => {
        check();
        const raw = readFile(root);
        const state = decode(raw);
        if (!count(state.chat + state.coding + amount)) throw Error('Recorded total exceeds capacity.');
        state.since ??= now();
        state[lane] += amount;
        await durableWriteChecked(root, FILE, JSON.stringify(state)+'\n', raw, () => {
          check();
          if (readFile(root) !== raw) throw Error('Token counter changed.');
        }, undefined, check);
      });
      // Recording is observational. A failed sample must never reject a real answer.
      writer = pending.catch(() => {});
    };
  }
  return {bind, flush: () => writer, read: () => decode(readFile(directory()))};
}
export const tokenUsage = createTokenUsage();
