import { getApp, getApps, initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../../firebase-applet-config.json';

const hasValidConfig =
  typeof firebaseConfig?.apiKey === 'string' &&
  firebaseConfig.apiKey.length > 0 &&
  typeof firebaseConfig?.projectId === 'string' &&
  firebaseConfig.projectId.length > 0 &&
  firebaseConfig.projectId !== 'remixed-project-id';

const app = hasValidConfig
  ? getApps().length
    ? getApp()
    : initializeApp(firebaseConfig)
  : null;

export const firebaseAuth = app ? getAuth(app) : null;
const googleProvider = app ? new GoogleAuthProvider() : null;

export function isFirebaseClientReady(): boolean {
  return firebaseAuth !== null && googleProvider !== null;
}

export async function signInWithGooglePopup(): Promise<string> {
  if (!firebaseAuth || !googleProvider) {
    throw new Error('Авторизация Google не настроена');
  }
  const cred = await signInWithPopup(firebaseAuth, googleProvider);
  return cred.user.getIdToken();
}

export async function signOutFirebaseClient(): Promise<void> {
  if (!firebaseAuth) return;
  try {
    await signOut(firebaseAuth);
  } catch {
    // Ignore client sign-out error if user signed in via password
  }
}
