import dotenv from 'dotenv';
import path from 'path';

// Load base .env first, then optional instance override (e.g., ENV_FILE=.env.adik)
dotenv.config();
if (process.env.ENV_FILE) {
  dotenv.config({ path: path.resolve(process.cwd(), process.env.ENV_FILE), override: true });
}

function parseIntOrDefault(value: string | undefined, fallback: number): number {
  const parsed = parseInt(value || '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const cargoOnlyMode = process.env.CARGO_ONLY_MODE === 'true';

export const config = {
  instance: {
    name: (process.env.INSTANCE_NAME || 'Utama').trim(),
    cargoOnlyMode,
    disableTelegramPolling: process.env.DISABLE_TELEGRAM_POLLING === 'true' || cargoOnlyMode,
    defaultMaxNames: parseIntOrDefault(process.env.CARGO_DEFAULT_MAX_NAMES, 5),
    dataDir: path.resolve(process.cwd(), process.env.DATA_DIR || 'data'),
    authDir: path.resolve(process.cwd(), process.env.WA_AUTH_DIR || 'auth_info_baileys'),
  },
  gemini: {
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
  },
  grok: {
    apiKey: process.env.GROK_API_KEY || '',
    mediaApiKey: process.env.GROK_MEDIA_API_KEY || process.env.GROK_API_KEY || '',
    baseUrl: process.env.GROK_BASE_URL || 'https://api.x.ai/v1',
    model: process.env.GROK_MODEL || 'grok-3-mini-fast',
    mode: (process.env.AI_MODE || 'fallback') as 'fallback' | 'round_robin',
  },
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN || '',
    chatId: process.env.TELEGRAM_CHAT_ID || '',
  },
  whatsapp: {
    // Array of group keywords/names to filter, empty array = process all
    whitelist: (process.env.WA_GROUP_WHITELIST || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  calendar: {
    credentialsPath: path.resolve(
      process.cwd(),
      process.env.GOOGLE_CREDENTIALS_PATH || './credentials/service-account.json'
    ),
    calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
  },
  email: {
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: parseIntOrDefault(process.env.SMTP_PORT, 587),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    recipient: process.env.EMAIL_RECIPIENT || process.env.SMTP_USER || '',
  },
  cron: {
    dailyReminder: process.env.DAILY_REMINDER_CRON || '0 7 * * *',
    timezone: process.env.TIMEZONE || 'Asia/Makassar',
  },
  preferences: {
    nicknames: (process.env.MY_NICKNAMES || 'Abi,Draconik,Bi')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    quietStart: parseInt(process.env.QUIET_HOURS_START || '23', 10),
    quietEnd: parseInt(process.env.QUIET_HOURS_END || '6', 10),
    vipCooldownMinutes: parseInt(process.env.VIP_COOLDOWN_MINUTES || '5', 10),
    vipBatchMinutes: parseInt(process.env.VIP_BATCH_MINUTES || '5', 10),
  },
  dashboard: {
    port: parseInt(process.env.DASHBOARD_PORT || '3000', 10),
    password: process.env.DASHBOARD_PASSWORD || 'change-me-in-env',
  },
};

const isConfigured = (v: string) => !!v && !v.startsWith('your_') && !v.includes('_here');

export function validateRequiredEnv(): { valid: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!isConfigured(config.gemini.apiKey)) missing.push('GEMINI_API_KEY');
  if (!isConfigured(config.telegram.botToken)) missing.push('TELEGRAM_BOT_TOKEN');
  if (!isConfigured(config.telegram.chatId)) missing.push('TELEGRAM_CHAT_ID');

  return {
    valid: missing.length === 0,
    missing,
  };
}
