import { afterEach, describe, expect, it } from 'vitest';
import enPages from './locales/en.pages';
import enStart from './locales/en';
import zhPages from './locales/zh-CN.pages';
import zhStart from './locales/zh-CN';
import { ApiError, errorText, formatMessage, setLocale, t } from './i18n';
import { statusLabel, statusTone } from './labels';

const en = { ...enStart, ...enPages };
const zhCN = { ...zhStart, ...zhPages };

afterEach(() => setLocale('en'));

describe('translations', () => {
  it('defines the same keys and placeholders in every language', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(en).sort());
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en) as (keyof typeof en)[])
      expect([key, placeholders(zhCN[key])]).toEqual([key, placeholders(en[key])]);
  });
  it('defaults to English and switches without reloading', () => {
    expect(t('nav.jobs')).toBe('Jobs');
    expect(t('time.minutesAgo', { count: 3 })).toBe('3 min ago');
    expect(t('summary.unknownNodes', { count: 1 })).toBe('1 node unknown');
    expect(t('summary.unknownNodes', { count: 2 })).toBe('2 nodes unknown');
    setLocale('zh-CN');
    expect(t('nav.jobs')).toBe('任务');
    expect(statusLabel('PENDING')).toBe('排队中');
    expect(statusLabel('SOMETHING_NEW')).toBe('SOMETHING_NEW');
  });
  it('labels provider-reported running separately from a starting instance', () => {
    expect(statusLabel('reported_running')).toBe('Running (reported by provider)');
    expect(statusTone('reported_running')).toBe('green');
    expect(statusLabel('desired_running')).toBe('Expected running');
    expect(statusTone('desired_running')).toBe('amber');
    setLocale('zh-CN');
    expect(statusLabel('reported_running')).toBe('运行中（服务商报告）');
    expect(statusLabel('desired_running')).toBe('应在运行');
  });
  it('spaces Latin names and numbers from Chinese text', () => {
    setLocale('zh-CN');
    expect(t('market.installNote', { where: 'gpu-box' })).toContain('在 gpu-box 上运行');
    expect(t('market.installNote', { where: '本机' })).toContain('在本机上运行');
    expect(t('toolbox.turnedOn', { name: '提醒' })).toBe('已开启提醒');
  });
  it('puts no space between a Chinese name and the Chinese around it', () => {
    setLocale('zh-CN');
    expect(t('msg.node_unreachable', { node: '实验室网关' })).toBe('无法通过 SSH 连接实验室网关');
    expect(t('msg.node_unreachable', { node: 'lab-gateway' })).toBe(
      '无法通过 SSH 连接 lab-gateway',
    );
    expect(t('overview.need.alerts', { name: '组群' })).toBe('组群没有收到消息');
    expect(t('overview.need.alerts', { name: 'Team alerts' })).toBe('Team alerts 没有收到消息');
  });

  it('keeps a number on the line of the Chinese that follows it, and leaves English alone', () => {
    expect(t('lowUse.duration.hours', { count: 1 })).toBe('1 h');
    expect(t('health.unreadable', { count: 2 })).not.toContain('\u00a0');
    setLocale('zh-CN');
    expect(t('lowUse.duration.hours', { count: 1 })).toBe('1\u00a0小时');
    // Only between a digit and Chinese: a line may still break before the number, after a
    // name, or between two Latin words.
    expect(t('health.unreadable', { count: 2 })).toBe('无法读取 2\u00a0条存储记录');
    expect(t('market.installNote', { where: 'gpu-box' })).toContain('在 gpu-box 上运行');
    expect(t('gpu.owner', { user: 'bob', count: 1, memory: '3 GiB' })).toContain('3 GiB');
  });
  it('renders server messages with parameters and keeps untranslated remote detail', () => {
    expect(formatMessage({ code: 'http_status', status: 401 })).toBe('The API returned HTTP 401');
    expect(formatMessage({ code: 'ssh_failed', detail: 'Permission denied' })).toBe(
      'SSH failed: Permission denied',
    );
    expect(formatMessage({ code: 'brand_new_code' })).toBe('brand_new_code');
    // A failure beyond a jump host names the hop, before the remote detail.
    expect(
      formatMessage({ code: 'ssh_failed', via: 'Campus bastion', detail: 'Permission denied' }),
    ).toBe('SSH failed (through Campus bastion): Permission denied');
    expect(formatMessage({ code: 'ssh_timeout', via: '' })).toBe(
      formatMessage({ code: 'ssh_timeout' }),
    );
    setLocale('zh-CN');
    expect(formatMessage({ code: 'ssh_failed', via: 'Campus bastion' })).toBe(
      'SSH 失败（经 Campus bastion）',
    );
    setLocale('en');
    expect(formatMessage('plain text')).toBe('plain text');
    expect(formatMessage(null)).toBe('');
  });
  it('turns API errors into readable text', () => {
    expect(errorText(new ApiError(404, { code: 'source_not_found' }), 'error.save')).toBe(
      'That connection no longer exists',
    );
    expect(errorText(new ApiError(500, null), 'error.save')).toBe('Request failed (HTTP 500)');
    expect(errorText('nonsense', 'error.save')).toBe('Could not save');
  });
  it.each([
    {
      code: 'ssh_authentication',
      detail: 'Permission denied (publickey).',
      en: 'SSH authentication rejected: Permission denied (publickey).',
      zh: 'SSH 认证被拒绝：Permission denied (publickey).',
    },
    {
      code: 'ssh_host_key',
      detail: 'Host key verification failed.',
      en: 'SSH host identity verification failed (verify the host key with its administrator before updating known_hosts): Host key verification failed.',
      zh: 'SSH 主机身份验证失败（更新 known_hosts 前，请向管理员核实主机密钥）：Host key verification failed.',
    },
    {
      code: 'ssh_network',
      detail: 'No route to host',
      en: 'SSH could not reach the host (check the network, VPN and jump host): No route to host',
      zh: 'SSH 连不上主机（检查网络、VPN 和跳板机）：No route to host',
    },
    {
      code: 'ssh_refused',
      detail: 'Connection refused',
      en: 'The host refused SSH (check the port and whether its SSH service is running): Connection refused',
      zh: '主机拒绝了 SSH 连接（检查端口及远端 SSH 服务是否运行）：Connection refused',
    },
    {
      code: 'ssh_closed',
      detail: 'kex_exchange_identification: Connection closed by remote host',
      en: 'The SSH connection closed before the check completed (retry the check): kex_exchange_identification: Connection closed by remote host',
      zh: 'SSH 连接在检查完成前关闭（请重试检查）：kex_exchange_identification: Connection closed by remote host',
    },
  ])('renders $code with remote detail in both languages', ({ code, detail, en, zh }) => {
    const ssh_error = { code, detail };
    expect(formatMessage(ssh_error)).toBe(en);
    setLocale('zh-CN');
    expect(formatMessage(ssh_error)).toBe(zh);
  });
});

