import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  Auth,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { Firestore, getFirestore } from 'firebase/firestore';
import { FirebaseStorage, getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage';
import { logClientWarning } from '../utils/safe-log';

export interface FirebaseSessionUser {
  uid: string;
  email: string;
  name: string;
  idToken?: string;
}

export function getFirebaseWebConfig() {
  const env = (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env) || {};
  const apiKey = env.VITE_FIREBASE_API_KEY;
  const projectId = env.VITE_FIREBASE_PROJECT_ID;
  if (!apiKey || !projectId) return null;
  return {
    apiKey,
    authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
    messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
    appId: env.VITE_FIREBASE_APP_ID || '',
  };
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;
let cachedStorage: FirebaseStorage | null = null;
let lastIdToken: string | null = null;

export function getFirebaseApp(): FirebaseApp | null {
  if (cachedApp) return cachedApp;
  const cfg = getFirebaseWebConfig();
  if (!cfg) return null;
  cachedApp = getApps().length > 0 ? getApps()[0] : initializeApp(cfg);
  return cachedApp;
}

export function getFirebaseAuthClient(): Auth | null {
  if (cachedAuth) return cachedAuth;
  const app = getFirebaseApp();
  if (!app) return null;
  cachedAuth = getAuth(app);
  onAuthStateChanged(cachedAuth, async (user) => {
    if (user) {
      try {
        lastIdToken = await user.getIdToken();
      } catch {
        lastIdToken = null;
      }
    } else {
      lastIdToken = null;
    }
  });
  return cachedAuth;
}

export function getFirebaseFirestoreDb(): Firestore | null {
  if (cachedDb) return cachedDb;
  const app = getFirebaseApp();
  if (!app) return null;
  cachedDb = getFirestore(app);
  return cachedDb;
}

export function getFirebaseStorageClient(): FirebaseStorage | null {
  if (cachedStorage) return cachedStorage;
  const app = getFirebaseApp();
  if (!app) return null;
  cachedStorage = getStorage(app);
  return cachedStorage;
}

export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return await res.blob();
}

export async function uploadAdImageToStorage(
  blob: Blob,
  adIdHint?: string
): Promise<string | null> {
  try {
    const auth = getFirebaseAuthClient();
    const storage = getFirebaseStorageClient();
    if (!auth || !storage) return null;
    try {
      await auth.authStateReady();
    } catch {
      // fallback para currentUser já presente
    }
    const uid = auth.currentUser?.uid;
    if (!uid) return null;

    const mime = (blob.type || 'image/jpeg').toLowerCase();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) {
      throw new Error('Formato de imagem inválido para armazenamento.');
    }
    if (blob.size > 5 * 1024 * 1024) {
      throw new Error('Imagem excede o limite máximo de 5 MB.');
    }

    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const safePrefix = String(adIdHint || 'ad')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 24) || 'ad';
    const fileName = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
    const storageRef = ref(storage, `users/${uid}/ads/${fileName}`);

    await uploadBytes(storageRef, blob, {
      contentType: mime,
      cacheControl: 'public, max-age=31536000',
    });
    return await getDownloadURL(storageRef);
  } catch (err: unknown) {
    logClientWarning('FirebaseStorage.uploadAdImage', err);
    return null;
  }
}

