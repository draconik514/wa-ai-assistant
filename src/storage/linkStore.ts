import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export type LinkCategory = 'DRIVE' | 'MEETING' | 'FORM' | 'KAMPUS' | 'LAINNYA';

export interface SavedLink {
  id: string;
  url: string;
  label: string;
  category: LinkCategory;
  groupName: string;
  sender: string;
  savedAt: string;
}

const DATA_DIR = config.instance.dataDir;
const LINKS_FILE = path.join(DATA_DIR, 'links.json');

export class LinkStore {
  private links: SavedLink[] = [];

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(LINKS_FILE)) {
        const raw = fs.readFileSync(LINKS_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.links = Array.isArray(parsed) ? parsed : [];
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[LinkStore] Error initializing links store:', err);
      this.links = [];
    }
  }

  private save() {
    try {
      fs.writeFileSync(LINKS_FILE, JSON.stringify(this.links, null, 2), 'utf-8');
    } catch (err) {
      console.error('[LinkStore] Error saving links file:', err);
    }
  }

  public getAll(): SavedLink[] {
    return this.links.slice().reverse();
  }

  public search(keyword?: string): SavedLink[] {
    const all = this.getAll();
    if (!keyword || !keyword.trim()) return all;
    const q = keyword.trim().toLowerCase();
    return all.filter(
      (l) =>
        l.label.toLowerCase().includes(q) ||
        l.groupName.toLowerCase().includes(q) ||
        l.category.toLowerCase().includes(q) ||
        l.url.toLowerCase().includes(q)
    );
  }

  public hasUrl(url: string): boolean {
    return this.links.some((l) => l.url.toLowerCase() === url.toLowerCase());
  }

  public addLink(link: Omit<SavedLink, 'id' | 'savedAt'>): SavedLink {
    const item: SavedLink = {
      ...link,
      id: 'lnk_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
      savedAt: new Date().toISOString(),
    };
    this.links.push(item);
    // Batasi maksimal 200 link terbaru agar file tetap ringan
    if (this.links.length > 200) {
      this.links.shift();
    }
    this.save();
    return item;
  }

  public deleteLink(id: string): boolean {
    const before = this.links.length;
    this.links = this.links.filter((l) => l.id !== id);
    if (this.links.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
}

export const linkStore = new LinkStore();
