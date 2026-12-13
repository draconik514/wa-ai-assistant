# 🤖 WhatsApp AI Assistant (Executive Deadline & Task Scheduler)

Sistem otomasi asisten pribadi berbasis kecerdasan buatan (AI) yang mendengarkan percakapan di grup dan chat WhatsApp, menganalisis pesan instruksi/akreditasi/deadline secara otomatis menggunakan **Google Gemini AI**, mengirimkan alert seketika ke **Telegram**, menjadwalkan ke **Google Calendar**, serta mengirimkan **Daily Reminder** setiap pagi ke Telegram & Gmail.

---

## 🌟 Fitur Utama

1. **WhatsApp Listener (Baileys Multi-Device)**
   - Mendengarkan pesan masuk baik dari chat pribadi maupun grup.
   - Dilengkapi **fitur Whitelist Grup**: Anda dapat membatasi bot agar hanya memproses grup-grup penting (misal: `"Teknik Informatika, Prodi S1, Akreditasi"`) agar hemat kuota AI dan terbebas dari spam.
   - Scan QR code sekali di terminal/HP kamu, sesi login tersimpan rapi di folder `auth_info_baileys/`.

2. **AI Brain (Google Gemini Structured Extraction)**
   - Mendeteksi apakah pesan memuat instruksi penting, pengumpulan berkas borang akreditasi, tugas kuliah, formulir, atau rapat.
   - Mengabaikan obrolan santai atau pesan spam (`is_actionable: false`).
   - Melakukan parsing tanggal pintar (misal: "besok jam 5 sore", "jumat lusa pukul 17:00") menjadi format ISO 8601 standar kalender.

3. **Notifikasi Seketika (Telegram Bot)**
   - Begitu AI mendeteksi ada tugas/deadline baru, ringkasan rapi langsung dikirim ke Telegram pribadi Anda lengkap dengan label urgensi, pengirim, nama grup, tenggat waktu, dan link Google Calendar.

4. **Integrasi Google Calendar**
   - Otomatis membuat event baru di kalender Google Anda dengan alarm pengingat (24 jam, 2 jam, dan 30 menit sebelum tenggat waktu).

5. **Daily Digest & Reminder Scheduler (Cron Job)**
   - Setiap pagi (default pukul 07:00 WIB), sistem memeriksa seluruh daftar deadline aktif dan mengirimkan ringkasan tugas hari itu ke Telegram dan/atau Gmail.

---

## 📁 Struktur Direktori

```text
wa-ai-assistant/
├── src/
│   ├── config/
│   │   └── env.ts               # Validasi & konfigurasi environment
│   ├── services/
│   │   ├── whatsapp.ts          # WhatsApp Baileys client & QR generator
│   │   ├── gemini.ts            # Ekstraksi cerdas instruksi & deadline via Gemini
│   │   ├── telegram.ts          # Pengiriman notifikasi seketika & daily digest
│   │   ├── calendar.ts          # Integrasi otomatis ke Google Calendar API
│   │   └── mailer.ts            # Pengiriman email daily digest via Nodemailer
│   ├── storage/
│   │   └── taskStore.ts         # Penyimpanan tugas lokal & proteksi duplikasi
│   ├── jobs/
│   │   └── dailyReminder.ts     # Cron job pengingat deadline harian
│   └── index.ts                 # Main entry point bot
├── credentials/
│   └── service-account.json     # File kredensial Google Cloud Service Account
├── data/
│   └── tasks.json               # Database lokal penyimpan tugas/deadline
├── .env.example                 # Template environment variables
├── package.json
└── tsconfig.json
```

---

## 🚀 Panduan Setup Langkah demi Langkah

### 1. Salin File `.env`
Salin template konfigurasi `.env.example` ke `.env`:
```bash
copy .env.example .env
```

### 2. Dapatkan API Key & Token

