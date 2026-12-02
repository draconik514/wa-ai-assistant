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
    return text.replace(/^```json/i, '').replace(/^```/i, '').replace(/```$/i, '').trim();
  }

  public async analyzeMessage(
    messageText: string,
    context: { groupName: string; senderName: string; timestamp: Date }
  ): Promise<ExtractedTask | null> {
    if (messageText.trim().length < 10) {
      return null;
    }

    const currentDateStr = context.timestamp.toISOString();

    const prompt = `
Anda adalah AI Executive Assistant yang bertugas mendengarkan percakapan penting di WhatsApp (grup & personal) dan secara cerdas mendeteksi:
1. Ajakan Meeting / Rapat (online via Zoom/Google Meet atau offline)
2. Ajakan Ketemu / Janji Temu / Diskusi langsung
3. Jadwal Mendadak / Perubahan Jadwal (misal: kuliah diganti, dosen berhalangan, jadwal sidang/praktikum mendadak)
4. Deadline Akreditasi & Pengumpulan Berkas / Borang Prodi
5. Tugas Kuliah / Deadline Form / Dokumen penting

Waktu referensi saat ini (Current Reference Time): ${currentDateStr}
Asal Obrolan / Grup: "${context.groupName}"
Pengirim: "${context.senderName}"

Pesan WhatsApp:
"""
${messageText}
"""

Tugas Anda:
1. Analisis apakah pesan ini memuat salah satu hal di atas yang membutuhkan perhatian, pencatatan jadwal, atau tindakan nyata (is_actionable = true).
2. Obrolan gosip biasa, basa-basi santai, salam ("assalamualaikum", "pagi pak"), stiker, atau info tanpa jadwal/tugas adalah BUKAN actionable (is_actionable = false).
3. Jika actionable, tentukan:
   - type: Pilih salah satu: "AJAKAN_MEETING" | "AJAKAN_KETEMU" | "JADWAL_MENDADAK" | "DEADLINE_AKREDITASI" | "TUGAS_KULIAH" | "PENGUMPULAN_BERKAS" | "EVENT_ACARA" | "LAINNYA"
   - title: Judul singkat padat & jelas (maksimal 7 kata)
   - summary: Ringkasan padat siapa yang mengajak/mengumumkan, apa agendanya, dan siapa yang dituju
   - action_required: Tindakan nyata yang harus dilakukan
   - deadline: Waktu jadwal pertemuan, rapat, atau deadline dalam format ISO 8601 (contoh: 2026-11-12T14:00:00+07:00). Jika tidak ada tanggal sama sekali, isi null.
   - location_or_link: Lokasi pertemuan fisik atau link platform (contoh: "Google Meet", "Zoom"). Jika tidak ada, isi null.
   - urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"
   - confidence_score: angka 0.0 sampai 1.0

Kembalikan HANYA format JSON valid tanpa tanda blok markdown atau penjelasan lain di luar JSON.
`;

    try {
      const responseText = await this.callAI(prompt, true, 0.1);
      if (!responseText) return null;
      return JSON.parse(this.cleanJson(responseText)) as ExtractedTask;
    } catch (err) {
      console.error('[AI] Error parsing analyzeMessage JSON:', err);
      return null;
    }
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
    messages: BufferedMessage[]
  ): Promise<string | null> {
    if (messages.length === 0) return null;

    const transcript = messages
      .map((m) => {
        const time = m.timestamp.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        return `[${time}] ${m.sender}: ${m.text}`;
      })
      .join('\n');

    const prompt = `
Rangkum percakapan grup WhatsApp "${groupName}" berikut ini agar pengguna tidak perlu membaca chat satu per satu.

Transkrip Percakapan (${messages.length} pesan):
"""
${transcript}
"""

Buat rangkuman padat, rapi, dan mudah dibaca dalam bahasa Indonesia dengan format:
📌 Topik Utama:
- ...

💡 Info / Keputusan Penting:
- ... (jika tidak ada, tulis "Tidak ada")

📅 Tugas / Ajakan / Jadwal:
- ... (jika tidak ada, tulis "Tidak ada")

Jangan gunakan tanda markdown ** (bintang dua), gunakan teks polos atau bullet "-" saja agar rapi saat dikirim ke Telegram.
`;

    return this.callAI(prompt, false, 0.2);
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
      allowBusyOrActivityMention?: boolean;
      recentTurns?: { role: string; text: string }[];
    }
  ): Promise<string | null> {
    const isBunda = options?.isBunda ?? senderName.toLowerCase().includes('bunda');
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

    const prompt = isBunda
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
}

export const geminiService = new GeminiService();
