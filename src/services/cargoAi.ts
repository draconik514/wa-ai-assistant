import { GoogleGenAI } from '@google/genai';
import { config } from '../config/env.js';
import { CargoAiAccount, cargoStore } from '../storage/cargoStore.js';

export type CargoMessageIntent =
  | 'OPEN_LIST'
  | 'FILLED_LIST'
  | 'SUSPICION_QUESTION'
  | 'NORMAL_CHAT';

export interface CargoMessageAnalysis {
  intent: CargoMessageIntent;
  shiftLabel: string; // Pagi | Malam | Menyusul | Express | Umum
  neededCount: number | null;
  emptySlots: number | null;
  filledSlots: number | null;
  confidence: number;
  reason: string;
  shouldReply: boolean;
  aiProvider: string;
}

interface ProviderCandidate {
  id: string;
  label: string;
  provider: 'gemini' | 'grok';
  apiKey: string;
  model: string;
  baseUrl?: string;
  isDedicated: boolean;
}

class CargoAiService {
  private roundRobinIdx = 0;

  private getCandidates(): ProviderCandidate[] {
    const dedicated: ProviderCandidate[] = cargoStore
      .getRawAiAccounts()
      .filter((a: CargoAiAccount) => a.enabled && a.apiKey && a.apiKey.trim().length > 5)
      .map((a) => ({
        id: a.id,
        label: a.label,
        provider: a.provider,
        apiKey: a.apiKey.trim(),
        model: a.model || (a.provider === 'gemini' ? 'gemini-2.5-flash' : 'grok-3-mini-fast'),
        baseUrl: a.baseUrl || 'https://api.x.ai/v1',
        isDedicated: true,
      }));

    if (dedicated.length > 0) {
      if (cargoStore.getConfig().aiMode === 'round_robin' && dedicated.length > 1) {
        const rotated: ProviderCandidate[] = [];
        for (let i = 0; i < dedicated.length; i++) {
          rotated.push(dedicated[(this.roundRobinIdx + i) % dedicated.length]);
        }
        this.roundRobinIdx = (this.roundRobinIdx + 1) % dedicated.length;
        return rotated;
      }
      return dedicated;
    }

    // Fallback ke API Key utama dari .env jika akun khusus Cargo belum diisi
    const envFallbacks: ProviderCandidate[] = [];
    if (config.gemini.apiKey && !config.gemini.apiKey.startsWith('your_')) {
      envFallbacks.push({
        id: 'env-gemini',
        label: 'Gemini (.env Utama)',
        provider: 'gemini',
        apiKey: config.gemini.apiKey,
        model: config.gemini.model,
        isDedicated: false,
      });
    }
    if (config.grok.apiKey && !config.grok.apiKey.startsWith('your_')) {
      envFallbacks.push({
        id: 'env-grok',
        label: 'Grok (.env Utama)',
        provider: 'grok',
        apiKey: config.grok.apiKey,
        model: config.grok.model,
        baseUrl: config.grok.baseUrl,
        isDedicated: false,
      });
    }
    return envFallbacks;
  }

  private async callGemini(c: ProviderCandidate, prompt: string, expectJson: boolean, temperature: number): Promise<string | null> {
    const ai = new GoogleGenAI({ apiKey: c.apiKey });
    const response = await ai.models.generateContent({
      model: c.model,
      contents: prompt,
      config: {
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
        temperature,
      },
    });
    return response.text?.trim() || null;
  }

