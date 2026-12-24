// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';
import { setLocale, t } from './i18n';
import { SecretInput } from './SecretInput';
import { useSecrets } from './secrets';

vi.mock('./api', () => ({ api: vi.fn() }));

const saved = vi.fn();
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setLocale('en');
  let count = 0;
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async () => ({ reference: `keychain:computedeck/k-${++count}` }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Form(props: Partial<Parameters<typeof SecretInput>[0]>) {
  const keep = useSecrets();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void keep(data, 'Team hook', saved).then((ready) => {
          if (ready) saved(Object.fromEntries(data));
        });
      }}
    >
      <SecretInput name="url" label="Webhook address" saved="" {...props} />
    </form>
  );
}
const show = (props: Partial<Parameters<typeof SecretInput>[0]> = {}) =>
  act(async () => root.render(<Form key={JSON.stringify(props)} {...props} />));
const box = () => container.querySelector<HTMLInputElement>('input:not([type="hidden"])');
const button = (name: string) =>
  [...container.querySelectorAll('button')].find((item) => item.textContent === name);
const press = (name: string) => act(async () => button(name)!.click());
async function submit() {
  saved.mockClear();
  await act(async () => container.querySelector('form')!.requestSubmit());
  return saved.mock.calls[0][0];
}

it('puts what was pasted into the keychain and saves only where it is', async () => {
  await show();
  box()!.value = ' https://hooks.example.org/s3cret ';
  expect(await submit()).toEqual({ url: 'keychain:computedeck/k-1' });
  expect(api).toHaveBeenCalledWith('/credentials', {
    name: 'Team hook',
    value: 'https://hooks.example.org/s3cret',
    kind: 'address',
  });
});

it('stores nothing twice when the form is saved again after a refusal', async () => {
  await show();
  box()!.value = 's3cret';
  await submit();
  expect(await submit()).toEqual({ url: 'keychain:computedeck/k-1' });
  expect(api).toHaveBeenCalledTimes(1);
});

it('takes a reference typed where a secret is asked for as a reference', async () => {
  await show();
  box()!.value = 'env:TEAM_HOOK';
  expect(await submit()).toEqual({ url: 'env:TEAM_HOOK' });
  expect(api).not.toHaveBeenCalled();
});

it('sends nothing to the keychain when the field is empty', async () => {
  await show();
  expect(await submit()).toEqual({ url: '' });
  expect(api).not.toHaveBeenCalled();
});

it('does not save the form when the keychain refuses', async () => {
  const refusal = new Error('no keychain');
  vi.mocked(api).mockRejectedValue(refusal);
  await show();
  box()!.value = 's3cret';
  expect(await submit()).toBe(refusal);
  expect(saved.mock.calls).toEqual([[refusal, 'url']]);
});

it('stores a secret once when the button is pressed twice', async () => {
  await show();
  box()!.value = 's3cret';
  await act(async () => {
    container.querySelector('form')!.requestSubmit();
    container.querySelector('form')!.requestSubmit();
  });
  expect(api).toHaveBeenCalledTimes(1);
  expect(saved.mock.calls).toEqual([[{ url: 'keychain:computedeck/k-1' }]]);
});

it('says that a secret is saved without showing its name, and keeps it', async () => {
  await show({ saved: 'keychain:computedeck/team-hook-1a2b3c' });
  expect(box()).toBeNull();
  expect(container.textContent).not.toContain('team-hook');
  expect(await submit()).toEqual({ url: 'keychain:computedeck/team-hook-1a2b3c' });
  await press('Replace');
  expect(box()!.value).toBe('');
});

it('shows a reference the reader wrote, and offers a usual one on request', async () => {
  await show({ saved: 'env:TEAM_HOOK' });
  expect(box()!.value).toBe('env:TEAM_HOOK');
  await show({ suggestion: 'env:EXAMPLE_API_KEY' });
  expect(box()!.value).toBe('');
  await press('Use one stored elsewhere');
  expect(box()!.value).toBe('env:EXAMPLE_API_KEY');
});

it('asks only for a reference where another machine reads the secret', async () => {
  await show({ node: 'gateway' });
  expect(container.textContent).toContain('Read on gateway');
  expect(button('Paste it instead')).toBeUndefined();
});

it('masks what may be a secret until Show is pressed, and no password manager fills it', async () => {
  await show();
  const type = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box(), value);
      box()!.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await type('rp_example');
  expect([box()!.type, box()!.getAttribute('autocomplete')]).toEqual(['password', 'off']);
  await press(t('secret.show'));
  expect(box()!.type).toBe('text');
  await press(t('secret.hide'));
  expect(box()!.type).toBe('password');
  // The button is no part of the field's name.
  expect(box()!.labels![0].textContent).toBe('Webhook address');
  // Where the secret is, is no secret: it reads once it is clearly that.
  await type('env:');
  expect(box()!.type).toBe('password');
  await type('env:HOOK_URL');
  expect([box()!.type, button(t('secret.show'))]).toEqual(['text', undefined]);
  // A key put where a reference belongs is masked there too.
  await show({ saved: 'env:HOOK_URL' });
  expect(box()!.type).toBe('text');
  await type('rp_example');
  expect(box()!.type).toBe('password');
});