it.each(['en', 'zh-CN'] as const)('renders unreadable-row titles and counts in %s', (locale) => {
  setLocale(locale);
  for (const count of [1, 2]) {
    const text = formatMessage({ code: 'attention_unreadable_rows', name: 'jobs', count });
    expect(text).toBe(
      t(`msg.attention_unreadable_rows${count === 1 ? '.one' : ''}`, { name: 'jobs', count }),
    );
    // The row title is short and complete; the count is in the health panel's fault text.
    expect(text).not.toContain('{');
    expect(text).not.toContain(String(count));
    expect(text).toBe(locale === 'en' ? 'jobs: unreadable rows' : 'jobs：有记录无法读取');
    expect(t('health.unreadable', { count })).toBe(
      locale === 'en'
        ? `${count} stored ${count === 1 ? 'row' : 'rows'} could not be read`
        : `无法读取 ${count}\u00a0条存储记录`,
    );
  }
});

it.each(['en', 'zh-CN'] as const)('uses singular count hints in %s', (locale) => {
  setLocale(locale);
  expect(t('summary.unknownNodes', { count: 1 })).toBe(
    locale === 'en' ? '1 node unknown' : '1\u00a0个节点状态未知',
  );
});

it.each(['en', 'zh-CN'] as const)('pluralizes array hints in %s', (locale) => {
  setLocale(locale);
  expect(t('jobs.array.elements', { count: 1 })).toBe(
    locale === 'en'
      ? 'The 1 listed element, including any last-known job. Open it for details.'
      : '列出的 1\u00a0个子任务，含只有上次记录的。点开可看详情。',
  );
  expect(t('jobs.array.elements', { count: 2 })).toBe(
    locale === 'en'
      ? 'All 2 listed elements, including any last-known jobs. Open an element for details.'
      : '列出的 2\u00a0个子任务，含只有上次记录的。点开子任务可看详情。',
  );
});