  private async callGrok(c: ProviderCandidate, prompt: string, expectJson: boolean, temperature: number): Promise<string | null> {
    const baseUrl = (c.baseUrl || 'https://api.x.ai/v1').replace(/\/+$/, '');
    const body: Record<string, any> = {
      model: c.model,
      temperature,
      messages: [{ role: 'user', content: prompt }],
    };
    if (expectJson) body.response_format = { type: 'json_object' };

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${c.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 160)}`);
    }

    const data = (await res.json()) as any;
    return data?.choices?.[0]?.message?.content?.trim() || null;
  }

  private async callPool(
    prompt: string,
    expectJson: boolean,
    temperature = 0.1
  ): Promise<{ text: string | null; providerLabel: string }> {
    const candidates = this.getCandidates();
    if (candidates.length === 0) {
      return { text: null, providerLabel: 'HEURISTIC (No API Key)' };
    }

    for (const c of candidates) {
      try {
        const raw =
          c.provider === 'gemini'
            ? await this.callGemini(c, prompt, expectJson, temperature)
            : await this.callGrok(c, prompt, expectJson, temperature);

        if (raw) {
          if (c.isDedicated) cargoStore.recordAiSuccess(c.id);
          const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          return { text: cleaned, providerLabel: c.label };
        }
      } catch (err: any) {
        const msg = err?.message || String(err);
        if (c.isDedicated) cargoStore.recordAiError(c.id, msg);
        console.warn(`[CargoAI] ${c.label} gagal, coba akun cadangan:`, msg);
      }
    }

    return { text: null, providerLabel: 'HEURISTIC (All AI Failed)' };
  }

  private cleanJson(text: string): string {
    const stripped = text.replace(/^```json/i, '').replace(/^```/i, '').replace(/```$/i, '').trim();
    const s = stripped.indexOf('{');
    const e = stripped.lastIndexOf('}');
    if (s !== -1 && e !== -1 && e > s) return stripped.slice(s, e + 1);
    return stripped;
  }

  /**
   * Analisis struktural cepat untuk menghitung slot kosong & terisi di list bernomor
   */
  public parseListStructure(text: string): {
    totalNumberedLines: number;
    filledLines: number;
    emptyLines: number;
    highestNumber: number;
    highestFilledNumber: number;
    neededCount: number | null;
    remainingSlots: number | null;
    shiftLabel: string;
    hasListKeywords: boolean;
    hasSuspicionKeywords: boolean;
  } {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    let filledLines = 0;
    let emptyLines = 0;
    let highestNumber = 0;
    let highestFilledNumber = 0;

    for (const line of lines) {
      const m = line.match(/^(\d{1,2})\s*[.)]\s*(.*)$/);
      if (!m) continue;
      const num = parseInt(m[1], 10);
      if (num < 1 || num > 40) continue;
      if (num > highestNumber) highestNumber = num;
      const content = m[2].trim();
      if (content === '' || /^[-_.…]+$/.test(content)) {
        emptyLines += 1;
      } else {
        filledLines += 1;
        if (num > highestFilledNumber) highestFilledNumber = num;
      }
    }

    const totalNumberedLines = filledLines + emptyLines;
    const neededMatch =
      text.match(/dibutuhkan\s*(\d{1,2})\s*(?:orang|org)?/i) ||
      text.match(/butuh\s*(\d{1,2})\s*(?:orang|org)/i) ||
      text.match(/slot\s*(\d{1,2})/i);
    const neededCount = neededMatch ? parseInt(neededMatch[1], 10) : null;

    // Hitung sisa slot yang benar-benar masih kosong!
    let remainingSlots: number | null = null;
    if (neededCount !== null) {
      remainingSlots = Math.max(0, neededCount - filledLines);
    } else if (emptyLines > 0) {
      remainingSlots = emptyLines;
    }

    const low = text.toLowerCase();
    let shiftLabel = 'Umum';
    if (low.includes('express')) shiftLabel = 'Express';
    else if (low.includes('malam')) shiftLabel = 'Malam';
    else if (low.includes('pagi')) shiftLabel = 'Pagi';
    else if (low.includes('menyusul')) shiftLabel = 'Menyusul';

    const hasListKeywords =
      /(dibutuhkan\s*\d|butuh\s*\d|perlu\s*\d|cari\s*\d|mencari\s*\d|slot\s*\d|daftar nama|list\s*(?:nama|kerja|besok|cargo|express|shift|kosong)|isi\s*list|list\s*kosong)/i.test(
        text
      );

    // Wajib ada bukti nyata berupa slot kosong bernomor (>=2) ATAU kuota "dibutuhkan X orang"
    const hasSuspicionKeywords =
      /(pakai\s*(?:bot|ai|aplikasi|skrip|script)|bot\s*(?:ya|kah|ni|ini|ka)\b|\bai\s*(?:ya|kah|ini)\b|auto\s*(?:reply|list)|tangan\s*(?:dewa|robot))/i.test(
        text
      );

    return {
      totalNumberedLines,
      filledLines,
      emptyLines,
      highestNumber,
      highestFilledNumber,
      neededCount,
      remainingSlots,
      shiftLabel,
      hasListKeywords,
      hasSuspicionKeywords,
    };
  }

  /**
   * Analisis apakah pesan grup merupakan list kosong dari admin, list sudah penuh,
   * pertanyaan curiga dari anggota lain, atau chat biasa.
   */
  public async analyzeMessage(
    messageText: string,
    opts: { isAdmin: boolean; senderName: string; groupName: string }
  ): Promise<CargoMessageAnalysis> {
    const struct = this.parseListStructure(messageText);

    // 1. Jika BUKAN admin: hanya cek apakah ada pertanyaan curiga (anti-suspicion)
    if (!opts.isAdmin) {
      if (struct.hasSuspicionKeywords) {
        return {
          intent: 'SUSPICION_QUESTION',
          shiftLabel: 'Umum',
          neededCount: null,
          emptySlots: null,
          filledSlots: null,
          confidence: 0.9,
          reason: 'Anggota grup menyinggung kecepatan reply / bot / AI.',
          shouldReply: cargoStore.getConfig().antiSuspicionEnabled,
          aiProvider: 'HEURISTIC',
        };
      }
      return {
        intent: 'NORMAL_CHAT',
        shiftLabel: 'Umum',
        neededCount: null,
        emptySlots: null,
        filledSlots: null,
        confidence: 1,
        reason: 'Bukan pesan dari admin dan tidak ada indikasi kecurigaan.',
        shouldReply: false,
        aiProvider: 'HEURISTIC',
      };
    }

    // 2. Pesan dari ADMIN — WAJIB ada bukti list/permintaan pekerja nyata:
    //    (a) minimal 2 baris bernomor kosong (1. \n2. \n...), ATAU
    //    (b) angka kuota "dibutuhkan X orang" / "butuh X orang" yang belum penuh, ATAU
    //    (c) permintaan pekerja eksplisit disertai jadwal hari/jam (misal "butuh pekerja besok jam 08:00 - 15:00").
    const hasWorkerScheduleRequest =
      /(dibutuhkan|butuh|perlu|cari|mencari|lowongan).{0,45}\b(orang|org|pekerja|crew|kuli|tenaga|helper|anggota)\b/i.test(
        messageText
      ) &&
      /(jam|pukul|besok|hari ini|lusa|senin|selasa|rabu|kamis|jumat|sabtu|minggu|pagi|siang|sore|malam|sampai|\d{1,2}[:.]\d{2})/i.test(
        messageText
      );

    const hasStrongListStructure =
      struct.emptyLines >= 2 ||
      (struct.neededCount !== null && struct.filledLines < struct.neededCount) ||
      hasWorkerScheduleRequest;

    if (!hasStrongListStructure) {
      return {
        intent: 'NORMAL_CHAT',
        shiftLabel: struct.shiftLabel,
        neededCount: struct.neededCount,
        emptySlots: struct.emptyLines || null,
        filledSlots: struct.filledLines || null,
        confidence: 0.96,
        reason: 'Bukan format list terbuka (tidak ada kuota "dibutuhkan X orang" atau baris nomor kosong).',
        shouldReply: false,
        aiProvider: 'HEURISTIC',
      };
    }

    // 3. Cek cepat jika daftar sudah penuh 100% (misal "DIBUTUHKAN 15 ORANG" dan sudah 15 terisi, 0 kosong)
    if (
      struct.neededCount !== null &&
      struct.filledLines >= struct.neededCount &&
      struct.emptyLines === 0
    ) {
      return {
        intent: 'FILLED_LIST',
        shiftLabel: struct.shiftLabel,
        neededCount: struct.neededCount,
        emptySlots: 0,
        filledSlots: struct.filledLines,
        confidence: 0.98,
        reason: `List sudah penuh (${struct.filledLines}/${struct.neededCount} nama terisi).`,
        shouldReply: false,
        aiProvider: 'HEURISTIC',
      };
    }

    // 3b. Jalur Cepat 0ms (Instant Fast-Path) untuk format resmi admin yang 100% pasti terbuka,
    //     sehingga tidak menunggu antrean HTTP API eksternal saat semua bot merespons serentak!
    //     Guard: jika sudah terisi >= 75% dari kuota (>= 10 nama) TANPA satupun baris kosong
    //     dan tanpa kata ajakan sisa slot, anggap rekap final / tunggu AI cek (jangan asal tembak!).
    const hasExplicitRemainingInvite = /(?:sisa|kurang|butuh|tinggal)\s*\d+\s*(?:orang|org|lagi|slot)|silahkan?\s*(?:lanjut|isi)/i.test(
      messageText
    );
    const looksLikeFinalRecap =
      struct.emptyLines === 0 &&
      struct.neededCount !== null &&
      struct.filledLines >= 10 &&
      struct.filledLines / struct.neededCount >= 0.75 &&
      !hasExplicitRemainingInvite;

    const isUnmistakableOpenTemplate =
      !looksLikeFinalRecap &&
      struct.neededCount !== null &&
      struct.filledLines < struct.neededCount &&
      /(daftar\s+nama|(?:dibutuhkan|butuh)\s+\d{1,2}\s*(?:orang|org)|segera\s+list)/i.test(messageText) &&
      !/\?\s*$/.test(messageText.trim());

    if (isUnmistakableOpenTemplate || struct.emptyLines >= 3) {
      return {
        intent: 'OPEN_LIST',
        shiftLabel: struct.shiftLabel,
        neededCount: struct.neededCount,
        emptySlots: struct.emptyLines || null,
        filledSlots: struct.filledLines || null,
        confidence: 0.96,
        reason:
          struct.emptyLines >= 3
            ? `Fast-Path: template ${struct.emptyLines} baris kosong terdeteksi.`
            : `Fast-Path: pengumuman resmi admin butuh ${struct.neededCount} orang (${struct.filledLines} terisi).`,
        shouldReply: true,
        aiProvider: 'FAST_PATH',
      };
    }

    // 4. Gunakan AI (pool 2x Gemini + 2x Grok) untuk klasifikasi akurat agar tidak salah reply
    const prompt = `Kamu adalah classifier pesan WhatsApp untuk grup kerja freelance bongkar muat "${opts.groupName}".
Tugasmu menentukan apakah pesan dari ADMIN ini adalah LIST KERJA KOSONG/TERBUKA yang boleh dibalas untuk mendaftarkan nama pekerja.

Contoh LIST SUDAH PENUH (JANGAN BALAS -> FILLED_LIST):
"Dibutuhkan 15 orang besok pagi jam 07:44 di Express
1. ABDILLAH IRMAN SIMUK
...
15. Lukman Muctar"

Contoh LIST TERBUKA / KOSONG (BOLEH BALAS -> OPEN_LIST):
"Daftar nama-nama yang masuk Besok JNT CARGO
DIBUTUHKAN 20 ORANG
1.
2.
3.
..."
atau
"Dibutuhkan 15 orang besok pagi jam menyusul, yg mau masuk list reply nama ya"
atau
"Besok cargo butuh 10 orang, list masih kosong silahkan isi"

Data struktur hasil parser:
- Baris bernomor terisi: ${struct.filledLines}
- Baris bernomor kosong: ${struct.emptyLines}
- Angka "dibutuhkan": ${struct.neededCount ?? 'tidak disebut'}

Pesan dari admin (${opts.senderName}):
"""
${messageText.slice(0, 1800)}
"""

Balas HANYA dalam JSON valid tanpa markdown:
{
  "intent": "OPEN_LIST" | "FILLED_LIST" | "NORMAL_CHAT",
  "shiftLabel": "Pagi" | "Malam" | "Menyusul" | "Express" | "Umum",
  "confidence": 0.0-1.0,
  "reason": "penjelasan singkat Bahasa Indonesia"
}`;

    const { text: aiText, providerLabel } = await this.callPool(prompt, true, 0.05);

    if (aiText) {
      try {
        const parsed = JSON.parse(this.cleanJson(aiText));
        const intent: CargoMessageIntent = ['OPEN_LIST', 'FILLED_LIST', 'NORMAL_CHAT'].includes(
          parsed.intent
        )
          ? parsed.intent
          : 'NORMAL_CHAT';
        const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0.7;
        const shiftLabel = String(parsed.shiftLabel || struct.shiftLabel || 'Umum');
        const reason = String(parsed.reason || 'Hasil klasifikasi AI.');

        // Guard tambahan: jika AI bilang OPEN_LIST tapi struktur menunjukkan penuh 100%, tahan!
        const isActuallyFull =
          struct.neededCount !== null &&
          struct.filledLines >= struct.neededCount &&
          struct.emptyLines === 0;

        const finalIntent: CargoMessageIntent = isActuallyFull ? 'FILLED_LIST' : intent;
        return {
          intent: finalIntent,
          shiftLabel,
          neededCount: struct.neededCount,
          emptySlots: struct.emptyLines || null,
          filledSlots: struct.filledLines || null,
          confidence,
          reason: isActuallyFull
            ? `Override keamanan: list terdeteksi sudah penuh (${struct.filledLines}/${struct.neededCount}).`
            : reason,
          shouldReply: finalIntent === 'OPEN_LIST' && hasStrongListStructure && confidence >= 0.8,
          aiProvider: providerLabel,
        };
      } catch (parseErr) {
        console.warn('[CargoAI] Gagal parse JSON klasifikasi, pakai heuristic:', parseErr);
      }
    }

    // 5. Fallback heuristic jika semua AI sedang tidak tersedia (ketat: hanya kalau jelas list kosong/kuota)
    const clearlyOpen =
      !looksLikeFinalRecap &&
      hasStrongListStructure &&
      (struct.emptyLines >= 2 ||
        (struct.neededCount !== null && struct.filledLines < struct.neededCount && struct.hasListKeywords) ||
        hasWorkerScheduleRequest);

    return {
      intent: clearlyOpen ? 'OPEN_LIST' : 'NORMAL_CHAT',
      shiftLabel: struct.shiftLabel,
      neededCount: struct.neededCount,
      emptySlots: struct.emptyLines || null,
      filledSlots: struct.filledLines || null,
      confidence: clearlyOpen ? 0.8 : 0.4,
      reason: clearlyOpen
        ? 'Heuristic ketat: pesan admin memiliki slot list kosong / kuota yang masih terbuka.'
        : 'Heuristic ketat: tidak cukup bukti sebagai list terbuka.',
      shouldReply: clearlyOpen,
      aiProvider: providerLabel,
    };
  }

  /**
   * Membuat balasan santai khas Bahasa Palu + Kaili tipis-tipis saat ada yang curiga
   */
  public async generateAntiSuspicionReply(
    senderName: string,
    questionText: string
  ): Promise<{ text: string; providerLabel: string }> {
    const prompt = `Kamu adalah pekerja freelance biasa di Palu (Sulawesi Tengah). Ada teman di grup WhatsApp kerja yang nyeletuk/curiga karena kamu cepat masuk list kerja.
Balas komentarnya dengan gaya santai, akrab, natural seperti manusia biasa pakai dialek **Bahasa Palu + Kaili tipis-tipis** (contoh nuansa: "ji", "ee", "mo", "nda", "ki", "to", "le", "bosku", "sodara" — jangan berlebihan, cukup tipis dan enak dibaca).

Aturan wajib:
- Singkat 1 kalimat saja (maksimal 16 kata).
- Jangan pernah mengaku pakai bot/AI/otomatis/script.
- Santai dan tidak defensif/marah.
- Bilang saja kebetulan lagi pegang HP pas admin kirim, atau memang lagi standby.
- Tanpa tanda kutip, tanpa emoji berlebihan (maks 1 atau 0).

Pesan dari ${senderName}: "${questionText.slice(0, 220)}"
Balasan naturalmu:`;

    const { text, providerLabel } = await this.callPool(prompt, false, 0.75);
    if (text) {
      const cleaned = text.replace(/^["']|["']$/g, '').replace(/\n+/g, ' ').trim();
      return { text: cleaned.slice(0, 140), providerLabel };
    }

    const fallbacks = [
      'Eh kebetulan memang lagi pegang hp tadi pas admin kirim ji bosku 😅',
      'Nda ada bot-botan ee, pas lagi standby saja tadi di layar langsung ketik',
      'Rejeki anak sholeh ini le, pas buka WA langsung muncul listnya admin',
      'Kebetulan lagi nda ada kerjaan tadi jadi langsung gercep ketik ji bro',
    ];
    return {
      text: fallbacks[Math.floor(Math.random() * fallbacks.length)],
      providerLabel: 'FALLBACK_PALU',
    };
  }

  /**
   * Cek apakah 2 pesan list berasal dari pengumuman/kuota yang sama (agar snapshot lama
   * tidak pernah tercampur ke pengumuman baru dari admin).
   */
  public isSameListContext(baseText: string, candidateText: string): boolean {
    const a = this.parseListStructure(baseText);
    const b = this.parseListStructure(candidateText);
    if (a.neededCount !== null && b.neededCount !== null && a.neededCount !== b.neededCount) {
      return false;
    }
    if (a.shiftLabel !== 'Umum' && b.shiftLabel !== 'Umum' && a.shiftLabel !== b.shiftLabel) {
      return false;
    }
    return true;
  }

  /**
   * Memilih berapa banyak nama yang aman dimasukkan ke list berdasarkan:
   * - Sisa slot yang benar-benar masih kosong (misal butuh 5, 1 udah diisi -> maksimal 4!)
   * - Batas maksimal nama per reply dari setting dashboard
   * - Anti-duplikat: lewati nama yang SUDAH tertulis di dalam list!
   * - Opsi neverTakeAllSlots: jika list masih kosong 0 terisi dan jumlah kita = seluruh kuota admin,
   *   sisakan 1 slot kosong supaya admin tidak curiga 1 nomor memborong seluruh shift.
   */
  public selectNamesForList(
    originalText: string,
    availableNames: string[],
    opts?: { maxNamesPerReply?: number; neverTakeAllSlots?: boolean }
  ): {
    selectedNames: string[];
    alreadyListedNames: string[];
    remainingSlots: number | null;
    neededCount: number | null;
    filledCount: number;
    cappedReason: string;
  } {
    const cfg = cargoStore.getConfig();
    const maxPerReply = Math.max(1, opts?.maxNamesPerReply ?? cfg.maxNamesPerReply ?? 5);
    const neverTakeAll = opts?.neverTakeAllSlots ?? cfg.neverTakeAllSlots ?? false;
    const struct = this.parseListStructure(originalText);

    // Filter nama yang SUDAH tertulis di baris bernomor list agar tidak pernah kirim ulang nama yang sama!
    const existingListText = originalText
      .split(/\r?\n/)
      .filter((l) => /^\s*\d{1,2}\s*[.)]\s*\S/.test(l))
      .join(' ')
      .toLowerCase();

    const alreadyListedNames: string[] = [];
    const freshNames: string[] = [];
    for (const name of availableNames) {
      const clean = name.trim().toLowerCase();
      if (!clean) continue;
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const alreadyPresent =
        existingListText.length > 0 && new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(existingListText);
      if (alreadyPresent) alreadyListedNames.push(name);
      else freshNames.push(name);
    }

    if (freshNames.length === 0 && availableNames.length > 0) {
      return {
        selectedNames: [],
        alreadyListedNames,
        remainingSlots: struct.remainingSlots,
        neededCount: struct.neededCount,
        filledCount: struct.filledLines,
        cappedReason: `Semua nama roster sudah ada di dalam list (${alreadyListedNames.join(', ')}).`,
      };
    }

    let limit = Math.min(freshNames.length, maxPerReply);
    let cappedReason =
      alreadyListedNames.length > 0
        ? `Sesuai roster (${limit} org baru, ${alreadyListedNames.length} sudah terlist).`
        : `Sesuai roster aktif (${limit} orang).`;

    if (struct.remainingSlots !== null) {
      if (struct.remainingSlots <= 0) {
        return {
          selectedNames: [],
          alreadyListedNames,
          remainingSlots: 0,
          neededCount: struct.neededCount,
          filledCount: struct.filledLines,
          cappedReason: `List sudah penuh (${struct.filledLines}/${struct.neededCount ?? struct.totalNumberedLines} terisi).`,
        };
      }
      if (limit > struct.remainingSlots) {
        limit = struct.remainingSlots;
        cappedReason = `Disesuaikan ke sisa slot yang kosong (${struct.remainingSlots} orang lagi).`;
      }
    }

    // Jika diminta menyisakan 1 slot supaya tidak memborong seluruh shift saat masih 0 terisi
    if (
      neverTakeAll &&
      struct.neededCount !== null &&
      struct.filledLines === 0 &&
      limit >= struct.neededCount &&
      struct.neededCount > 1
    ) {
      limit = Math.max(1, struct.neededCount - 1);
      cappedReason = `Menyisakan 1 slot kosong agar tidak terlihat memborong semua (${limit}/${struct.neededCount}).`;
    }

    return {
      selectedNames: freshNames.slice(0, limit),
      alreadyListedNames,
      remainingSlots: struct.remainingSlots,
      neededCount: struct.neededCount,
      filledCount: struct.filledLines,
      cappedReason,
    };
  }

  /**
   * Menyalin pesan list admin lalu mengisi slot kosong secara presisi:
   * 1. Jika admin sudah menulis baris bernomor (misal 1. .. 5. atau 1. Irgi .. 5. Wahyu, 6. , 7. , 8. ):
   *    - Pertahankan header, semua nama yang sudah diisi duluan, dan footer.
   *    - Isi baris kosong tepat di tempatnya.
   * 2. Jika admin/orang lain sudah menulis 1..5 dan BELUM menulis nomor 6..8 padahal butuh 8 orang:
   *    - Salin semua pesan lalu LANJUTKAN nomor manual mulai dari 6., 7., 8. dst.
   * 3. Jika admin belum menulis nomor sama sekali (misal "Dibutuhkan 5 orang besok pagi"):
   *    - Salin pesan admin lalu tambahkan 1., 2., 3. dst di bawahnya.
   */
  public composeFilledListReply(
    originalText: string,
    namesToInsert: string[],
    opts?: { prefix?: string; format?: 'COPY_LIST' | 'NUMBERED' | 'COMMA' | 'SIMPLE' }
  ): string {
    const cfg = cargoStore.getConfig();
    const format = opts?.format ?? cfg.replyFormat ?? 'SIMPLE';
    const prefix = (opts?.prefix ?? cfg.replyPrefix ?? '').trim();

    if (namesToInsert.length === 0) return '';

    // Mode non-copy (default SIMPLE: kirim nama-namanya saja baris per baris tanpa salin teks admin)
    if (format !== 'COPY_LIST') {
      return this.formatListReply(namesToInsert, { prefix, format });
    }

    const rawLines = originalText.split(/\r?\n/);
    const struct = this.parseListStructure(originalText);

    // Kumpulkan indeks baris yang merupakan list bernomor kosong & posisi terakhir baris bernomor
    const emptyLineIndexes: number[] = [];
    let lastNumberedIdx = -1;
    let maxNum = 0;

    for (let i = 0; i < rawLines.length; i++) {
      const m = rawLines[i].trim().match(/^(\d{1,2})\s*([.)])\s*(.*)$/);
      if (!m) continue;
      const num = parseInt(m[1], 10);
      if (num < 1 || num > 40) continue;
      lastNumberedIdx = i;
      if (num > maxNum) maxNum = num;
      const content = m[3].trim();
      if (content === '' || /^[-_.…]+$/.test(content)) {
        emptyLineIndexes.push(i);
      }
    }

    const resultLines = [...rawLines];
    let nameIdx = 0;

    // 1. Isi baris bernomor kosong yang sudah disediakan admin
    for (const idx of emptyLineIndexes) {
      if (nameIdx >= namesToInsert.length) break;
      const m = resultLines[idx].trim().match(/^(\d{1,2})\s*([.)])/);
      const numStr = m ? m[1] : String(nameIdx + 1);
      const sep = m ? m[2] : '.';
      resultLines[idx] = `${numStr}${sep} ${namesToInsert[nameIdx]}`;
      nameIdx += 1;
    }

    // 2. Jika masih ada nama yang perlu dimasukkan (nomor belum diketik admin / perlu lanjut nomor 6, 7, 8...)
    if (nameIdx < namesToInsert.length) {
      const continuationLines: string[] = [];
      let nextNum = Math.max(maxNum, struct.highestFilledNumber) + 1;

      if (lastNumberedIdx === -1) {
        // Admin belum ketik nomor sama sekali -> mulai dari 1.
        nextNum = 1;
      }

      while (nameIdx < namesToInsert.length) {
        continuationLines.push(`${nextNum}. ${namesToInsert[nameIdx]}`);
        nextNum += 1;
        nameIdx += 1;
      }

      if (lastNumberedIdx !== -1) {
        // Sisipkan tepat setelah baris bernomor terakhir agar footer (misal @all) tetap di bawah
        resultLines.splice(lastNumberedIdx + 1, 0, ...continuationLines);
      } else {
        // Belum ada baris bernomor -> tambahkan setelah baris kosong pemisah
        if (resultLines.length > 0 && resultLines[resultLines.length - 1].trim() !== '') {
          resultLines.push('');
        }
        resultLines.push(...continuationLines);
      }
    }

    const composed = resultLines.join('\n').trim();
    return prefix ? `${prefix}\n\n${composed}` : composed;
  }

  /**
   * Memformat teks balasan pendaftaran nama ke grup (mode sederhana/non-copy)
   */
  public formatListReply(names: string[], opts?: { prefix?: string; format?: 'COPY_LIST' | 'NUMBERED' | 'COMMA' | 'SIMPLE' }): string {
    const cfg = cargoStore.getConfig();
    const prefix = (opts?.prefix ?? cfg.replyPrefix ?? '').trim();
    const format = opts?.format ?? cfg.replyFormat ?? 'SIMPLE';

    if (names.length === 0) return '';

    let body = '';
    if (format === 'COMMA') {
      body = names.join(', ');
    } else if (format === 'SIMPLE') {
      body = names.join('\n');
    } else {
      body = names.map((n, i) => `${i + 1}. ${n}`).join('\n');
    }

    return prefix ? `${prefix}\n${body}` : body;
  }
}

export const cargoAiService = new CargoAiService();
