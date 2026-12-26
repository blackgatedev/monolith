interface GoogleToken {
  access_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleOAuth {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (token: GoogleToken) => void;
    error_callback: (error: { type: string }) => void;
  }): { requestAccessToken(options: { prompt: string }): void };
  revoke(token: string, callback: () => void): void;
}

function oauth() {
  return (window as Window & { google?: { accounts?: { oauth2?: GoogleOAuth } } }).google?.accounts?.oauth2;
}

let loading: Promise<void> | undefined;
export function loadGoogleOAuth() {
  if (oauth()) return Promise.resolve();
  return loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => oauth() ? resolve() : reject(new Error('Google sign-in is unavailable.'));
    script.onerror = () => reject(new Error('Couldn’t load Google sign-in.'));
    document.head.append(script);
  }).catch((error) => { loading = undefined; throw error; });
}

export function requestGoogleToken(clientId: string, scope: string) {
  return new Promise<{ token: string; expiresAt: number }>((resolve, reject) => {
    const api = oauth();
    if (!api) { reject(new Error('Google sign-in is still loading. Try again in a moment.')); return; }
    api.initTokenClient({
      client_id: clientId,
      scope,
      callback: (result) => {
        if (!result.access_token || !result.expires_in || !result.scope?.split(' ').includes(scope)) {
          reject(new Error(result.error_description ?? 'Google Calendar access wasn’t granted.'));
          return;
        }
        resolve({ token: result.access_token, expiresAt: Date.now() + Number(result.expires_in) * 1000 });
      },
      error_callback: ({ type }) => reject(new Error(type === 'popup_closed' ? 'Google sign-in was closed.' : 'Couldn’t open Google sign-in. Check your popup settings.')),
    }).requestAccessToken({ prompt: '' });
  });
}

export function revokeGoogleToken(token: string) { oauth()?.revoke(token, () => {}); }
