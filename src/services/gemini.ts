import { GoogleGenAI } from '@google/genai';
import { config } from '../config/env.js';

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
}

export const geminiService = new GeminiService();
