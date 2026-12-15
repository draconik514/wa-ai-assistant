import { GoogleGenAI } from '@google/genai';
import { config } from '../config/env.js';
import { BufferedMessage, RecentHistoryItem } from '../storage/summaryBuffer.js';
import { TaskItem } from '../storage/taskStore.js';
import { LinkCategory } from '../storage/linkStore.js';
import { aiUsageStore } from '../storage/aiUsageStore.js';
import { activityStore } from '../storage/activityStore.js';

export interface VipAnalysis {
  category: 'DARURAT_MINTA_TOLONG' | 'KHAWATIR_PANGGILAN' | 'TUGAS_KULIAH' | 'CHAT_BIASA';
  summary: string;
  action_required: string;
  deadline: string | null;
}

export interface ExtractedTask {
  is_actionable: boolean;
  is_deadline_update?: boolean;
  course_or_subject?: string | null;
  schedule_change?: {
    is_schedule_change: boolean;
    course: string;
    status: 'MOVED' | 'ONLINE' | 'CANCELED';
    note: string;
  } | null;
  type?:
    | 'AJAKAN_MEETING'
    | 'AJAKAN_KETEMU'
    | 'JADWAL_MENDADAK'
    | 'DEADLINE_AKREDITASI'
    | 'TUGAS_KULIAH'
    | 'PENGUMPULAN_BERKAS'
    | 'EVENT_ACARA'
    | 'LAINNYA';
  title?: string;
  summary?: string;
  action_required?: string;
  deadline?: string | null;
  location_or_link?: string | null;
  urgency?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  confidence_score?: number;
}

export interface ParsedFinanceEntry {
  type: 'EXPENSE' | 'INCOME';
  amount: number;
  category: string;
  title: string;
  merchant?: string | null;
  paymentMethod?: string | null;
  items?: string[];
  dateIso?: string | null;
  notes?: string | null;
}

export interface ExtractedSecretItem {
  service: string;
  username: string;
  secret: string;
  category: 'AKUN' | 'EMAIL' | 'HOSTING' | 'BANK' | 'CATATAN' | 'LAINNYA';
  notes?: string | null;
}

export class GeminiService {
  private ai: GoogleGenAI | null = null;
  private roundRobinToggle = false;

