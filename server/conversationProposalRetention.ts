export {CONVERSATION_PROPOSAL_TTL} from '../shared/contracts/conversationRoute.js';
const CAPACITY = 4096;

type RetainedProposal = {
  expires: number;
  running: boolean;
  settled: boolean;
  awaiting: boolean;
  externalAllowed?: boolean;
};

export class ConversationProposalRetention<T extends RetainedProposal> {
  private readonly entries = new Map<string, T>();
  private nextSweep = 0;

  constructor(private readonly isRunning: (id: string) => boolean = () => false) {}

  get(id: string) {
    const proposal = this.entries.get(id);
    if (proposal) {
      this.entries.delete(id);
      this.entries.set(id, proposal);
    }
    return proposal;
  }

  add(id: string, proposal: T, claimTurn: () => void, now = Date.now()) {
    if (now >= this.nextSweep || this.entries.size >= CAPACITY) {
      this.nextSweep = now + 1000;
      for (const [key, entry] of this.entries) {
        if (!entry.running && entry.expires <= now && !this.isRunning(key)) this.entries.delete(key);
      }
    }
    if (this.entries.size >= CAPACITY) {
      for (const [key, entry] of this.entries) {
        if (entry.running || !entry.settled || entry.awaiting || entry.externalAllowed || this.isRunning(key)) continue;
        this.entries.delete(key);
        break;
      }
    }
    if (this.entries.size >= CAPACITY) throw new Error('Proposal session capacity reached.');
    claimTurn();
    this.entries.set(id, proposal);
  }
}
