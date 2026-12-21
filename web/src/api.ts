import { ApiError, t } from './i18n';
import type { Message } from './i18n';
import { verifiedToken } from './token';
import { responseTokens } from './data/poll';
import { readOnlyView } from './routes';

export type Request = <T>(path: string, body?: unknown, method?: string) => Promise<T>;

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
    detail =
      typeof value === 'string' || (value && typeof value.code === 'string')
        ? value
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

// A read-only viewer can open on an inactive desktop. Let its first core
// snapshot settle. Scheduled polling and hidden plugin requests still pause.
function deferRead(path: string) {
  if (!document.hidden) return false;
  return (
    !readOnlyView() ||
    !/^\/(dashboard|health|nodes|toolbox|settings|drivers|events|history)(?:\?|$)/.test(path)
  );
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
  if (deferRead(path) && (init.method ?? 'GET').toUpperCase() === 'GET') {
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
    if (deferRead(path)) {
      await waitUntilVisible();
      checkWriteAccess(path, method);
    }
    auth = await authHeaders();
    // If the tab hid during authentication, verify again when it returns.
  } while (deferRead(path));
  // The user may have switched modes while the session was being verified.
  checkWriteAccess(path, method);
  const response = await fetch(`/api${path}`, {
    ...init,
    method,
    headers: {
      ...auth,
      ...(method !== 'GET' ? { 'X-ComputeDeck': '1', 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
    credentials: 'omit',
  });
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