  constructor() {
    if (config.gemini.apiKey && !config.gemini.apiKey.startsWith('your_')) {
      this.ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });
    }
  }

  private hasGrok(): boolean {
    const key = config.grok.apiKey;
    return Boolean(key && !key.startsWith('your_') && !key.includes('_here'));
  }

  private async callGeminiRaw(prompt: string, expectJson: boolean, temperature: number): Promise<string | null> {
    if (!this.ai) return null;
    const response = await this.ai.models.generateContent({
      model: config.gemini.model,
      contents: prompt,
      config: {
        ...(expectJson ? { responseMimeType: 'application/json' } : {}),
        temperature,
      },
    });
    const meta = (response as any).usageMetadata;
    aiUsageStore.recordSuccess('gemini', {
      promptTokens: meta?.promptTokenCount,
      completionTokens: meta?.candidatesTokenCount,
      totalTokens: meta?.totalTokenCount,
    });
    return response.text?.trim() || null;
  }

  private async callGrokRaw(prompt: string, expectJson: boolean, temperature: number): Promise<string | null> {
    if (!this.hasGrok()) return null;

    const baseUrl = config.grok.baseUrl.replace(/\/+$/, '');
    const body: Record<string, any> = {
      model: config.grok.model,
      temperature,
      messages: [{ role: 'user', content: prompt }],
    };
    if (expectJson) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.grok.apiKey}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Grok/Groq HTTP ${res.status}: ${errText}`);
    }

    const data = (await res.json()) as any;
    aiUsageStore.recordSuccess('groq', {
      promptTokens: data?.usage?.prompt_tokens,
      completionTokens: data?.usage?.completion_tokens,
      totalTokens: data?.usage?.total_tokens,
      rateLimitRequestsLimit: res.headers.get('x-ratelimit-limit-requests'),
      rateLimitRequestsRemaining: res.headers.get('x-ratelimit-remaining-requests'),
      rateLimitTokensLimit: res.headers.get('x-ratelimit-limit-tokens'),
      rateLimitTokensRemaining: res.headers.get('x-ratelimit-remaining-tokens'),
    });
    return data?.choices?.[0]?.message?.content?.trim() || null;
  }

  /**
   * Memanggil AI dengan dukungan hybrid Gemini + Grok/Groq (fallback atau round_robin)
   */
  private async callAI(prompt: string, expectJson: boolean, temperature = 0.1): Promise<string | null> {
    const canGemini = Boolean(this.ai);
    const canGrok = this.hasGrok();

    if (!canGemini && !canGrok) {
      console.warn('[AI] Tidak ada API Key Gemini maupun Grok yang dikonfigurasi di .env.');
      return null;
    }

    let useGrokFirst = false;
    if (config.grok.mode === 'round_robin' && canGemini && canGrok) {
      this.roundRobinToggle = !this.roundRobinToggle;
      useGrokFirst = this.roundRobinToggle;
    } else if (!canGemini && canGrok) {
      useGrokFirst = true;
    }

    const providers = useGrokFirst
      ? [
          { name: 'Grok', fn: () => this.callGrokRaw(prompt, expectJson, temperature) },
          ...(canGemini ? [{ name: 'Gemini', fn: () => this.callGeminiRaw(prompt, expectJson, temperature) }] : []),
        ]
      : [
          { name: 'Gemini', fn: () => this.callGeminiRaw(prompt, expectJson, temperature) },
          ...(canGrok ? [{ name: 'Grok', fn: () => this.callGrokRaw(prompt, expectJson, temperature) }] : []),
        ];

    for (const provider of providers) {
      try {
        const result = await provider.fn();
        if (result) {
          return result.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
        }
      } catch (err: any) {
        const key = provider.name === 'Gemini' ? 'gemini' : 'groq';
        aiUsageStore.recordError(key, err?.message || String(err));
        console.warn(`[AI] ${provider.name} gagal/limit, mencoba cadangan jika tersedia...`, err);
      }
    }

    return null;
  }

  private cleanJson(text: string): string {
    let cleaned = text.replace(/^```json/i, '').replace(/^```/i, '').replace(/```$/i, '').trim();
    const firstBrace = cleaned.indexOf('{');
    const firstBracket = cleaned.indexOf('[');
    const start =
      firstBrace === -1
        ? firstBracket
        : firstBracket === -1
        ? firstBrace
        : Math.min(firstBrace, firstBracket);
    const endBrace = cleaned.lastIndexOf('}');
    const endBracket = cleaned.lastIndexOf(']');
    const end = Math.max(endBrace, endBracket);
    if (start !== -1 && end !== -1 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
    return cleaned.replace(/,\s*([}\]])/g, '$1');
  }

  private safeParseJson<T>(raw: string | null): T | null {
    if (!raw) return null;
    try {
      return JSON.parse(this.cleanJson(raw)) as T;
    } catch (err) {
      console.error('[AI] Safe JSON parse error:', err);
      return null;
    }
  }

  public async analyzeMessage(
    messageText: string,
    context: { groupName: string; senderName: string; timestamp: Date; isCasualGroup?: boolean; knownCourses?: string[] }
  ): Promise<ExtractedTask | null> {
    if (messageText.trim().length < 10) {
      return null;
    }

    const currentDateStr = context.timestamp.toISOString();
    const tzOffset = '+08:00';
    const coursesHint = context.knownCourses?.length
      ? `Daftar mata kuliah pengguna: ${context.knownCourses.join(', ')}`
      : '';

    const prompt = `
Anda adalah AI Academic & Executive Assistant yang sangat teliti menganalisis pesan WhatsApp.
Waktu referensi saat ini: ${currentDateStr} (Timezone lokal pengguna: ${tzOffset} / WITA).
Asal Obrolan / Grup: "${context.groupName}" (${context.isCasualGroup ? 'Grup Santai/Hobi' : 'Grup Akademik/Penting'})
Pengirim: "${context.senderName}"
${coursesHint}

Pesan WhatsApp:
"""
${messageText}
"""

ATURAN KETAT:
1. OBROLAN NONGKRONG / BASA-BASI / CANDAAN / AJAKAN MAIN SANTAI (bukan tugas kuliah, bukan dosen, bukan rapat kerja tugas kelompok) = is_actionable: false!
2. JANGAN PERNAH MENGARANG ATAU MENEBAK TANGGAL DEADLINE! Hanya isi field "deadline" (ISO 8601 dengan offset ${tzOffset}) jika pesan secara EKSPILISIT menyebutkan tanggal/hari/jam pasti (misal "tanggal 30", "besok jam 14.00", "Jumat 23:59"). Jika tanggal tidak disebutkan atau masih samar ("nanti", "secepatnya"), WAJIB isi deadline: null.
3. DETEKSI PERUBAHAN DEADLINE TUGAS: Jika pesan mengabarkan perubahan/perpanjangan/pengunduran deadline tugas yang sudah ada (misal: "deadline basic pemrograman diundur jadi tanggal 30"), set "is_actionable": true, "is_deadline_update": true, dan isi "course_or_subject" dengan nama mata kuliah/tugasnya (misal "Basic Pemrograman").
4. DETEKSI PERUBAHAN JADWAL KELAS HARI INI: Jika dosen/komting mengumumkan kelas pindah ruang, jadi online Zoom/Meet, atau libur/dibatalkan, isi object "schedule_change" dengan { "is_schedule_change": true, "course": "Nama Matkul", "status": "MOVED"|"ONLINE"|"CANCELED", "note": "ringkasan singkat ruang/link/alasan" }. Jika bukan perubahan jadwal kelas, isi null.
5. Jika actionable, tentukan:
   - type: "AJAKAN_MEETING" | "AJAKAN_KETEMU" | "JADWAL_MENDADAK" | "DEADLINE_AKREDITASI" | "TUGAS_KULIAH" | "PENGUMPULAN_BERKAS" | "EVENT_ACARA" | "LAINNYA"
   - title: Judul singkat padat (maksimal 7 kata)
   - summary: Ringkasan padat fakta pasti saja
   - action_required: Tindakan nyata yang harus dilakukan
   - deadline: ISO 8601 (${tzOffset}) HANYA jika jelas di pesan, selain itu null
   - location_or_link: Lokasi/ruang/link Zoom jika ada, selain itu null
   - urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"
   - confidence_score: 0.0 sampai 1.0

Kembalikan HANYA JSON valid tanpa markdown fence atau komentar.
`;

    const responseText = await this.callAI(prompt, true, 0.1);
    return this.safeParseJson<ExtractedTask>(responseText);
  }

  public async analyzeVipMessage(
    messageText: string,
    context: { senderName: string; timestamp: Date }
  ): Promise<VipAnalysis | null> {
    const prompt = `
Anda adalah asisten pribadi darurat yang menganalisis pesan WhatsApp dari kontak VIP kesayangan ("${context.senderName}").
Waktu saat ini: ${context.timestamp.toISOString()}

Pesan:
"""
${messageText}
"""

Tugas Anda:
Klasifikasikan maksud pesan ini ke dalam salah satu kategori:
- "DARURAT_MINTA_TOLONG": Meminta bantuan, keadaan darurat, atau sangat mendesak.
- "KHAWATIR_PANGGILAN": Memanggil dengan nada khawatir/mencari/menuntut perhatian (contoh: "abiii!", "sayang?", "kok ga bales", "dimana?").
- "TUGAS_KULIAH": Meminta bantuan mengerjakan tugas kuliah, makalah, kuis, atau deadline akademik.
- "CHAT_BIASA": Chat biasa/kasih sayang/obrolan harian.

Berikan output JSON valid:
{
  "category": "...",
  "summary": "Ringkasan singkat isi pesan & emosinya (maksimal 2 kalimat)",
  "action_required": "Apa yang sebaiknya segera dilakukan sekarang",
  "deadline": "Format ISO 8601 jika ada deadline tugas, atau null"
}
`;

    try {
      const text = await this.callAI(prompt, true, 0.1);
      if (!text) return null;
      return JSON.parse(this.cleanJson(text)) as VipAnalysis;
    } catch (err) {
      console.error('[AI] Error parsing analyzeVipMessage JSON:', err);
      return null;
    }
  }

  public async summarizeGroupChat(
    groupName: string,
    messages: BufferedMessage[],
    style: 'academic' | 'casual' = 'academic'
  ): Promise<string | null> {
    if (messages.length === 0) return null;

    const transcript = messages
      .map((m) => {
        const time = m.timestamp.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        return `[${time}] ${m.sender}: ${m.text}`;
      })
      .join('\n');

    const prompt =
      style === 'academic'
        ? `
Anda adalah asisten kuliah yang HANYA merangkum informasi PASTI & PENTING berkaitan dengan perkuliahan, dosen, mata kuliah, tugas, praktikum, jadwal kelas, ujian, atau pengumuman resmi kampus dari grup "${groupName}".
ABAIKAN SEPENUHNYA obrolan nongkrong, ajakan main/ngopi, candaan, gosip, atau chat yang tidak berkaitan dengan kuliah/tugas!
Jika seluruh isi transkrip ternyata hanya obrolan santai/nongkrong tanpa info kuliah penting, balas persis dengan kata: NO_IMPORTANT_INFO

Transkrip Percakapan (${messages.length} pesan):
"""
${transcript}
"""

Jika ADA info kuliah/dosen/tugas penting, buat rangkuman padat dalam Bahasa Indonesia:
🎓 Info Dosen & Mata Kuliah:
- ...

📅 Tugas / Perubahan Jadwal / Deadline Pasti:
- ... (jika tidak ada, tulis "Tidak ada")

📎 Materi / Link Penting:
- ... (jika tidak ada, tulis "Tidak ada")

Jangan gunakan tanda markdown ** (bintang dua), gunakan teks polos atau bullet "-" saja.
`
        : `
Rangkum percakapan grup santai/hobi/project "${groupName}" berikut ini agar pengguna langsung tahu info menarik, ide, tools, atau diskusi utamanya.

Transkrip Percakapan (${messages.length} pesan):
"""
${transcript}
"""

Buat rangkuman padat dalam Bahasa Indonesia:
✨ Topik & Info Menarik:
- ...

💡 Resource / Link / Insight Tambahan:
- ... (jika tidak ada, tulis "Tidak ada")

Jangan gunakan tanda markdown ** (bintang dua), gunakan teks polos atau bullet "-" saja.
`;

    const res = await this.callAI(prompt, false, 0.2);
    if (!res || res.trim().toUpperCase().includes('NO_IMPORTANT_INFO')) {
      return null;
    }
    return res;
  }

  /**
   * Fitur 1A: Transkrip Voice Note / Audio menggunakan Groq Whisper API Key Khusus Media
   */
  public async transcribeAudioWithGroqMedia(
    audioBuffer: Buffer,
    mimeType: string = 'audio/ogg'
  ): Promise<string | null> {
    const mediaKey = config.grok.mediaApiKey;
    if (!mediaKey || mediaKey.startsWith('your_')) {
      console.warn('[MediaAI] GROK_MEDIA_API_KEY belum diisi, skip transkrip Voice Note.');
      return null;
    }

    try {
      const ext = mimeType.includes('mp4') || mimeType.includes('m4a')
        ? 'm4a'
        : mimeType.includes('mpeg') || mimeType.includes('mp3')
        ? 'mp3'
        : 'ogg';

      const form = new FormData();
      const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
      form.append('file', blob, `voicenote.${ext}`);
      form.append('model', 'whisper-large-v3-turbo');
      form.append('language', 'id');

      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${mediaKey}`,
        },
        body: form,
      });

      if (!res.ok) {
        const err = await res.text();
        aiUsageStore.recordError('groqMedia', `HTTP ${res.status}: ${err}`);
        console.error('[MediaAI] Groq Whisper error:', res.status, err);
        return null;
      }

      const data = (await res.json()) as { text?: string };
      aiUsageStore.recordSuccess('groqMedia', {
        rateLimitRequestsLimit: res.headers.get('x-ratelimit-limit-requests'),
        rateLimitRequestsRemaining: res.headers.get('x-ratelimit-remaining-requests'),
        rateLimitTokensLimit: res.headers.get('x-ratelimit-limit-tokens'),
        rateLimitTokensRemaining: res.headers.get('x-ratelimit-remaining-tokens'),
      });
      return data.text?.trim() || null;
    } catch (err: any) {
      aiUsageStore.recordError('groqMedia', err?.message || String(err));
      console.error('[MediaAI] Error transcribing audio:', err);
      return null;
    }
  }

  /**
   * Fitur 1B: Ekstrak teks & info penting dari Gambar atau Dokumen PDF menggunakan Gemini Multimodal
   */
  public async extractTextFromImageOrPdf(
    fileBuffer: Buffer,
    mimeType: string
  ): Promise<string | null> {
    if (!this.ai) return null;

    try {
      const prompt = `
Bacalah isi gambar atau dokumen PDF ini dengan teliti.
Ekstrak seluruh informasi penting yang tertulis di dalamnya (terutama jika ada pengumuman kampus/prodi, jadwal kuliah, undangan meeting, surat edaran, tugas, atau deadline).
Tuliskan ringkasan isi lengkapnya dalam Bahasa Indonesia yang jelas. Jika ini hanya stiker/meme kosong tanpa informasi teks penting, balas tepat: "NO_IMPORTANT_TEXT".
      `.trim();

      const response = await this.ai.models.generateContent({
        model: config.gemini.model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  data: fileBuffer.toString('base64'),
                  mimeType,
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: { temperature: 0.1 },
      });

      const meta = (response as any).usageMetadata;
      aiUsageStore.recordSuccess('gemini', {
        promptTokens: meta?.promptTokenCount,
        completionTokens: meta?.candidatesTokenCount,
        totalTokens: meta?.totalTokenCount,
      });

      const out = response.text?.trim() || '';
      if (!out || out === 'NO_IMPORTANT_TEXT') return null;
      return out;
    } catch (err: any) {
      aiUsageStore.recordError('gemini', err?.message || String(err));
      console.error('[MediaAI] Error extracting image/PDF:', err);
      return null;
    }
  }

  /**
   * Fitur 3: Jawab pertanyaan user di Telegram (/tanya) berdasarkan daftar tugas & obrolan terbaru
   */
  public async answerUserQuestion(
    question: string,
    tasks: TaskItem[],
    recentMessages: RecentHistoryItem[]
  ): Promise<string | null> {
    const tasksContext =
      tasks.length === 0
        ? '(Tidak ada tugas/deadline aktif saat ini)'
        : tasks
            .map((t, i) => {
              const dl = t.deadlineIso
                ? new Date(t.deadlineIso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })
                : 'Tanpa deadline';
              return `${i + 1}. [${t.type} | ${t.urgency}] ${t.title} — Deadline: ${dl} | Grup: ${t.groupName} | Info: ${t.summary} | Lokasi: ${t.locationOrLink || '-'}`;
            })
            .join('\n');

    const chatContext =
      recentMessages.length === 0
        ? '(Belum ada riwayat chat terbaru)'
        : recentMessages
            .map((m) => {
              const time = m.timestamp.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
              return `[${time}] [${m.groupName}] ${m.sender}: ${m.text}`;
            })
            .join('\n');

    const prompt = `
Anda adalah asisten pribadi AI pengguna. Jawablah pertanyaan pengguna secara akurat, padat, dan ramah berdasarkan data tugas aktif dan riwayat pesan WhatsApp terbaru di bawah ini.

Waktu sekarang: ${new Date().toLocaleString('id-ID', { dateStyle: 'full', timeStyle: 'short' })}

Daftar Tugas & Jadwal Aktif:
${tasksContext}

Riwayat Chat WhatsApp Terbaru:
${chatContext}

Pertanyaan Pengguna:
"${question}"

Jawab dalam Bahasa Indonesia yang jelas dan langsung ke inti (jangan gunakan markdown ** agar rapi di Telegram). Jika informasinya tidak ada dalam data di atas, katakan jujur bahwa informasinya belum tercatat.
`;

    return this.callAI(prompt, false, 0.2);
  }

  /**
   * Membuat balasan otomatis yang aman & sesuai persona khusus VIP (Bunda vs Tiwi)
   */
  public async generateVipAutoReply(
    senderName: string,
    messageText: string,
    options?: {
      isBunda?: boolean;
      isGuest?: boolean;
      allowBusyOrActivityMention?: boolean;
      recentTurns?: { role: string; text: string }[];
    }
  ): Promise<string | null> {
    const isBunda = options?.isBunda ?? senderName.toLowerCase().includes('bunda');
    const isGuest = options?.isGuest ?? false;
    const activeActivity = activityStore.getActive();
    const allowBusy = options?.allowBusyOrActivityMention !== false;
    const activityContext =
      allowBusy && activeActivity
        ? `\nInfo Kegiatan Abi Saat Ini: Abi sedang "${activeActivity.description}" (perkiraan selesai jam ${activeActivity.endTimeLabel}).`
        : '';

    const historyBlock =
      options?.recentTurns && options.recentTurns.length > 0
        ? `\nRiwayat Percakapan Terakhir:\n${options.recentTurns
            .map((t) => `${t.role}: ${t.text}`)
            .join('\n')}\n`
        : '';

    const tiwiInstruction = allowBusy
      ? activeActivity
        ? `WAJIB beri tahu Tiwi (baru pertama kali ini saja) bahwa Abi sekarang lagi "${activeActivity.description}" sampai sekitar jam ${activeActivity.endTimeLabel}, dengan kata penuh kasih sayang. Contoh: "Sabar ya sayang, Abi lagi ${activeActivity.description} sampai jam ${activeActivity.endTimeLabel}, nanti selesai langsung Abi kabarin ya cinta ❤️"`
        : `Beri tahu Tiwi dengan lembut (baru pertama kali ini saja) bahwa Abi lagi sibuk sebentar dan sebentar lagi langsung dihubungi, contoh: "Iyaa sayang sabar yah, Abi lagi sibuk sebentar, nanti langsung Abi kabarin ya cinta ❤️"`
      : `ATURAN SANGAT PENTING: JANGAN mengulang lagi kata "sibuk" atau kegiatan Abi (karena sudah diberi tahu sebelumnya!). Langsung balas dan tanggapi isi chat Tiwi dengan nyambung, romantis, penuh kasih sayang, perhatian, dan cinta sesuai alur obrolan!`;

    const prompt = isGuest
      ? `
Anda bertindak sebagai asisten AI WhatsApp milik "Abi" yang sedang diuji coba (tes) oleh seorang tamu/kenalan ("${senderName}").${historyBlock}
Pesan terbaru dari tamu:
"""
${messageText}
"""

Aturan WAJIB:
1. Gunakan bahasa Indonesia yang ramah, santai, sopan, dan membantu (seperti teman/asisten teknis yang asik).
2. DILARANG KERAS memakai panggilan romantis seperti "sayang", "cinta", "cantik", atau memanggil "Bunda".
3. Jawab dan tanggapi APAPUN yang dia chat secara nyambung sesuai riwayat percakapan terakhir.
4. Jika dia bertanya tentang cara membuat bot WhatsApp (seperti arsitektur bot ini), jelaskan dengan jelas dan ringkas (misal: pakai Node.js + library Baileys untuk koneksi WA Web, Gemini API untuk otak AI-nya, dan PM2 di VPS agar jalan 24 jam).
5. Buat jawaban ringkas, jelas, dan enak dibaca di WhatsApp (1-4 kalimat, atau poin singkat jika menjelaskan langkah teknis).
6. Akhiri kalimat paling belakang dengan: (bot abi)
`
      : isBunda
      ? `
Anda bertindak sebagai cucu bernama "Abi" yang membalas pesan/Voice Note dari nenek tersayang bernama "Bunda".${activityContext}
Pesan/Voice Note dari Bunda:
"""
${messageText}
"""

Aturan WAJIB:
1. Gunakan bahasa Indonesia yang sangat sopan, hormat, santun, dan hangat sebagai cucu kepada neneknya.
2. Panggil "Bunda" dan sebut diri kamu "Abi".
3. DILARANG KERAS menggunakan kata "sayang".
4. DILARANG KERAS menambahkan label "(bot abi)" atau menyebut kata bot/AI.
5. Jika ada Info Kegiatan Abi Saat Ini, beri tahu Bunda dengan sopan bahwa Abi sedang kegiatan tersebut sampai jam ${activeActivity?.endTimeLabel || 'nanti'} dan setelah itu langsung dikerjakan/dihubungi. Jika tidak ada, jawab sesuai konteks permintaan Bunda.
6. Buat singkat 1-2 kalimat natural seperti chat WhatsApp biasa.
`
      : `
Anda bertindak sebagai asisten AI penuh cinta milik "Abi" yang membalas pesan WhatsApp dari pacar kesayangan Abi bernama "Tiwi".${activityContext}${historyBlock}
Pesan terbaru dari Tiwi:
"""
${messageText}
"""

Aturan WAJIB:
1. Gunakan bahasa Indonesia yang sangat manis, lembut, manja, hangat, dan penuh rasa sayang & cinta (panggil "sayang" / "cinta" / "cantik").
2. ${tiwiInstruction}
3. Pastikan balasan nyambung dengan isi pesan terbaru Tiwi dan riwayat percakapan terakhir.
4. Buat singkat 1-3 kalimat natural seperti chat pacar yang penuh kasih sayang.
5. WAJIB akhiri kalimat paling belakang dengan persis teks: (bot abi)
`;

    const rawReply = await this.callAI(prompt, false, 0.45);
    if (!rawReply) return null;

    let cleaned = rawReply.replace(/^["']|["']$/g, '').trim();
    if (isBunda) {
      cleaned = cleaned.replace(/\s*\(bot abi\)\s*/gi, '').trim();
      return cleaned;
    }

    if (!/\(bot abi\)\s*$/i.test(cleaned)) {
      cleaned = `${cleaned} (bot abi)`;
    }
    return cleaned;
  }

  /**
   * Merangkum kumpulan chat VIP selama 5 menit agar tersusun rapi dan jelas maksudnya
   */
  public async summarizeVipBatch(
    senderName: string,
    messages: BufferedMessage[]
  ): Promise<{ summary: string; action_required: string; deadline: string | null } | null> {
    if (messages.length === 0) return null;

    const transcript = messages
      .map((m) => {
        const time = m.timestamp.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        return `[${time}] ${m.text}`;
      })
      .join('\n');

    const prompt = `
Rangkum rangkaian pesan WhatsApp dari kontak VIP "${senderName}" dalam 5 menit terakhir agar pengguna langsung paham maksud utuhnya tanpa harus membaca satu per satu spam chat-nya.

Pesan-pesan (${messages.length} chat):
"""
${transcript}
"""

Berikan output JSON valid:
{
  "summary": "Ringkasan yang tersusun rapi, jelas kata-katanya, menangkap emosi & inti maksud dari seluruh chat tersebut",
  "action_required": "Tindakan atau balasan yang sebaiknya dilakukan sekarang",
  "deadline": "Format ISO 8601 jika ada deadline/jadwal, atau null"
}
`;

    try {
      const text = await this.callAI(prompt, true, 0.2);
      if (!text) return null;
      return JSON.parse(this.cleanJson(text)) as {
        summary: string;
        action_required: string;
        deadline: string | null;
      };
    } catch (err) {
      console.error('[AI] Error summarizing VIP batch:', err);
      return null;
    }
  }

  /**
   * Menamai dan mengkategorikan URL untuk fitur Link Vault berdasarkan konteks pesan WA
   */
  public async labelLink(
    url: string,
    messageText: string,
    groupName: string
  ): Promise<{ label: string; category: LinkCategory }> {
    const fallbackCategory: LinkCategory = url.includes('drive.google') || url.includes('onedrive')
      ? 'DRIVE'
      : url.includes('zoom.us') || url.includes('meet.google')
      ? 'MEETING'
      : url.includes('forms.gle') || url.includes('docs.google.com/forms')
      ? 'FORM'
      : 'LAINNYA';

    const prompt = `
Berikan judul singkat yang rapi (maksimal 7 kata) dan kategori untuk tautan (URL) yang dikirim di grup WhatsApp "${groupName}" ini.

URL: ${url}
Konteks Pesan:
"""
${messageText.slice(0, 400)}
"""

Pilih kategori salah satu: "DRIVE" | "MEETING" | "FORM" | "KAMPUS" | "LAINNYA"
Kembalikan JSON valid saja:
{
  "label": "Judul singkat rapi (misal: Link Presensi Jarkom Pertemuan 7)",
  "category": "..."
}
`;

    try {
      const text = await this.callAI(prompt, true, 0.1);
      if (text) {
        const parsed = JSON.parse(this.cleanJson(text)) as { label?: string; category?: LinkCategory };
        if (parsed.label) {
          return {
            label: parsed.label,
            category: parsed.category || fallbackCategory,
          };
        }
      }
    } catch {
      // Gunakan fallback jika AI sedang sibuk
    }

    return {
      label: `Link dari ${groupName}`,
      category: fallbackCategory,
    };
  }

  /**
   * Analisis foto struk belanja atau screenshot bukti transfer/QRIS dengan Gemini Vision
   */
  public async analyzeReceiptImage(
    buffer: Buffer,
    mimeType: string,
    caption?: string
  ): Promise<ParsedFinanceEntry | null> {
    if (!this.ai) return null;
    try {
      const prompt = `
Anda adalah AI akuntan pribadi yang membaca foto struk belanja, nota, atau screenshot bukti pembayaran QRIS / transfer bank / e-wallet Indonesia.
${caption ? `Catatan tambahan dari pengguna: "${caption}"` : ''}
Tanggal sekarang: ${new Date().toISOString()}

Ekstrak data transaksi secara akurat ke dalam JSON valid SAJA:
{
  "type": "EXPENSE" atau "INCOME" (gunakan INCOME hanya jika ini bukti uang masuk/transfer diterima/gaji/kiriman),
  "amount": angka bulat total nominal rupiah TANPA titik/koma/Rp (misal 45000),
  "category": pilih salah satu: "Makan & Minum" | "Transport" | "Kuliah & Buku" | "Belanja" | "Tagihan & Kuota" | "Hiburan" | "Pemasukan / Kiriman" | "Lainnya",
  "title": "Deskripsi singkat transaksi (maks 7 kata)",
  "merchant": "Nama toko/merchant/pengirim jika terlihat, atau null",
  "paymentMethod": "QRIS" | "Transfer Bank" | "E-Wallet" | "Tunai" | "Kartu" | null,
  "items": ["item 1 (harga)", "item 2 (harga)"],
  "dateIso": "ISO 8601 tanggal transaksi jika jelas di struk, atau null",
  "notes": "Catatan singkat tambahan jika ada, atau null"
}
Jika gambar BUKAN struk/bukti pembayaran/transaksi keuangan, kembalikan { "amount": 0 }.
`;
      const response = await this.ai.models.generateContent({
        model: config.gemini.model,
        contents: [
          {
            inlineData: {
              data: buffer.toString('base64'),
              mimeType: mimeType || 'image/jpeg',
            },
          },
          prompt,
        ],
        config: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      });
      aiUsageStore.recordSuccess('gemini', {
        promptTokens: response.usageMetadata?.promptTokenCount,
        completionTokens: response.usageMetadata?.candidatesTokenCount,
        totalTokens: response.usageMetadata?.totalTokenCount,
      });
      const parsed = this.safeParseJson<ParsedFinanceEntry>(response.text || '');
      if (!parsed || !parsed.amount || parsed.amount <= 0) return null;
      return {
        type: parsed.type === 'INCOME' ? 'INCOME' : 'EXPENSE',
        amount: Math.round(Number(parsed.amount)),
        category: parsed.category || 'Lainnya',
        title: parsed.title || parsed.merchant || 'Transaksi Struk',
        merchant: parsed.merchant || null,
        paymentMethod: parsed.paymentMethod || 'QRIS/Struk',
        items: Array.isArray(parsed.items) ? parsed.items : [],
        dateIso: parsed.dateIso || null,
        notes: parsed.notes || caption || null,
      };
    } catch (err: any) {
      aiUsageStore.recordError('gemini', err?.message || String(err));
      console.error('[AI] Error analyzeReceiptImage:', err);
      return null;
    }
  }

  /**
   * Parse teks catatan keuangan cepat (misal: "25k kopi + nasi goreng", "500rb kiriman ortu")
   */
  public async parseFinanceText(
    text: string,
    defaultType: 'EXPENSE' | 'INCOME' = 'EXPENSE'
  ): Promise<ParsedFinanceEntry | null> {
    const prompt = `
Ekstrak catatan keuangan berbahasa Indonesia berikut ke JSON valid:
Teks: "${text}"
Tipe default: "${defaultType}"

Format JSON:
{
  "type": "EXPENSE" | "INCOME",
  "amount": angka bulat rupiah (contoh "25k" -> 25000, "1.5jt" -> 1500000),
  "category": "Makan & Minum" | "Transport" | "Kuliah & Buku" | "Belanja" | "Tagihan & Kuota" | "Hiburan" | "Pemasukan / Kiriman" | "Lainnya",
  "title": "Deskripsi singkat rapi",
  "paymentMethod": "Tunai" | "QRIS" | "Transfer Bank" | null
}
`;
    const raw = await this.callAI(prompt, true, 0.1);
    const parsed = this.safeParseJson<ParsedFinanceEntry>(raw);
    if (parsed && parsed.amount > 0) {
      return {
        type: parsed.type === 'INCOME' ? 'INCOME' : defaultType,
        amount: Math.round(Number(parsed.amount)),
        category: parsed.category || (defaultType === 'INCOME' ? 'Pemasukan / Kiriman' : 'Lainnya'),
        title: parsed.title || text.slice(0, 60),
        paymentMethod: parsed.paymentMethod || null,
      };
    }

    // Fallback regex cepat jika AI limit
    const m = text.match(/(\d+(?:[.,]\d+)?)\s*(jt|juta|rb|ribu|k)?\b/i);
    if (!m) return null;
    let num = parseFloat(m[1].replace(/\./g, '').replace(',', '.'));
    const unit = (m[2] || '').toLowerCase();
    if (unit === 'jt' || unit === 'juta') num *= 1_000_000;
    else if (unit === 'rb' || unit === 'ribu' || unit === 'k') num *= 1_000;
    const title = text.replace(m[0], '').trim() || (defaultType === 'INCOME' ? 'Pemasukan' : 'Pengeluaran');
    return {
      type: defaultType,
      amount: Math.round(num),
      category: defaultType === 'INCOME' ? 'Pemasukan / Kiriman' : 'Lainnya',
      title,
      paymentMethod: null,
    };
  }

  /**
   * Second Brain: Merangkum & mengelompokkan materi kuliah berdasarkan mata kuliah
   */
  public async summarizeAcademicMaterial(params: {
    fileName?: string | null;
    textContent: string;
    groupName: string;
    knownCourses?: string[];
  }): Promise<{ course: string; title: string; summaryPoints: string[] } | null> {
    const prompt = `
Anda adalah asisten Second Brain kuliah. Analisis file/materi/foto papan tulis berikut dari grup "${params.groupName}".
${params.fileName ? `Nama file: "${params.fileName}"` : ''}
${params.knownCourses?.length ? `Daftar mata kuliah yang sudah ada: ${params.knownCourses.join(', ')}` : ''}

Isi/Teks:
"""
${params.textContent.slice(0, 3500)}
"""

Klasifikasikan ke dalam JSON valid SAJA:
{
  "course": "Nama Mata Kuliah yang rapi & konsisten (cocokkan dengan daftar jika mirip, atau 'Umum' jika tidak jelas)",
  "title": "Judul materi singkat & jelas (maks 8 kata)",
  "summaryPoints": ["Poin penting 1", "Poin penting 2", "Poin penting 3"]
}
`;
    const raw = await this.callAI(prompt, true, 0.2);
    const parsed = this.safeParseJson<{ course?: string; title?: string; summaryPoints?: string[] }>(raw);
    if (!parsed) return null;
    return {
      course: parsed.course || 'Umum',
      title: parsed.title || params.fileName || 'Materi Kuliah',
      summaryPoints: Array.isArray(parsed.summaryPoints) ? parsed.summaryPoints.slice(0, 5) : [],
    };
  }

  /**
   * Ekstrak akun / sandi / catatan rahasia dari self-chat WA pemilik (teks maupun hasil OCR screenshot)
   */
  public async extractSecretsFromSelfChat(textContent: string): Promise<ExtractedSecretItem[]> {
    if (!textContent || textContent.trim().length < 4) return [];
    const prompt = `
Anda adalah sistem Password & Secret Backup Vault pribadi milik pengguna.
Pengguna mengirim pesan teks atau screenshot ke chat WhatsApp nomornya sendiri untuk menyimpan sandi/akun/rahasia agar tidak hilang.

Isi Pesan / Hasil OCR Gambar:
"""
${textContent.slice(0, 3000)}
"""

Tugas Anda:
- Deteksi apakah isi di atas mengandung password, PIN, akun login (email/username + password), API key, token, atau catatan rahasia.
- Jika BUKAN sandi/akun/rahasia (misalnya sekadar kirim file tugas/laporan biasa, link artikel, atau tes pesan), kembalikan: { "items": [] }
- Jika ADA sandi/akun/rahasia, ekstrak SEMUA pasangan akun yang terlihat ke JSON valid:
{
  "items": [
    {
      "service": "Nama layanan/website/akun (misal: IDwebhost, Gmail, Kampus, WiFi, GitHub)",
      "username": "Email / username / nomor HP jika ada, atau '-'",
      "secret": "Password / PIN / token / isi rahasia persis seperti tertulis",
      "category": "AKUN" | "EMAIL" | "HOSTING" | "BANK" | "CATATAN" | "LAINNYA",
      "notes": "Konteks singkat jika ada, atau null"
    }
  ]
}
Kembalikan HANYA JSON valid.
`;
    const raw = await this.callAI(prompt, true, 0.1);
    const parsed = this.safeParseJson<{ items?: ExtractedSecretItem[] }>(raw);
    if (!parsed || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter((i) => i && typeof i.secret === 'string' && i.secret.trim().length > 0);
  }
}

export const geminiService = new GeminiService();
