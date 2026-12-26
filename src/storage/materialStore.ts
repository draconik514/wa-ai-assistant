import fs from 'fs';
import path from 'path';
import { config } from '../config/env.js';

export type MaterialFileType = 'PDF' | 'PPT' | 'DOC' | 'IMAGE' | 'LINK' | 'NOTE';

export interface MaterialItem {
  id: string;
  course: string;
  title: string;
  summaryPoints: string[];
  fileType: MaterialFileType;
  fileName?: string | null;
  storedRelPath?: string | null;
  url?: string | null;
  groupName: string;
  sender: string;
  savedAt: string;
}

const DATA_DIR = config.instance.dataDir;
const MATERIALS_FILE = path.join(DATA_DIR, 'materials.json');
const MATERIALS_DIR = path.join(DATA_DIR, 'materials');

export class MaterialStore {
  private items: MaterialItem[] = [];

  constructor() {
    this.init();
  }

  private init() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (!fs.existsSync(MATERIALS_DIR)) fs.mkdirSync(MATERIALS_DIR, { recursive: true });
      if (fs.existsSync(MATERIALS_FILE)) {
        const raw = fs.readFileSync(MATERIALS_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.items = Array.isArray(parsed) ? parsed : [];
      } else {
        this.save();
      }
    } catch (err) {
      console.error('[MaterialStore] Error loading materials:', err);
      this.items = [];
    }
  }

  private save() {
    try {
      fs.writeFileSync(MATERIALS_FILE, JSON.stringify(this.items, null, 2), 'utf-8');
    } catch (err) {
      console.error('[MaterialStore] Error saving materials:', err);
    }
  }

  private sanitizeSegment(name: string): string {
    const clean = name.replace(/[^a-zA-Z0-9._\-\s]/g, '').trim().replace(/\s+/g, '_');
    return clean.slice(0, 60) || 'Umum';
  }

  public saveFileBuffer(course: string, originalFileName: string, buffer: Buffer): string | null {
    try {
      const courseDir = this.sanitizeSegment(course);
      const safeFile = this.sanitizeSegment(originalFileName || 'materi.bin');
      const targetDir = path.join(MATERIALS_DIR, courseDir);
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      const finalName = `${Date.now()}_${safeFile}`;
      const absPath = path.join(targetDir, finalName);
      fs.writeFileSync(absPath, buffer);
      return path.join(courseDir, finalName).replace(/\\/g, '/');
    } catch (err) {
      console.error('[MaterialStore] Error saving file buffer:', err);
      return null;
    }
  }

  public resolveFilePath(item: MaterialItem): string | null {
    if (!item.storedRelPath) return null;
    const resolved = path.resolve(MATERIALS_DIR, item.storedRelPath);
    if (!resolved.startsWith(MATERIALS_DIR)) return null;
    return fs.existsSync(resolved) ? resolved : null;
  }

  public getAll(): MaterialItem[] {
    return [...this.items].sort(
      (a, b) => new Date(b.savedAt).getTime() - new Date(a.savedAt).getTime()
    );
  }

  public count(): number {
    return this.items.length;
  }

  public getById(id: string): MaterialItem | null {
    return this.items.find((i) => i.id === id) || null;
  }

  public getCourses(): string[] {
    return Array.from(new Set(this.items.map((i) => i.course))).sort((a, b) => a.localeCompare(b));
  }

  public search(query?: string, course?: string): MaterialItem[] {
    const q = (query || '').trim().toLowerCase();
    const c = (course || '').trim().toLowerCase();
    return this.getAll().filter((item) => {
      if (c && item.course.toLowerCase() !== c) return false;
      if (!q) return true;
      return (
        item.course.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.summaryPoints.some((p) => p.toLowerCase().includes(q)) ||
        (item.fileName || '').toLowerCase().includes(q) ||
        item.groupName.toLowerCase().includes(q)
      );
    });
  }

  public addMaterial(input: Omit<MaterialItem, 'id' | 'savedAt'>): MaterialItem {
    const item: MaterialItem = {
      ...input,
      id: 'mat_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      course: (input.course || 'Umum').trim(),
      title: (input.title || 'Materi Kuliah').trim(),
      summaryPoints: Array.isArray(input.summaryPoints) ? input.summaryPoints.slice(0, 6) : [],
      savedAt: new Date().toISOString(),
    };
    this.items.push(item);
    this.save();
    return item;
  }

  public deleteMaterial(id: string): boolean {
    const target = this.items.find((i) => i.id === id);
    if (!target) return false;
    const absPath = this.resolveFilePath(target);
    if (absPath) {
      try {
        fs.unlinkSync(absPath);
      } catch {}
    }
    this.items = this.items.filter((i) => i.id !== id);
    this.save();
    return true;
  }
}

export const materialStore = new MaterialStore();