export async function uploadAdVideoToStorage(
  blob: Blob,
  adIdHint?: string
): Promise<string | null> {
  try {
    const auth = getFirebaseAuthClient();
    const storage = getFirebaseStorageClient();
    if (!auth || !storage) return null;
    try {
      await auth.authStateReady();
    } catch {
      // fallback para currentUser já presente
    }
    const uid = auth.currentUser?.uid;
    if (!uid) return null;

    const mime = (blob.type || 'video/mp4').toLowerCase();
    if (mime !== 'video/mp4') {
      throw new Error('Formato de vídeo inválido. Apenas MP4 é permitido.');
    }
    if (blob.size > 25 * 1024 * 1024) {
      throw new Error('Vídeo excede o limite máximo de 25 MB.');
    }

    const safePrefix = String(adIdHint || 'vid')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 24) || 'vid';
    const fileName = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.mp4`;
    const storageRef = ref(storage, `users/${uid}/ads/${fileName}`);

    await uploadBytes(storageRef, blob, {
      contentType: 'video/mp4',
      cacheControl: 'public, max-age=31536000',
    });
    return await getDownloadURL(storageRef);
  } catch (err: unknown) {
    logClientWarning('FirebaseStorage.uploadAdVideo', err);
    return null;
  }
}

export async function getCurrentFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const auth = getFirebaseAuthClient();
  if (!auth) return lastIdToken;
  try {
    await auth.authStateReady();
  } catch {
    // fallback para currentUser/lastIdToken caso authStateReady falhe
  }
  if (auth.currentUser) {
    try {
      lastIdToken = await auth.currentUser.getIdToken(forceRefresh);
      return lastIdToken;
    } catch {
      return lastIdToken;
    }
  }
  return lastIdToken;
}

export async function fetchWithAuthRetry(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const buildInit = (token: string | null): RequestInit => {
    const headers = new Headers(init.headers || {});
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return {
      ...init,
      headers,
      credentials: init.credentials ?? 'include',
    };
  };

  const initialToken = await getCurrentFirebaseIdToken(false);
  const firstRes = await fetch(input, buildInit(initialToken));
  if (firstRes.status !== 401) {
    return firstRes;
  }

  const refreshedToken = await getCurrentFirebaseIdToken(true);
  if (!refreshedToken || refreshedToken === initialToken) {
    return firstRes;
  }

  return fetch(input, buildInit(refreshedToken));
}

export function subscribeFirebaseAuthState(
  onUser: (user: FirebaseSessionUser | null) => void
): () => void {
  const auth = getFirebaseAuthClient();
  if (!auth) return () => {};
  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      lastIdToken = null;
      onUser(null);
      return;
    }
    try {
      const idToken = await user.getIdToken();
      lastIdToken = idToken;
      onUser({
        uid: user.uid,
        email: user.email || '',
        name: user.displayName || user.email?.split('@')[0] || 'Usuário',
        idToken,
      });
    } catch {
      onUser({
        uid: user.uid,
        email: user.email || '',
        name: user.displayName || user.email?.split('@')[0] || 'Usuário',
      });
    }
  });
}

export async function signInWithGoogleFirebase(): Promise<FirebaseSessionUser> {
  const auth = getFirebaseAuthClient();
  if (!auth) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  const idToken = await cred.user.getIdToken();
  lastIdToken = idToken;
  return {
    uid: cred.user.uid,
    email: cred.user.email || '',
    name: cred.user.displayName || cred.user.email?.split('@')[0] || 'Usuário',
    idToken,
  };
}

export async function signInWithEmailFirebase(
  email: string,
  password: string
): Promise<FirebaseSessionUser> {
  const auth = getFirebaseAuthClient();
  if (!auth) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await cred.user.getIdToken();
  lastIdToken = idToken;
  return {
    uid: cred.user.uid,
    email: cred.user.email || email.trim(),
    name: cred.user.displayName || email.trim().split('@')[0],
    idToken,
  };
}

export async function registerWithEmailFirebase(
  name: string,
  email: string,
  password: string
): Promise<FirebaseSessionUser> {
  const auth = getFirebaseAuthClient();
  if (!auth) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (name.trim()) {
    await updateProfile(cred.user, { displayName: name.trim() });
  }
  sendEmailVerification(cred.user).catch((err: unknown) => logClientWarning('firebase.sendEmailVerification', err));
  const idToken = await cred.user.getIdToken(true);
  lastIdToken = idToken;
  return {
    uid: cred.user.uid,
    email: cred.user.email || email.trim(),
    name: name.trim() || cred.user.email?.split('@')[0] || 'Usuário',
    idToken,
  };
}

export async function sendPasswordResetFirebase(email: string): Promise<void> {
  const auth = getFirebaseAuthClient();
  if (!auth) {
    throw new Error('FIREBASE_NOT_CONFIGURED');
  }
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutFirebase(): Promise<void> {
  lastIdToken = null;
  const auth = getFirebaseAuthClient();
  if (auth) {
    await signOut(auth);
  }
}
