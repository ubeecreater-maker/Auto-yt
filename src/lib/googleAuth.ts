import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
] as const;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);

function buildGoogleProvider(forceAccountPicker = false): GoogleAuthProvider {
  const nextProvider = new GoogleAuthProvider();
  for (const scope of SCOPES) {
    nextProvider.addScope(scope);
  }
  const existingEmail = auth.currentUser?.email;
  if (!forceAccountPicker && existingEmail) {
    nextProvider.setCustomParameters({ login_hint: existingEmail });
  } else {
    nextProvider.setCustomParameters({ prompt: 'select_account' });
  }
  return nextProvider;
}

// Strictly in-memory OAuth access token cache (never written to localStorage/sessionStorage)
let isSigningIn = false;
let cachedAccessToken: string | null = null;

function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile|webOS|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
}

export function formatAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code;
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
    return `[${code}] Domain "${host}" is not authorized in Firebase project "${firebaseConfig.projectId}". Add "${host}" under Firebase Console → Authentication → Settings → Authorized domains.`;
  }

  if (code) {
    return `[${code}] ${rawMessage}`;
  }
  return rawMessage || 'Unknown Google Sign-In error.';
}

export function initGoogleAuth(
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: (user: User | null) => void
) {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        onAuthSuccess?.(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        onAuthFailure?.(user);
      }
    } else {
      cachedAccessToken = null;
      onAuthFailure?.(null);
    }
  });
}

/**
 * Completes a pending mobile `signInWithRedirect` flow on page load.
 * Caches the Google Sheets OAuth access token strictly in memory.
 */
export async function completeGoogleRedirectSignIn(): Promise<{
  user: User;
  accessToken: string;
} | null> {
  try {
    isSigningIn = true;
    const result = await getRedirectResult(auth);
    if (!result) return null;

    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Redirect sign-in completed, but Google did not return a Sheets access token. Please try signing in again.'
      );
    }

    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err: unknown) {
    throw new Error(formatAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

/**
 * Explicitly starts a full-page redirect Google Sign-In flow (mobile-friendly).
 */
export async function googleSignInWithRedirect(): Promise<void> {
  try {
    isSigningIn = true;
    await signInWithRedirect(auth, buildGoogleProvider());
  } catch (err: unknown) {
    isSigningIn = false;
    throw new Error(formatAuthError(err));
  }
}

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
  'auth/cancelled-popup-request',
  'auth/web-storage-unsupported',
]);

/**
 * Primary Google Sign-In with automatic mobile-friendly `signInWithRedirect` fallback
 * when popups are blocked or fail on mobile browsers.
 * Returns `null` when a redirect navigation has been initiated.
 */
export async function googleSignIn(): Promise<{ user: User; accessToken: string } | null> {
  const activeProvider = buildGoogleProvider();
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, activeProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Google Sign-In did not return a Google Sheets access token. Please try again.'
      );
    }
    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    const shouldFallbackToRedirect =
      (code !== undefined && POPUP_FALLBACK_CODES.has(code)) ||
      (isMobileBrowser() &&
        code !== 'auth/unauthorized-domain' &&
        code !== 'auth/network-request-failed');

    if (shouldFallbackToRedirect) {
      try {
        await signInWithRedirect(auth, activeProvider);
        return null;
      } catch (redirectErr: unknown) {
        throw new Error(
          `Popup failed (${formatAuthError(err)}) and redirect fallback also failed (${formatAuthError(redirectErr)}).`
        );
      }
    }

    throw new Error(formatAuthError(err));
  } finally {
    isSigningIn = false;
  }
}

export function getGoogleAccessToken(): string | null {
  return cachedAccessToken;
}

export function clearCachedAccessToken(): void {
  cachedAccessToken = null;
}

export async function googleSignOut(): Promise<void> {
  cachedAccessToken = null;
  await auth.signOut();
}
