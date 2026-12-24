import { ApiError, t } from './i18n';
import type { Message } from './i18n';
import { currentToken, setToken, verifiedToken } from './token';
import { responseTokens } from './data/poll';
import { readOnlyView } from './routes';

export type Request = <T>(path: string, body?: unknown, method?: string) => Promise<T>;

const ACCESS_TOKEN = '/access-token';
/** Set while this page turns the token on: the service asks for it before the page has it. */
let turningOn: Promise<unknown> | undefined;

async function authHeaders(): Promise<Record<string, string>> {
  const secret = await verifiedToken();
  // A header, not a cookie: cookies for 127.0.0.1 would also reach other local ports.
  return secret ? { 'X-ComputeDeck-Token': secret } : {};
}

async function failure(response: Response): Promise<ApiError> {
  let detail: Message | string | null = null;
  try {
    const error = await response.json();
    const value = error.detail ?? error;
    // A rejected body lists its faults field by field: name the first, never print the list.
    const fault = Array.isArray(value) ? value[0] : null;
    detail =
      typeof value === 'string' || (value && typeof value.code === 'string')
        ? value
        : fault?.loc
          ? {
              ...fault.ctx,
              code: 'invalid_field',
              field: String(fault.loc.at(-1)),
              problem: String(fault.type),
            }
          : JSON.stringify(value);
  } catch {
    /* Response may not contain JSON. */
  }
  return new ApiError(response.status, detail);
}

function checkWriteAccess(path: string, method: string) {
  // The access-token check only authenticates the viewer; it does not change resources.
  if (path === '/session' && method === 'POST') return;
  if (method !== 'GET' && readOnlyView()) throw new Error(t('viewer.noChanges'));
  if (method !== 'GET' && new URLSearchParams(window.location.search).get('demo') === 'true')
    throw new Error(t('toast.demoReadOnly'));
}

// A user can open a read-only snapshot or plugin on an inactive desktop.
// Scheduled refreshes still pause in useVisibleInterval and in the plugins.
function deferRead() {
  return document.hidden && !readOnlyView();
}

let visibilityWait: Promise<void> | undefined;
const heldGets = new Map<string, Promise<Response>>();

function waitUntilVisible(): Promise<void> {
  if (!document.hidden) return Promise.resolve();
  if (visibilityWait) return visibilityWait;
  visibilityWait = new Promise<void>((resolve) => {
    const visible = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', visible);
      visibilityWait = undefined;
      resolve();
    };
    document.addEventListener('visibilitychange', visible);
  });
  return visibilityWait;
}

/** All host API traffic, including plugin requests and file uploads, goes through here. */
async function request(path: string, init: RequestInit = {}): Promise<Response> {
  if (deferRead() && (init.method ?? 'GET').toUpperCase() === 'GET') {
    let shared = heldGets.get(path);
    if (!shared) {
      shared = sendRequest(path, init).finally(() => heldGets.delete(path));
      heldGets.set(path, shared);
    }
    // Each caller consumes its own body, including download() callers.
    return shared.then((response) => response.clone());
  }
  return sendRequest(path, init);
}

async function sendRequest(path: string, init: RequestInit): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  checkWriteAccess(path, method);
  let auth: Record<string, string>;
  do {
    if (deferRead()) {
      await waitUntilVisible();
      checkWriteAccess(path, method);
    }
    auth = await authHeaders();
    // If the tab hid during authentication, verify again when it returns.
  } while (deferRead());
  // The user may have switched modes while the session was being verified.
  checkWriteAccess(path, method);
  const send = () =>
    fetch(`/api${path}`, {
      ...init,
      method,
      headers: {
        ...auth,
        ...(method !== 'GET' ? { 'X-ComputeDeck': '1', 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
      credentials: 'omit',
    });
  let response = await send();
  if (response.status === 401 && path !== ACCESS_TOKEN) {
    await turningOn;
    // A session that arrived while this was on its way, here or from another tab. Nothing
    // was done with a refused request, so it can be sent once more.
    if (currentToken() !== (auth['X-ComputeDeck-Token'] ?? null)) {
      auth = await authHeaders();
      checkWriteAccess(path, method);
      response = await send();
    }
  }
  if (!response.ok) throw await failure(response);
  return response;
}

export async function api<T>(
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
  progress?: { onRows: (rows: T) => void; signal: AbortSignal },
): Promise<T> {
  const response = await request(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
    ...(progress
      ? {
          signal: progress.signal,
          headers: { Accept: 'application/x-ndjson', 'Content-Type': 'application/json' },
        }
      : {}),
  });
  if (progress && response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let finished = false;
    let result: T | undefined;
    try {
      while (true) {
        const chunk = await reader.read();
        pending += decoder.decode(chunk.value, { stream: !chunk.done });
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines.filter(Boolean)) {
          const event = JSON.parse(line) as { rows: T; done?: boolean };
          result = event.rows;
          progress.onRows(event.rows);
          finished = event.done === true;
        }
        if (chunk.done) break;
      }
      if (!finished || result === undefined) throw new Error(t('sources.checkInterrupted'));
      return result;
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
  // 204 No Content (and other empty replies) carry no JSON body.
  if (response.status === 204) return undefined as T;
  const result = (await response.json()) as T;
  const token = response.headers.get('X-ComputeDeck-Since');
  if (token && result && typeof result === 'object') responseTokens.set(result, token);
  return result;
}

/** Turn the token requirement on or off; turning it on, this page stays signed in. */
export async function requireToken(required: boolean): Promise<void> {
  const change = api<{ token?: string }>(ACCESS_TOKEN, { required }, 'PUT').then(({ token }) => {
    // Kept before anything else is sent: the service now refuses requests without it.
    if (token) setToken(token);
  });
  if (required) turningOn = change.catch(() => undefined);
  try {
    await change;
  } finally {
    turningOn = undefined;
  }
}

/** Send a file as the raw request body. */
export async function upload<T>(path: string, file: Blob): Promise<T> {
  const response = await request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
    },
    body: file,
  });
  return response.json() as Promise<T>;
}

/** A file the API serves, fetched with the access token, for saving. */
export async function download(path: string): Promise<Blob> {
  return (await request(path)).blob();
}
