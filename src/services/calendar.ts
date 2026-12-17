import fs from 'fs';
import { config } from '../config/env.js';
import { TaskItem } from '../storage/taskStore.js';

export class GoogleCalendarService {
  private calendar: any = null;
  private isConfigured = false;
  private hasChecked = false;

  private async getCalendarClient(): Promise<any> {
    if (this.calendar) return this.calendar;
    if (this.hasChecked && !this.isConfigured) return null;

    this.hasChecked = true;
    if (!fs.existsSync(config.calendar.credentialsPath)) {
      console.warn(
        `[Calendar] Credentials file not found at ${config.calendar.credentialsPath}. Google Calendar integration will be disabled until credentials are provided.`
      );
      return null;
    }

    try {
      const { google } = await import('googleapis');
      const auth = new google.auth.GoogleAuth({
        keyFile: config.calendar.credentialsPath,
        scopes: ['https://www.googleapis.com/auth/calendar', 'https://www.googleapis.com/auth/calendar.events'],
      });

      this.calendar = google.calendar({ version: 'v3', auth });
      this.isConfigured = true;
      console.log('[Calendar] Google Calendar service initialized successfully.');
      return this.calendar;
    } catch (err) {
      console.error('[Calendar] Failed to initialize Google Calendar:', err);
      return null;
    }
  }

  public isReady(): boolean {
    return this.isConfigured && this.calendar !== null;
  }

  public async createDeadlineEvent(
    task: TaskItem
  ): Promise<{ eventId: string; htmlLink: string } | null> {
    if (!task.deadlineIso) return null;

    const calendar = await this.getCalendarClient();
    if (!calendar) return null;

    try {
      const deadlineDate = new Date(task.deadlineIso);
      if (isNaN(deadlineDate.getTime())) {
        console.warn('[Calendar] Invalid deadline format:', task.deadlineIso);
        return null;
      }

      // Start time: 1 hour before deadline or at least 30 mins before
      const startDate = new Date(deadlineDate.getTime() - 60 * 60 * 1000);

      const event = {
        summary: `[DEADLINE] ${task.title}`,
        description: `📋 Ringkasan: ${task.summary}\n🎯 Tindakan: ${task.actionRequired}\n🏢 Asal Grup: ${task.groupName}\n👤 Pengirim: ${task.sender}\n\nOtomatis dibuat oleh WA AI Assistant.`,
        start: {
          dateTime: startDate.toISOString(),
          timeZone: 'Asia/Jakarta',
        },
        end: {
          dateTime: deadlineDate.toISOString(),
          timeZone: 'Asia/Jakarta',
        },
        reminders: {
          useDefault: false,
          overrides: [
            { method: 'popup', minutes: 24 * 60 }, // 1 hari sebelum
            { method: 'popup', minutes: 2 * 60 },  // 2 jam sebelum
            { method: 'popup', minutes: 30 },      // 30 menit sebelum
          ],
        },
      };

      const res = await calendar.events.insert({
        calendarId: config.calendar.calendarId,
        requestBody: event,
      });

      console.log(`[Calendar] Event created: ${res.data.htmlLink}`);
      return {
        eventId: res.data.id || '',
        htmlLink: res.data.htmlLink || '',
      };
    } catch (err) {
      console.error('[Calendar] Error creating calendar event:', err);
      return null;
    }
  }
}

export const calendarService = new GoogleCalendarService();
