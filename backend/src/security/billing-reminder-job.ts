import { createFirestoreGoogleAuth } from './google-auth-helper';
import { fetchWithTimeout } from './fetch-with-timeout';
import {
  buildFirestoreDocumentUrl,
  buildFirestoreRunQueryUrl,
  getFirestoreProjectId,
} from './firestore-rest-client';
import {
  sendOverdue3DaysEmail,
  sendRenewalDueTodayEmail,
  sendRenewalReminder3DaysEmail,
  sendRenewalReminder7DaysEmail,
} from './email-service';
import { logNonFatalError } from './safe-log';

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type BillingReminderFlagField =
  | 'reminder7DaysSentFor'
  | 'reminder3DaysSentFor'
  | 'dueDaySentFor'
  | 'overdue3DaysSentFor';

const googleAuth = createFirestoreGoogleAuth();

let jobStarted = false;
let jobTimer: ReturnType<typeof setInterval> | null = null;
let isChecking = false;
const dispatchedRemindersInMemory = new Set<string>();

function toSaoPauloDayMs(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return Date.parse(`${parts}T00:00:00Z`);
}

function getAppBaseUrl(): string {
  const configuredFrontend = (process.env.FRONTEND_URL || process.env.APP_URL || '').trim();
  if (configuredFrontend) return configuredFrontend;
  const origins = (process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || '').split(',')[0]?.trim();
  return origins || 'https://opensketch-e7eb1.web.app';
}

async function patchUserReminderFlag(
  projectId: string,
  token: string,
  uid: string,
  field: BillingReminderFlagField,
  value: string
): Promise<void> {
  const url = buildFirestoreDocumentUrl(
    projectId,
    `users/${encodeURIComponent(uid)}`,
    `updateMask.fieldPaths=${field}`
  );

  const res = await fetchWithTimeout(
    url,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          [field]: { stringValue: value },
        },
      }),
    },
    8000
  );
  if (!res.ok) {
    throw new Error(`Firestore PATCH failed with HTTP ${res.status} for ${field}`);
  }
}

