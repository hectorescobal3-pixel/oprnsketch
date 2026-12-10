import { createFirestoreGoogleAuth } from './google-auth-helper';
import { fetchWithTimeout } from './fetch-with-timeout';
import {
  buildFirestoreDocumentUrl,
  buildFirestoreRunQueryUrl,
  getFirestoreProjectId,
} from './firestore-rest-client';
import {
  sendOverdue7DaysEmail,
  sendRenewalReminder3DaysEmail,
} from './email-service';
import { logNonFatalError } from './safe-log';

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const googleAuth = createFirestoreGoogleAuth();

let jobStarted = false;
let jobTimer: ReturnType<typeof setInterval> | null = null;
let isChecking = false;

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
  field: 'reminder3DaysSentFor' | 'overdue7DaysSentFor',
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

export async function runBillingReminderCheck(): Promise<void> {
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

    const nowMs = Date.now();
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

      const dueMs = new Date(nextBillingDate).getTime();
      if (Number.isNaN(dueMs)) continue;

      const uid = doc.name.split('/').pop() || '';
      if (!uid) continue;

      const name = String(f?.name?.stringValue || '').trim() || undefined;
      const reminder3DaysSentFor = String(f?.reminder3DaysSentFor?.stringValue || '');
      const overdue7DaysSentFor = String(f?.overdue7DaysSentFor?.stringValue || '');

      const msUntilDue = dueMs - nowMs;
      const daysUntilDue = msUntilDue / DAY_MS;
      const daysOverdue = (nowMs - dueMs) / DAY_MS;

      if (msUntilDue >= 0 && daysUntilDue <= 3 && reminder3DaysSentFor !== nextBillingDate) {
        const emailResult = await sendRenewalReminder3DaysEmail({
          to: email,
          name,
          dueDate: nextBillingDate,
          checkoutUrl,
        });
        if (emailResult.delivered) {
          await patchUserReminderFlag(projectId, token, uid, 'reminder3DaysSentFor', nextBillingDate);
        }
      } else if (daysOverdue >= 7 && overdue7DaysSentFor !== nextBillingDate) {
        const emailResult = await sendOverdue7DaysEmail({
          to: email,
          name,
          dueDate: nextBillingDate,
          checkoutUrl,
        });
        if (emailResult.delivered) {
          await patchUserReminderFlag(projectId, token, uid, 'overdue7DaysSentFor', nextBillingDate);
        }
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
