import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../../../firebase-applet-config.json';

const hasProjectId =
  typeof firebaseConfig?.projectId === 'string' &&
  firebaseConfig.projectId.length > 0 &&
  firebaseConfig.projectId !== 'remixed-project-id';

const adminApp = hasProjectId
  ? getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseConfig.projectId })
  : null;

const adminAuth = adminApp ? getAuth(adminApp) : null;

export function isFirebaseAuthConfigured(): boolean {
  return adminAuth !== null;
}

export async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken | null> {
  if (!adminAuth) {
    return null;
  }
  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    return null;
  }
}
