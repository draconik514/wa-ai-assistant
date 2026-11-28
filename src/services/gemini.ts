import { GoogleGenAI } from '@google/genai';
import { config } from '../config/env.js';
import { BufferedMessage } from '../storage/summaryBuffer.js';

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
  deadline?: string | null; // Tanggal & jam jadwal / deadline dalam ISO 8601 (contoh: 2026-11-15T14:00:00+07:00)
  location_or_link?: string | null; // Link Meet/Zoom, nama ruangan, atau tempat ketemuan
  urgency?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  confidence_score?: number;
}

export class GeminiService {
  private ai: GoogleGenAI | null = null;

  constructor() {
    if (config.gemini.apiKey && !config.gemini.apiKey.startsWith('your_')) {
      this.ai = new GoogleGenAI({ apiKey: config.gemini.apiKey });
    }
  }

  public async analyzeMessage(
    messageText: string,
    context: { groupName: string; senderName: string; timestamp: Date }
  ): Promise<ExtractedTask | null> {
    if (!this.ai) {
      console.warn('[Gemini] GEMINI_API_KEY belum dikonfigurasi di .env.');
      return null;
    }

    // Lewati pesan yang terlalu pendek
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
   - title: Judul singkat padat & jelas (maksimal 7 kata), contoh: "Meeting Evaluasi Borang", "Ajakan Ketemu Bahas Skripsi", "Kuliah Pengganti Algoritma"
   - summary: Ringkasan padat siapa yang mengajak/mengumumkan, apa agendanya, dan siapa yang dituju
   - action_required: Tindakan nyata yang harus dilakukan (contoh: "Hadir rapat via Google Meet", "Siapkan data borang standar 4", "Konfirmasi kehadiran ke Pak Dosen")
   - deadline: Waktu jadwal pertemuan, rapat, atau deadline dalam format ISO 8601 (contoh: 2026-11-12T14:00:00+07:00).
     Hitung cerdas jika menyebut "besok jam 2 siang", "hari rabu lusa jam 10 pagi", "nanti malam jam 8", "jumat depan". Jika waktu jam tidak disebutkan, gunakan 09:00:00 untuk meeting/ketemu atau 23:59:00 untuk deadline tugas. Jika tidak ada tanggal sama sekali, isi null.
   - location_or_link: Lokasi pertemuan fisik (contoh: "Ruang Rapat Prodi Lantai 2", "Kafe Kopi Kenangan") atau link platform (contoh: "Google Meet", "Zoom", URL link jika ada). Jika tidak ada, isi null.
   - urgency: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL" (Jadwal mendadak atau deadline hari H/H+1 = CRITICAL/HIGH).
   - confidence_score: angka 0.0 sampai 1.0 seberapa yakin ini agenda/jadwal valid.

Kembalikan HANYA format JSON valid tanpa tanda blok markdown atau penjelasan lain di luar JSON.
`;

    try {
      const response = await this.ai.models.generateContent({
        model: config.gemini.model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });

      const responseText = response.text?.trim() || '';
      if (!responseText) return null;

      const cleanedJson = responseText
        .replace(/^```json/i, '')
        .replace(/^```/i, '')
        .replace(/```$/i, '')
        .trim();

      const parsed: ExtractedTask = JSON.parse(cleanedJson);
      return parsed;
    } catch (err) {
      console.error('[Gemini] Error analyzing message:', err);
      return null;
    }
  }

  public async analyzeVipMessage(
    messageText: string,
    context: { senderName: string; timestamp: Date }
  ): Promise<VipAnalysis | null> {
    if (!this.ai) return null;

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
      const response = await this.ai.models.generateContent({
        model: config.gemini.model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      });
      const text = response.text?.trim() || '';
      if (!text) return null;
      const cleaned = text.replace(/^```json/i, '').replace(/^```/i, '').replace(/```$/i, '').trim();
      return JSON.parse(cleaned) as VipAnalysis;
    } catch (err) {
      console.error('[Gemini] Error analyzing VIP message:', err);
      return null;
    }
  }

  public async summarizeGroupChat(
    groupName: string,
    messages: BufferedMessage[]
  ): Promise<string | null> {
    if (!this.ai || messages.length === 0) return null;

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

    try {
      const response = await this.ai.models.generateContent({
        model: config.gemini.model,
        contents: prompt,
        config: { temperature: 0.2 },
      });
      return response.text?.trim() || null;
    } catch (err) {
      console.error('[Gemini] Error summarizing group chat:', err);
      return null;
    }
  }
}

export const geminiService = new GeminiService();