#### A. Google Gemini API (Gratis)
1. Buka [Google AI Studio](https://aistudio.google.com/).
2. Buat API Key baru.
3. Masukkan ke `.env`:
   ```env
   GEMINI_API_KEY=AIzaSy...
   ```

#### B. Telegram Bot Token & Chat ID
1. Buka Telegram, cari **@BotFather**.
2. Ketik `/newbot`, ikuti langkahnya sampai mendapatkan **Bot Token** (contoh: `123456789:ABCdef...`).
3. Untuk mendapatkan **Chat ID** pribadi Anda:
   - Cari bot **@userinfobot** di Telegram, klik `/start`.
   - Bot akan membalas dengan ID numerik Anda (contoh: `987654321`).
4. Masukkan ke `.env`:
   ```env
   TELEGRAM_BOT_TOKEN=123456789:ABCdef...
   TELEGRAM_CHAT_ID=987654321
   ```

#### C. Google Calendar API (Opsional tapi Direkomendasikan)
1. Buka [Google Cloud Console](https://console.cloud.google.com/).
2. Buat proyek baru atau pilih proyek yang sudah ada.
3. Aktifkan **Google Calendar API** di *APIs & Services > Library*.
4. Buka *APIs & Services > Credentials* > Buat **Service Account**.
5. Unduh file kunci JSON, lalu letakkan di:
   `credentials/service-account.json`.
6. Buka Google Calendar di browser Anda, klik titik tiga pada kalender Anda > *Settings and sharing* > *Share with specific people*, lalu tambahkan email Service Account tersebut dengan izin *"Make changes to events"*.

#### D. Pengingat Email (Gmail App Password - Opsional)
1. Buka akun Google Anda > *Security* > Aktifkan *2-Step Verification*.
2. Buat **App Password** (Sandi Aplikasi) untuk Mail.
3. Masukkan ke `.env`:
   ```env
   SMTP_USER=emailkamu@gmail.com
   SMTP_PASS=xxxx xxxx xxxx xxxx
   EMAIL_RECIPIENT=emailkamu@gmail.com
   ```

---

## 🧪 Menguji Sistem (Mode Simulasi)

Anda bisa menguji apakah Gemini AI, Telegram, dan Calendar sudah terhubung tanpa harus scan QR WhatsApp terlebih dahulu:

```bash
npm run test:sim
```
*Script ini akan menyimulasikan pesan masuk dari "Admin Jurusan Teknik" yang meminta pengiriman berkas akreditasi, lalu memprosesnya end-to-end ke AI dan notifikasi Anda.*

Untuk menguji Daily Digest pengingat:
```bash
npm run test:digest
```

---

## 📲 Menjalankan WhatsApp Bot

Jalankan perintah berikut:
```bash
npm start
```
1. Terminal akan menampilkan **QR Code**.
2. Buka WhatsApp di HP Anda > **Perangkat Tertaut (Linked Devices)** > **Tautkan Perangkat**.
3. Scan QR Code yang muncul di terminal.
4. Bot akan otomatis tersambung (`BOT BERHASIL TERHUBUNG KE WHATSAPP!`).
5. Setiap kali ada pesan tugas atau deadline akreditasi di grup, bot akan otomatis mengekstraknya dan mengirim notifikasi ke Telegram & Google Calendar Anda!


## v2.0 Features (Multi-Page Console, PWA & Finance CSV Export)
- **5-Page Web Dashboard:** Overview, Akademik & Jadwal, Keuangan & Struk (AI Vision + Export CSV `/api/finance/export.csv`), Materi Kuliah (Second Brain), dan Backup Sandi Terenkripsi AES-256-GCM.
- **Installable PWA:** Dapat dipasang ke layar utama HP (*Add to Home Screen*) melalui `public/manifest.json`.
- **Alarm Bangun Subuh 5x (05:00–06:00):** Pengiriman pesan WA otomatis dengan teks custom via Web Dashboard atau `/bangun_abah` & `/sudah_bangun` di Telegram.
