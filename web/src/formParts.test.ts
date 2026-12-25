import { afterEach, describe, expect, it } from 'vitest';
import { refusalText, refusedField } from './formParts';
import { ApiError, setLocale, t } from './i18n';
import type { Message } from './i18n';

const refusal = (detail: Message) => new ApiError(422, detail);

/**
 * Every refusal a form's save can meet: the code, what the service sends with it, and the field
 * it belongs under ('' for one about the whole form).
 */
const REFUSALS: [string, Record<string, string | number>, string][] = [
  // Connections, machines and routes.
  ['source_exists', {}, 'username'],
  ['cluster_driver_mismatch', {}, 'name'],
  ['name_required', {}, 'name'],
  ['cluster_connection_required', {}, 'ssh_alias'],
  ['ssh_alias_required', {}, 'ssh_alias'],
  ['invalid_ssh_alias', {}, 'ssh_alias'],
  ['invalid_endpoint', { detail: 'port out of range' }, 'ssh_alias'],
  ['invalid_credential_reference', { reference: 'env:API_KEY' }, 'credential'],
  ['credential_required', {}, 'credential'],
  ['namespace_required', {}, 'username'],
  ['invalid_namespace', { namespace: 'a b' }, 'username'],
  ['invalid_kube_context', { context: 'a b' }, 'context'],
  ['kube_context_not_found', {}, 'context'],
  ['node_not_found', { node: 'gateway' }, 'node'],
  ['route_not_applicable', { node: 'gateway' }, 'node'],
  ['node_exists', {}, 'name'],
  ['node_mode_in_use', {}, 'mode'],
  ['node_command_invalid', { node: 'gateway' }, 'command'],
  ['node_in_use', {}, ''],
  ['instance_exists', {}, 'external_id'],
  ['instance_identity_fixed', {}, ''],
  ['instance_not_found', {}, ''],
  ['source_not_found', {}, ''],
  ['unknown_driver', { driver: 'pbs' }, ''],
  ['option_required', { option: 'region' }, 'region'],
  ['invalid_option', { option: 'profile' }, 'profile'],
  // Notifications, add-ons and the message board.
  ['setting_required', { setting: 'url' }, 'url'],
  ['setting_invalid', { setting: 'port' }, 'port'],
  ['setting_unknown', { setting: 'colour' }, 'colour'],
  ['webhook_url_invalid', {}, 'url'],
  ['email_address_invalid', {}, 'recipients'],
  ['channel_kind_unknown', { kind: 'pager' }, 'kind'],
  ['channel_not_found', {}, 'channels'],
  ['channel_in_use', {}, ''],
  ['rule_not_found', {}, ''],
  ['event_type_unknown', {}, 'events'],
  ['desktop_unavailable', {}, ''],
  ['plugin_not_found', { plugin: 'notify' }, ''],
  ['message_empty', {}, ''],
  ['message_not_found', {}, ''],
  ['attachment_not_found', {}, ''],
  ['file_name_invalid', {}, ''],
  ['file_too_large', { limit: 25 }, ''],
];

afterEach(() => setLocale('en'));

describe.each(['en', 'zh-CN'] as const)('refused saves in %s', (locale) => {
  it.each(REFUSALS)('says %s in one whole sentence, under its field', (code, params, field) => {
    setLocale(locale);
    const reason = refusal({ code, ...params });
    expect(refusedField(reason)).toBe(field);
    for (const text of [refusalText(reason), refusalText(reason, {})]) {
      expect(text).not.toBe('');
      // Neither a code, a placeholder nor the request's JSON reaches the reader.
      expect(text).not.toMatch(/msg\.|\{|\}|\b[a-z]+_[a-z_]+\b/);
    }
  });

  it('says what a field takes where the service only names it', () => {
    setLocale(locale);
    const format = t('format.reference');
    const invalid = refusal({ code: 'setting_invalid', setting: 'url' });
    expect(refusalText(invalid, { format })).toBe(format);
    expect(refusalText(invalid, {})).toBe(t('field.invalid'));
    expect(refusalText(refusal({ code: 'option_required', option: 'region' }), {})).toBe(
      t('field.required'),
    );
  });

  it('never shows the hole where an older service leaves out the setting', () => {
    setLocale(locale);
    for (const code of ['setting_invalid', 'setting_required', 'setting_unknown'])
      expect(refusalText(refusal({ code }))).toBe(t('field.rejected'));
  });

  it.each([
    ['missing', {}, 'field.required'],
    ['string_too_short', {}, 'field.required'],
    ['too_short', {}, 'field.chooseOne'],
    ['string_pattern_mismatch', {}, 'field.format'],
    ['value_error', {}, 'field.format'],
    ['int_parsing', {}, 'field.number'],
    ['greater_than_equal', {}, 'field.number'],
    ['literal_error', {}, 'field.invalid'],
  ] as const)('puts a %s check of the request at its field', (problem, extra, key) => {
    setLocale(locale);
    const reason = refusal({ code: 'invalid_field', field: 'name', problem, ...extra });
    expect(refusedField(reason)).toBe('name');
    expect(refusalText(reason, {})).toBe(t(key));
  });

  it('counts the characters a field still takes', () => {
    setLocale(locale);
    const reason = refusal({
      code: 'invalid_field',
      field: 'body',
      problem: 'string_too_long',
      max_length: 4000,
    });
    expect(refusalText(reason, {})).toBe(t('field.tooLong', { max: 4000 }));
  });

  it('says the service did not answer in its own words', () => {
    setLocale(locale);
    expect(refusalText(new TypeError('Failed to fetch'))).toBe(t('error.service'));
  });
});
