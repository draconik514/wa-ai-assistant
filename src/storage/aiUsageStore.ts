import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export interface ProviderUsage {
  requestsToday: number;
  requestsTotal: number;
  promptTokensToday: number;
  completionTokensToday: number;
  totalTokensToday: number;
  totalTokensAllTime: number;
  rateLimitRequestsLimit?: string;
  rateLimitRequestsRemaining?: string;
  rateLimitTokensLimit?: string;
  rateLimitTokensRemaining?: string;
  lastError?: string | null;
  lastErrorAt?: string | null;
  lastUsedAt?: string | null;
}

export interface AiUsageData {
  date: string; // YYYY-MM-DD
  gemini: ProviderUsage;
  groq: ProviderUsage;
  groqMedia: ProviderUsage;
}

const DATA_DIR = config.instance.dataDir;
const USAGE_FILE = path.join(DATA_DIR, 'ai-usage.json');

function emptyProvider(): ProviderUsage {
  return {
    requestsToday: 0,
    requestsTotal: 0,
    promptTokensToday: 0,
    completionTokensToday: 0,
    totalTokensToday: 0,
    totalTokensAllTime: 0,
    lastError: null,
    lastErrorAt: null,
    lastUsedAt: null,
  };
}

/**
 * Menyimpan statistik penggunaan harian & total token/request untuk Gemini dan Groq.
 */
export class AiUsageStore {
  private data: AiUsageData;

  constructor() {
    this.data = {
      date: this.todayStr(),
      gemini: emptyProvider(),
      groq: emptyProvider(),
      groqMedia: emptyProvider(),
    };
    this.init();
  }

  private todayStr(): string {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Makassar' });
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(USAGE_FILE)) {
        const raw = fs.readFileSync(USAGE_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.data = {
          date: parsed.date || this.todayStr(),
          gemini: { ...emptyProvider(), ...parsed.gemini },
          groq: { ...emptyProvider(), ...parsed.groq },
          groqMedia: { ...emptyProvider(), ...parsed.groqMedia },
        };
      }
      this.rolloverIfNeeded();
      this.save();
    } catch (err) {
      console.error('[AiUsageStore] Error loading usage file:', err);
    }
  }

  private rolloverIfNeeded() {
    const today = this.todayStr();
    if (this.data.date !== today) {
      this.data.date = today;
      for (const p of [this.data.gemini, this.data.groq, this.data.groqMedia]) {
        p.requestsToday = 0;
        p.promptTokensToday = 0;
        p.completionTokensToday = 0;
        p.totalTokensToday = 0;
        p.lastError = null;
        p.lastErrorAt = null;
      }
    }
  }

  private save() {
    try {
      fs.writeFileSync(USAGE_FILE, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch (err) {
      console.error('[AiUsageStore] Error saving usage file:', err);
    }
  }

  public recordSuccess(
    provider: 'gemini' | 'groq' | 'groqMedia',
    usage?: {
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
      rateLimitRequestsLimit?: string | null;
      rateLimitRequestsRemaining?: string | null;
      rateLimitTokensLimit?: string | null;
      rateLimitTokensRemaining?: string | null;
    }
  ) {
    this.rolloverIfNeeded();
    const p = this.data[provider];
    const prompt = usage?.promptTokens || 0;
    const comp = usage?.completionTokens || 0;
    const total = usage?.totalTokens || prompt + comp;

    p.requestsToday += 1;
    p.requestsTotal += 1;
    p.promptTokensToday += prompt;
    p.completionTokensToday += comp;
    p.totalTokensToday += total;
    p.totalTokensAllTime += total;
    p.lastUsedAt = new Date().toISOString();
    p.lastError = null;

    if (usage?.rateLimitRequestsLimit) p.rateLimitRequestsLimit = usage.rateLimitRequestsLimit;
    if (usage?.rateLimitRequestsRemaining) p.rateLimitRequestsRemaining = usage.rateLimitRequestsRemaining;
    if (usage?.rateLimitTokensLimit) p.rateLimitTokensLimit = usage.rateLimitTokensLimit;
    if (usage?.rateLimitTokensRemaining) p.rateLimitTokensRemaining = usage.rateLimitTokensRemaining;

    this.save();
  }

  public recordError(provider: 'gemini' | 'groq' | 'groqMedia', message: string) {
    this.rolloverIfNeeded();
    const p = this.data[provider];
    p.lastError = message.slice(0, 180);
    p.lastErrorAt = new Date().toISOString();
    this.save();
  }

  public getStats(): AiUsageData {
    this.rolloverIfNeeded();
    return this.data;
  }
}

export const aiUsageStore = new AiUsageStore();