export async function runBillingReminderCheck(options?: { now?: Date }): Promise<void> {
  if (isChecking) return;
  const projectId = getFirestoreProjectId();
  if (!projectId) return;

  isChecking = true;
  try {
    const client = await googleAuth.getClient();
    const token = (await client.getAccessToken())?.token;
    if (!token) return;

    const queryUrl = buildFirestoreRunQueryUrl(projectId);

    const res = await fetchWithTimeout(
      queryUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'users' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'plan' },
                op: 'EQUAL',
                value: { stringValue: 'essential_monthly' },
              },
            },
          },
        }),
      },
      10000
    );

    type FirestoreUserFieldValue = {
      stringValue?: string;
      booleanValue?: boolean;
      timestampValue?: string;
    };
    if (!res.ok) return;
    const rows = (await res.json()) as Array<{
      document?: { name?: string; fields?: Record<string, FirestoreUserFieldValue> };
    }>;
    if (!Array.isArray(rows)) return;

    const nowDate = options?.now ?? new Date();
    const nowDayMs = toSaoPauloDayMs(nowDate);
    const checkoutUrl = `${getAppBaseUrl().replace(/\/$/, '')}/planos`;

    for (const row of rows) {
      const doc = row?.document;
      if (!doc?.name || !doc.fields) continue;

      const f = doc.fields;
      const plan = String(f?.plan?.stringValue || '');
      const planStatus = String(f?.planStatus?.stringValue || '');
      const lifetimeAccess = Boolean(f?.lifetimeAccess?.booleanValue);
      const nextBillingDate = String(
        f?.nextBillingDate?.timestampValue || f?.nextBillingDate?.stringValue || ''
      ).trim();

      if (plan === 'pro_lifetime' || lifetimeAccess === true) continue;
      if (plan !== 'essential_monthly' || planStatus !== 'active' || !nextBillingDate) continue;

      const email = String(f?.email?.stringValue || '').trim();
      if (!email) continue;

      const dueDateObj = new Date(nextBillingDate);
      if (Number.isNaN(dueDateObj.getTime())) continue;

      const uid = doc.name.split('/').pop() || '';
      if (!uid) continue;

      const name = String(f?.name?.stringValue || '').trim() || undefined;
      const reminder7DaysSentFor = String(f?.reminder7DaysSentFor?.stringValue || '');
      const reminder3DaysSentFor = String(f?.reminder3DaysSentFor?.stringValue || '');
      const dueDaySentFor = String(f?.dueDaySentFor?.stringValue || '');
      const overdue3DaysSentFor = String(f?.overdue3DaysSentFor?.stringValue || '');

      const dueDayMs = toSaoPauloDayMs(dueDateObj);
      const calendarDaysUntilDue = Math.round((dueDayMs - nowDayMs) / DAY_MS);

      let stageField: BillingReminderFlagField | null = null;
      let alreadySentForCycle = false;

      if (calendarDaysUntilDue <= 7 && calendarDaysUntilDue > 3) {
        stageField = 'reminder7DaysSentFor';
        alreadySentForCycle = reminder7DaysSentFor === nextBillingDate;
      } else if (calendarDaysUntilDue <= 3 && calendarDaysUntilDue > 0) {
        stageField = 'reminder3DaysSentFor';
        alreadySentForCycle = reminder3DaysSentFor === nextBillingDate;
      } else if (calendarDaysUntilDue <= 0 && calendarDaysUntilDue > -3) {
        stageField = 'dueDaySentFor';
        alreadySentForCycle = dueDaySentFor === nextBillingDate;
      } else if (calendarDaysUntilDue <= -3) {
        stageField = 'overdue3DaysSentFor';
        alreadySentForCycle = overdue3DaysSentFor === nextBillingDate;
      }

      if (!stageField || alreadySentForCycle) continue;

      const dedupeKey = `${uid}:${stageField}:${nextBillingDate}`;
      if (dispatchedRemindersInMemory.has(dedupeKey)) continue;

      let emailResult: { delivered: boolean; dryRun: boolean };
      if (stageField === 'reminder7DaysSentFor') {
        emailResult = await sendRenewalReminder7DaysEmail({
          to: email,
          name,
          dueDate: nextBillingDate,
          checkoutUrl,
        });
      } else if (stageField === 'reminder3DaysSentFor') {
        emailResult = await sendRenewalReminder3DaysEmail({
          to: email,
          name,
          dueDate: nextBillingDate,
          checkoutUrl,
        });
      } else if (stageField === 'dueDaySentFor') {
        emailResult = await sendRenewalDueTodayEmail({
          to: email,
          name,
          dueDate: nextBillingDate,
          checkoutUrl,
        });
      } else {
        emailResult = await sendOverdue3DaysEmail({
          to: email,
          name,
          dueDate: nextBillingDate,
          checkoutUrl,
        });
      }

      if (emailResult.delivered) {
        dispatchedRemindersInMemory.add(dedupeKey);
        await patchUserReminderFlag(projectId, token, uid, stageField, nextBillingDate);
      }
    }
  } catch (err: unknown) {
    logNonFatalError('BillingReminderJob.runBillingReminderCheck', err);
  } finally {
    isChecking = false;
  }
}

export function startBillingReminderJob(): void {
  if (jobStarted || process.env.VITEST) return;
  jobStarted = true;

  void runBillingReminderCheck();
  jobTimer = setInterval(() => {
    void runBillingReminderCheck();
  }, SIX_HOURS_MS);
  jobTimer.unref();
}

export function stopBillingReminderJob(): void {
  if (jobTimer) {
    clearInterval(jobTimer);
    jobTimer = null;
  }
  jobStarted = false;
}

export function resetBillingReminderMemoryForTests(): void {
  dispatchedRemindersInMemory.clear();
}
