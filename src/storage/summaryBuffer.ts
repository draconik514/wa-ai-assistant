export interface BufferedMessage {
  sender: string;
  text: string;
  timestamp: Date;
}

const MAX_MESSAGES_PER_GROUP = 50;
export const AUTO_SUMMARIZE_THRESHOLD = 15;

export class SummaryBuffer {
  private buffers = new Map<string, BufferedMessage[]>();

  public addMessage(groupName: string, sender: string, text: string, timestamp: Date): number {
    const list = this.buffers.get(groupName) || [];
    list.push({ sender, text, timestamp });

    // Jaga agar memori tidak membengkak
    if (list.length > MAX_MESSAGES_PER_GROUP) {
      list.shift();
    }

    this.buffers.set(groupName, list);
    return list.length;
  }

  public getAndClear(groupName: string): BufferedMessage[] {
    const list = this.buffers.get(groupName) || [];
    this.buffers.delete(groupName);
    return list;
  }

  public getGroupsWithPendingMessages(): string[] {
    const result: string[] = [];
    for (const [group, msgs] of this.buffers.entries()) {
      if (msgs.length > 0) result.push(group);
    }
    return result;
  }

  public getCount(groupName: string): number {
    return (this.buffers.get(groupName) || []).length;
  }
}

export const summaryBuffer = new SummaryBuffer();
