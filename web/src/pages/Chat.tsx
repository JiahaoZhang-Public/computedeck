import { ClockText } from '../data/ClockText';
import { useConfirm } from '../layers/useConfirm';
import { useVisibleInterval } from '../useVisibleInterval';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Copy, Trash2, X } from 'lucide-react';
import { api, download, upload } from '../api';
import { FieldError, useFieldErrors } from '../formParts';
import { errorText, t } from '../i18n';
import { dateTime, relativeTime } from '../domain';
import { routeHash } from '../routes';
import { saveFile } from '../saveFile';
import { Chips, Empty, Panel } from '../ui';
import type { Ctx } from './shared';
import { ToolsPending } from './ToolsPending';
import '../ui/board.css';
import './chat.css';

interface Channel {
  id: string;
  label: string;
  kind: 'general' | 'group' | 'node';
}
interface Attachment {
  id: string;
  name: string;
  size: number;
}
interface ChatMessage {
  id: number;
  channel: string;
  at: string;
  author: string;
  body: string;
  attachment: Attachment | null;
}

const BASE = '/plugins/chat';
const NAME_KEY = 'computedeck.chatName';

function savedName(): string {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveName(name: string) {
  try {
    window.localStorage.setItem(NAME_KEY, name);
  } catch {
    /* A private window may block storage; the name then lasts for this page only. */
  }
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * The conversation shown with example data. The service's own channels name its real
 * connections, so example data never asks for them.
 */
function exampleChat() {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
  const channels: Channel[] = [
    { id: 'general', label: 'general', kind: 'general' },
    { id: 'example-a', label: 'Cluster A', kind: 'group' },
    { id: 'example-b', label: 'Cluster B', kind: 'group' },
  ];
  const messages: ChatMessage[] = [
    ['alice', t('chat.example.busy'), 42, null],
    ['bob', t('chat.example.free'), 30, null],
    ['carol', t('chat.example.config'), 8, { id: 'example', name: 'sweep.yaml', size: 2048 }],
  ].map(([author, body, minutes, attachment], index) => ({
    id: index + 1,
    channel: 'general',
    at: ago(minutes as number),
    author: author as string,
    body: body as string,
    attachment: attachment as Attachment | null,
  }));
  return { channels, messages };
}

/** What was typed and not yet sent, kept while other pages are looked at. */
let unsent = '';

/** Notes and small files for everyone who opens this ComputeDeck, by channel. */
export function ChatPage({ ctx }: { ctx: Ctx }) {
  const tool = ctx.tools.find((item) => item.id === 'chat');
  if (ctx.demo) return <ChatContent ctx={ctx} key="example" />;
  if (ctx.toolsPending) return <ToolsPending ctx={ctx} />;
  if (!tool?.enabled)
    return (
      <Panel>
        <Empty
          title={t('chat.off')}
          text={t('chat.offHint')}
          action={
            <a className="button" href={routeHash('toolbox')}>
              {t('nav.toolbox')}
            </a>
          }
        />
      </Panel>
    );
  return <ChatContent ctx={ctx} />;
}

function ChatContent({ ctx }: { ctx: Ctx }) {
  const [confirm, confirmation] = useConfirm();
  const [example] = useState(() => (ctx.demo ? exampleChat() : null));
  const [channels, setChannels] = useState<Channel[]>(example?.channels ?? []);
  const [channel, setChannel] = useState('general');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [name, setName] = useState(savedName);
  // The name is asked for once; later it stands under the message with a way to change it.
  const [naming, setNaming] = useState(() => !ctx.demo && !savedName());
  const [draft, setText] = useState(unsent);
  const setDraft = (text: string) => setText((unsent = text));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { errors, rest, refuse, clear, form } = useFieldErrors();
  const [limit, setLimit] = useState(25);
  // Said to a screen reader: a message sent or removed changes the list without a word.
  const [said, setSaid] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cursor = useRef({ channel: 'general', lastId: 0 });
  const pollId = useRef(0);
  const firstLoad = useRef(true);

  useEffect(() => {
    if (example) return;
    api<{ channels: Channel[]; max_file_mb: number }>(BASE)
      .then((data) => {
        setChannels(data.channels);
        setLimit(data.max_file_mb);
      })
      .catch((reason) => setError(errorText(reason, 'error.service')));
  }, [example]);

  const poll = useCallback(async () => {
    // A send started in another channel must not restart that channel's poll.
    if (example || cursor.current.channel !== channel) return;
    const requestId = pollId.current;
    const rows = await api<ChatMessage[]>(
      `${BASE}/messages?channel=${encodeURIComponent(channel)}&after=${cursor.current.lastId}`,
    );
    if (requestId !== pollId.current) return;
    // Overlapping polls can contain the same messages; keep each one only once.
    const unseen = rows.filter((row) => row.id > cursor.current.lastId);
    if (unseen.length) {
      cursor.current.lastId = unseen[unseen.length - 1].id;
      setMessages((current) => [...current, ...unseen]);
    }
  }, [channel, example]);

  const loadMessages = useCallback(() => {
    const requestId = pollId.current;
    const reportError = firstLoad.current;
    firstLoad.current = false;
    return poll().catch((reason) => {
      if (reportError && requestId === pollId.current) setError(errorText(reason, 'error.service'));
    });
  }, [poll]);
  useEffect(() => {
    firstLoad.current = true;
    return () => {
      pollId.current += 1;
    };
  }, [poll]);
  useVisibleInterval(loadMessages, 4000);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = event.currentTarget;
    if (example) return setError(t('toast.demoReadOnly'));
    if (busy || !name.trim()) return;
    // Blanks alone are no message: emptied, the field says so itself on the next try.
    if (!draft.trim() && !file) return setDraft('');
    setBusy(true);
    setError(null);
    setSaid('');
    clear();
    try {
      const attachment = file
        ? await upload<Attachment>(
            `${BASE}/attachments?name=${encodeURIComponent(file.name)}`,
            file,
          )
        : null;
      await api(`${BASE}/messages`, {
        channel,
        author: name.trim(),
        body: draft,
        attachment: attachment?.id ?? null,
      });
      setDraft('');
      setFile(null);
      setNaming(false);
      if (fileRef.current) fileRef.current.value = '';
      setSaid(t('chat.sent'));
      textRef.current?.focus();
      await poll();
    } catch (reason) {
      refuse(reason, target);
    } finally {
      setBusy(false);
    }
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function save(attachment: Attachment) {
    if (example) return ctx.notify(t('toast.demoReadOnly'), 'info');
    try {
      saveFile(attachment.name, await download(`${BASE}/attachments/${attachment.id}`));
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.service'), 'error');
    }
  }

  async function remove(item: ChatMessage, row: Element | null) {
    if (example) return ctx.notify(t('toast.demoReadOnly'), 'info');
    const question = t(item.attachment ? 'chat.removeConfirm' : 'chat.removeText');
    if (!(await confirm(question, t('layer.removeMessage')))) return;
    setSaid('');
    try {
      await api(`${BASE}/messages/${item.id}`, {}, 'DELETE');
      const next = row?.nextElementSibling ?? row?.previousElementSibling ?? textRef.current;
      if (next instanceof HTMLElement) next.focus();
      setMessages((current) => current.filter((other) => other.id !== item.id));
      setSaid(t('chat.removed'));
    } catch (reason) {
      ctx.notify(errorText(reason, 'error.save'), 'error');
    }
  }

  const current = channels.find((item) => item.id === channel);
  const shown = example ? example.messages.filter((item) => item.channel === channel) : messages;
  return (
    <div className="chat">
      {confirmation}
      <p role="status" className="sr-only">
        {said}
      </p>
      {/* One channel would offer no choice. */}
      {channels.length > 1 && (
        <div className="chat-channels">
          <Chips
            label={t('chat.channels')}
            value={channel}
            onChange={(next) => {
              if (next === channel) return;
              pollId.current += 1;
              cursor.current = { channel: next, lastId: 0 };
              setChannel(next);
              setMessages([]);
              setError(null);
              clear();
            }}
            options={channels.map((item) => ({
              value: item.id,
              label:
                item.kind === 'general'
                  ? t('chat.general')
                  : item.kind === 'node'
                    ? `${item.label} · ${t('chat.machine')}`
                    : item.label,
            }))}
          />
        </div>
      )}
      <Panel
        className="chat-panel"
        // Beside a rail the selected button already names the channel.
        title={
          channels.length > 1
            ? undefined
            : current?.kind === 'general'
              ? t('chat.general')
              : (current?.label ?? channel)
        }
      >
        <div className="chat-messages" ref={listRef}>
          {shown.length ? (
            shown.map((item) => (
              <article key={item.id} className="chat-message">
                <header>
                  <strong>{item.author}</strong>
                  <time className="meta" dateTime={item.at} title={dateTime(item.at)}>
                    <ClockText>{() => relativeTime(item.at)}</ClockText>
                  </time>
                  <span className="grow" />
                  {item.body && (
                    <button
                      className="icon-button"
                      aria-label={t('chat.copyFrom', { author: item.author })}
                      onClick={() => void ctx.copy(item.body)}
                    >
                      <Copy size={12} />
                    </button>
                  )}
                  {!ctx.readOnly && (
                    <button
                      className="icon-button"
                      aria-label={t('chat.removeFrom', { author: item.author })}
                      onClick={(event) => void remove(item, event.currentTarget.closest('article'))}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </header>
                {item.body && <p>{item.body}</p>}
                {item.attachment && (
                  <button className="chat-file" onClick={() => void save(item.attachment!)}>
                    {item.attachment.name} <small>{size(item.attachment.size)}</small>
                  </button>
                )}
              </article>
            ))
          ) : (
            <p className="meta">{t('chat.empty')}</p>
          )}
        </div>
        {!ctx.readOnly && (
          <form {...form} className="chat-compose" onSubmit={(event) => void send(event)}>
            {naming && (
              <label className="toolbar chat-name">
                {t('chat.postingAs')}
                <input
                  name="author"
                  autoComplete="name"
                  aria-invalid={!!errors.author || undefined}
                  value={name}
                  required
                  pattern=".*\S.*"
                  maxLength={40}
                  placeholder={t('chat.namePlaceholder')}
                  onChange={(event) => {
                    setName(event.target.value);
                    saveName(event.target.value.trim());
                  }}
                />
                <FieldError text={errors.author} />
              </label>
            )}
            <textarea
              ref={textRef}
              name="body"
              aria-invalid={!!errors.body || undefined}
              aria-label={t('chat.message')}
              value={draft}
              required={!file && !example}
              rows={2}
              placeholder={t('chat.placeholder')}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onKey}
            />
            <FieldError text={errors.body} />
            <div className="toolbar">
              <input
                ref={fileRef}
                type="file"
                hidden
                onChange={(event) => {
                  const chosen = event.target.files?.[0] ?? null;
                  if (chosen && chosen.size > limit * 1024 * 1024) {
                    setError(t('chat.tooLarge', { limit }));
                    return;
                  }
                  setFile(chosen);
                }}
              />
              <button
                type="button"
                className="button small"
                onClick={() => fileRef.current?.click()}
              >
                {t('chat.attach')}
              </button>
              {file && (
                <span className="toolbar chat-chosen">
                  {file.name} <small>{size(file.size)}</small>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('chat.removeFile', { name: file.name })}
                    onClick={() => setFile(null)}
                  >
                    <X size={12} />
                  </button>
                </span>
              )}
              <span className="grow" />
              {(error ?? rest) && (
                <span role="status" className={example ? 'meta' : 'red-text'}>
                  {error ?? rest}
                </span>
              )}
              {/* Stands out once there is something to send. */}
              <button
                type="submit"
                className={draft.trim() || file ? 'button primary small' : 'button small'}
                aria-disabled={busy || undefined}
              >
                {t('chat.send')}
              </button>
            </div>
            <p className="meta chat-note">
              {!naming && !example && (
                <>
                  {t('chat.as', { name })}{' '}
                  <button type="button" className="link" onClick={() => setNaming(true)}>
                    {t('chat.changeName')}
                  </button>
                  {' · '}
                </>
              )}
              {t('chat.note')}
            </p>
          </form>
        )}
      </Panel>
    </div>
  );
}
