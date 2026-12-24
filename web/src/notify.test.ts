import { describe, expect, it } from 'vitest';
import { setLocale } from './i18n';
import {
  notDelivered,
  channelSummary,
  EMPTY_RULE,
  failingIn,
  listOf,
  ruleName,
  sentTitle,
  slotOf,
  slotRule,
  SLOTS,
  smtpPortFor,
  type Delivery,
} from './notify';

describe('notification helpers', () => {
  it('ends the reason a message did not arrive with one full stop', () => {
    setLocale('en');
    expect(notDelivered('No answer', 'Try again.')).toBe('Not delivered: No answer. Try again.');
    expect(notDelivered('Use https:// (or http).')).toBe('Not delivered: Use https:// (or http).');
    setLocale('zh-CN');
    expect(notDelivered('没有响应', '再试一次。')).toBe('未送达：没有响应。再试一次。');
    setLocale('en');
  });

  it('splits user lists on commas, semicolons and spaces', () => {
    expect(listOf(' alice, bob;carol  dave ')).toEqual(['alice', 'bob', 'carol', 'dave']);
    expect(listOf('')).toEqual([]);
  });
  it('summarises a channel by where it sends', () => {
    const channel = (kind: string, config: Record<string, string>) => ({
      id: 'c',
      name: 'C',
      kind,
      config,
    });
    expect(channelSummary(channel('email', { recipients: 'a@example.com' }))).toBe('a@example.com');
    // A service is named in words; where its address is read from stays in the form.
    expect(channelSummary(channel('webhook', { url: 'env:HOOK', format: 'feishu' }))).toBe('');
    expect(channelSummary(channel('pager', {}))).toBe('');
  });
  it('knows which of the four questions a rule answers, and that a narrowed one answers none', () => {
    for (const slot of SLOTS) expect(slotOf({ ...slotRule(slot, ['c']), id: 'r' })).toBe(slot.id);
    const rule = { ...EMPTY_RULE, id: 'r' };
    expect(slotOf({ ...rule, outcomes: ['failed', 'timeout', 'out_of_memory', 'node_fail'] })).toBe(
      'failed',
    );
    expect(slotOf({ ...rule, outcomes: ['failed', 'completed'] })).toBeUndefined();
    expect(slotOf({ ...rule, clusters: ['cluster-a'] })).toBeUndefined();
    expect(slotOf({ ...rule, events: ['source.failed', 'source.recovered'] })).toBe('source');
    expect(slotOf({ ...rule, events: ['source.recovered'] })).toBeUndefined();
  });
  it('says what was sent in the reader’s language where the service said what it was about', () => {
    setLocale('zh-CN');
    const row: Delivery = {
      id: 1,
      at: '',
      status: 'sent',
      subject: 'train-sweep: 60 tasks failed',
    };
    expect(sentTitle(row)).toBe('train-sweep: 60 tasks failed');
    const about = { type: 'job.finished', job: 'train-sweep', cluster: 'Cluster A' };
    expect(sentTitle({ ...row, about: { ...about, outcome: 'failed', tasks: 60 } })).toBe(
      'train-sweep：60\u00a0个子任务失败（Cluster A）',
    );
    expect(sentTitle({ ...row, about: { type: 'source.failed', source: 'Cluster B' } })).toBe(
      'Cluster B 读取失败',
    );
    expect(sentTitle({ ...row, about: { type: 'machine.idle', machine: 'dev-box' } })).toBe(
      'dev-box 闲置',
    );
    expect(sentTitle({ ...row, about: { type: 'cluster.down', cluster: 'Cluster D' } })).toBe(
      'Cluster D 停机了',
    );
    expect(sentTitle({ ...row, test: true })).toBe('ComputeDeck 测试消息');
    expect(ruleName('Failed jobs')).toBe('失败的任务');
    setLocale('en');
    expect(ruleName('失败的任务')).toBe('Failed jobs');
  });
  it('takes a channel as failing only while its newest message did not arrive', () => {
    const row = (channel: string, status: Delivery['status']) => ({
      id: 1,
      at: '',
      channel,
      status,
    });
    expect(
      failingIn([row('a', 'failed'), row('b', 'sent'), row('a', 'sent'), row('b', 'failed')]),
    ).toEqual(['a']);
  });
  it('moves an untouched SMTP port with the encryption', () => {
    // The form pre-fills the declared default 587; SSL on 587 fails to connect.
    expect(smtpPortFor('ssl', '587', false)).toBe('465');
    expect(smtpPortFor('starttls', '465', false)).toBe('587');
    expect(smtpPortFor('none', '465', false)).toBe('587');
    expect(smtpPortFor('ssl', '', false)).toBe('465');
    expect(smtpPortFor('ssl', '465', false)).toBeNull();
    // A port the user typed, or a non-standard one, is theirs.
    expect(smtpPortFor('ssl', '587', true)).toBeNull();
    expect(smtpPortFor('ssl', '2525', false)).toBeNull();
  });
});
