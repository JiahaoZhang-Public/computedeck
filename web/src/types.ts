import type { Message } from './i18n';

export type Kind = 'cluster' | 'cloud';
export interface QosLimit {
  access?: 'verified' | 'not_associated' | 'unknown';
  name: string;
  /** Scheduler limits, e.g. `MaxTRESPU: "cpu=N,gres/gpu=8"`; "N" means no limit for that TRES. */
  limits: Record<string, string | null>;
  /**
   * What the limits are measured against, in the same format: `GrpTRES` is the whole QoS's
   * use, the per-user keys this login's own. Only reported keys are present; rows saved by
   * older versions have none, which means unknown, never zero.
   */
  usage?: Record<string, string>;
  origin: string;
}
export interface Source {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  id: string;
  /** Display label of the cluster or platform this login belongs to. */
  name: string;
  driver: string;
  kind: Kind;
  cluster_id: string;
  username: string;
  ssh_alias: string;
  credential: string;
  enabled: boolean;
  status: string;
  last_success: string | null;
  last_attempt: string | null;
  next_due_at?: string | null;
  failures?: number;
  error: Message | string | null;
  interval_minutes: number;
  capabilities: string[];
  capabilities_seen?: string[];
  history_window_seconds?: number | null;
  qos: QosLimit[];
  warnings?: (Message | string)[];
  stale?: boolean;
  cluster_state?: 'available' | 'degraded' | 'unavailable' | 'unknown';
  /** Driver-specific settings, such as a Kubernetes context or a cloud region. */
  options?: Record<string, string>;
  /** The collection machine that collects this source; empty for the service machine. */
  node?: string;
  /** What a cloud provider reported about the account, such as its balance. */
  account?: { balance: number | null; currency: string; observed_at?: string };
}
/** How a route's machine helps: it forwards SSH, or it runs ComputeDeck and collects itself. */
export type RouteMode = 'collect' | 'jump';
/** Another machine a source is reached through: a jump host or a collection machine. */
export interface CollectionNode {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  id: string;
  name: string;
  ssh_alias: string;
  command: string;
  /** Absent on services older than 0.8, which only know collection machines. */
  mode?: RouteMode;
  status: 'unchecked' | 'ok' | 'error';
  version: string | null;
  drivers: string[];
  checked_at: string | null;
  last_collected_at?: string | null;
  error: Message | null;
}
/** Text in several languages: `{ en: '...', 'zh-CN': '...' }`. */
export type Localized = Record<string, string>;
export interface DriverField {
  /** `username`, `ssh_alias`, `credential`, or the name of a driver option. */
  key: string;
  label: Localized;
  hint: Localized;
  placeholder: string;
  default: string;
  required: boolean;
  pattern: string | null;
  choices: string[] | null;
  /** Identifies one login of a cluster; fixed once the source exists. */
  identity: boolean;
}
export interface DriverCheck {
  capability: string;
  command: string;
  label: Localized;
  warning: string | null;
}
/** How a driver is presented and configured, from `GET /api/drivers`. */
export interface DriverInfo {
  name: string;
  kind: Kind;
  label: Localized;
  description: Localized;
  details: Localized;
  fields: DriverField[];
  checks: DriverCheck[];
  default_name: string;
  name_placeholder: string;
  beta: boolean;
}
export interface Job {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  id: string;
  array_id?: string | null;
  array_index?: string | null;
  source_id: string;
  cluster_id: string;
  name: string;
  user: string;
  account: string;
  partition: string | null;
  qos: string | null;
  state: string;
  gpu_count: number | null;
  gpu_type: string | null;
  cpu_count: number | null;
  node: string | null;
  elapsed: string;
  submitted_at?: string | null;
  started_at?: string | null;
  /** Slurm's expected start for a pending job. Never the actual start. Kept when the queue is hidden. */
  expected_start_at?: string | null;
  end?: string | null;
  exit_code?: string | null;
  exit_status?: number | null;
  exit_signal?: number | null;
  ended_at?: string | null;
  time_limit?: string | null;
  log_path?: string | null;
  reason: string | null;
  queue?: { partition: string; ahead: number; ties: number }[] | null;
  fairshare?: number | null;
  queue_unknown?: 'private_data' | 'failed' | null;
  gpu_utilization: number | null;
  cpu_utilization: number | null;
  memory_utilization: number | null;
  observed_at: string | null;
}
export interface FailedJob extends Job {
  end: string | null;
  exit_code: string | null;
}
/** What a Slurm job left behind, read on request. Each missing part has a reason code. */
export interface JobEvidence {
  log: { text: string; path: string; truncated: boolean } | null;
  log_reason: string | null;
  memory: { requested_mb: number | null; peak_mb: number | null; basis: 'job' | 'task' } | null;
  memory_reason: string | null;
  observed_at: string;
  /** Where it was submitted from, and its script, where Slurm told them. */
  folder?: string;
  script?: string;
  /** The cores of its one task on each node; not there for a job of several, or none known. */
  cpus?: number;
}
export interface GpuRow {
  index: number | null;
  name: string | null;
  utilization: number | null;
  memory_used_mb: number | null;
  memory_total_mb: number | null;
  processes: { pid: number; user: string | null; memory_mb: number | null }[] | null;
  in_use?: boolean | null;
  processes_omitted?: number;
}
export interface LowUse {
  state: 'low' | 'busy' | 'unknown';
  since: string | null;
  covered_minutes: number;
  samples: number;
  origin: 'provider' | 'probe' | 'source' | null;
  reason: 'no_reading' | 'not_running' | 'stale' | 'coverage' | null;
}
export interface Instance {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  same_node?: { id: string; name: string; cluster_id: string; cluster_name: string } | null;
  ssh_endpoint?: { host: string; port: number } | null;
  host_name?: string | null;
  low_use?: LowUse;
  console_url?: string | null;
  gpu_utilization_max?: number | null;
  started_at?: string | null;
  seen_running_since?: string | null;
  gpus?: GpuRow[] | null;
  gpus_observed_at?: string | null;
  id: string;
  source_id: string;
  /** Display label of the cloud or machine type, e.g. the RunPod source name. */
  platform: string;
  name: string;
  state: string;
  gpu_count: number | null;
  gpu_allocated?: number | null;
  gpu_type: string | null;
  gpu_utilization: number | null;
  cpu_utilization: number | null;
  memory_utilization: number | null;
  host: string | null;
  port: number | null;
  username: string;
  ssh_alias: string;
  identity_file: string | null;
  hourly_cost: number | null;
  /** The price is the one the user gave, for a provider that reports none. */
  price_origin?: 'user';
  /** The provider's name of the machine type, e.g. `g5.xlarge`. */
  instance_type?: string;
  currency: string;
  observed_at: string | null;
  ssh_status: string;
  monitoring?: boolean;
  manual?: boolean;
  existing_alias?: boolean;
  external_id?: string;
  gpu_observed_count?: number | null;
  metrics_scope?: string;
  ssh_error?: Message | string | null;
  /** When the last SSH check started; a provider listing keeps it while the endpoint holds. */
  last_probe_attempt?: string | null;
  /** Why a reading of the last check is unknown, e.g. `gpu_processes_unavailable`. */
  probe_warnings?: (Message | string)[];
}
export interface ComputeNode {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  host_addresses?: string[];
  host_names?: string[];
  health?: 'usable' | 'unavailable' | 'on_demand' | 'unknown';
  health_reason?: 'no_partition' | null;
  /** The scheduler's own words for why the node cannot take work, and since when, if it says. */
  reason?: string | null;
  reason_at?: string | null;
  id: string;
  source_id: string;
  cluster_id: string;
  name: string;
  state: string;
  gpu_count: number | null;
  gpu_allocated: number | null;
  /** Model named by the scheduler's GRES, when it names one. */
  gpu_type?: string | null;
  cpu_count: number | null;
  cpu_allocated: number | null;
  /** Memory the scheduler can give to jobs and has given, in MB; absent where it does not say. */
  memory_mb?: number | null;
  memory_allocated_mb?: number | null;
  partitions: string[];
  observed_at: string | null;
}
export interface HistoryPoint {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  at: string;
  allocated_gpus: number | null;
  gpu_utilization: number | null;
  coverage_count: number;
  known_allocated_gpus?: number | null;
  unknown_allocation_sources?: number;
}
export interface Unmeasured {
  subject: { kind: 'source' | 'instance'; id: string; name: string };
  reason: Message;
}
export interface NodeSummary {
  nodes: number;
  capacity: number | null;
  usable: number | null;
  known_usable: number | null;
  /** GPUs available on demand, separate from usable and unavailable capacity. */
  on_demand?: number | null;
  unavailable: number | null;
  allocated: number | null;
  unallocated: number | null;
  abnormal: number;
  unknown: number;
  observed_at: string | null;
  ratio: number | null;
}
export interface Summary {
  spend?: {
    applies?: boolean;
    rates: Record<string, number>;
    priced: number;
    unpriced: Unmeasured[];
  };
  allocated: number | null;
  known_allocated: number | null;
  unknown_allocation_sources: number;
  unmeasured: Unmeasured[];
  unmonitored: number;
  requested: number | null;
  known_requested: number | null;
  queued_unmeasured: Unmeasured[];
  running: number | null;
  known_running: number;
  pending: number | null;
  known_pending: number;
  utilization: number | null;
  covered: number;
  cpu_utilization: number | null;
  memory_utilization: number | null;
  nodes: NodeSummary;
  jobs: {
    missing_source_ids: string[];
    known: number;
    total: number | null;
  };
}
export interface FleetSummary extends Summary {
  groups: Record<string, Summary>;
  sources: Record<string, Summary>;
  jobs: Summary['jobs'] & {
    current_ids: string[];
    listed_ids: string[];
    running_ids: string[];
    pending_ids: string[];
  };
}
export interface Attention {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  key: string;
  fingerprint?: string;
  mutable?: boolean;
  muted?: { state: 'acknowledged' | 'snoozed'; at: string; until: string | null } | null;
  kind: string;
  subject: { kind: 'source' | 'instance' | 'service' | 'plugin'; id: string; name: string };
  severity: 'error' | 'warn';
  message: Message;
  details: (Message | string)[];
  since: string | null;
  observed_at: string | null;
  next_attempt: string | null;
  action: 'diagnose' | 'instance' | 'health' | 'toolbox' | 'notify';
}
export interface Dashboard {
  /** Fictional, present only in example mode. */
  layer_example?: { names: string[] };
  /** Server-assigned identity colours (1–6), keyed by cluster or platform. */
  identity_slots?: Record<string, number>;
  /** Own finished-job wait aggregates; older services omit this field. */
  wait_history?: Record<string, WaitHistory>;
  low_use_settings?: { threshold: number; window_minutes: number };
  /** What a day may cost before a notification says so. */
  /** What a day may cost before a notification says so, by currency. */
  cost_limits?: Record<string, number>;
  token?: string;
  attention?: Attention[];
  attention_count?: number;
  summary: FleetSummary;
  mode: string;
  sources: Source[];
  jobs: Job[];
  instances: Instance[];
  nodes: ComputeNode[];
  history: HistoryPoint[];
  updated_at: string | null;
  as_of?: string | null;
  behind?: string[];
  collecting?: string[];
  refreshing: boolean;
  recent_failures?: FailedJob[];
  failure_history_sources?: string[];
  failure_history_observed_at?: string | null;
  /** When the first collection was recorded: History holds nothing from before. */
  record_since?: string | null;
}
export interface WaitHistory {
  status: 'available' | 'unavailable' | 'unsupported' | 'not_collected';
  observed_at: string | null;
  unknown_gpu_samples?: number;
  buckets: {
    qos: string | null;
    partition: string | null;
    gpu_min: number;
    gpu_max: number;
    samples: number;
    p25_seconds: number | null;
    p75_seconds: number | null;
  }[];
}
export interface SSHConfig {
  config: string;
  path: string;
  installed: boolean;
}
export interface Health {
  token?: string;
  background_errors?: Record<string, { at: string; error: string }>;
  unreadable_rows?: Record<string, number>;
  server_host?: string;
  server_name?: string | null;
  status: string;
  started_at: string;
  database_path: string;
  polling: boolean;
  ssh_installed: boolean;
  /** Whether every request must carry the access token; absent on older services. */
  access_token?: boolean;
  /** COMPUTEDECK_AUTH decides it where the service starts, so the switch cannot. */
  access_token_fixed?: boolean;
  source_count: number;
  /** Health details reported by installed plugins, keyed by plugin id. */
  plugins?: Record<string, Record<string, unknown>>;
}
export interface Settings {
  low_use_threshold: number;
  low_use_window_minutes: number;
  language: string;
  /** False while nobody chose it; absent on older services. */
  language_set?: boolean;
  server_name: string | null;
}
/** A setting a plugin declares; the Toolbox renders it without plugin web code. */
export interface SettingField {
  key: string;
  label: Localized;
  hint: Localized;
  kind: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'credential';
  default: string | number | boolean | null;
  required: boolean;
  choices: string[] | null;
  placeholder: string;
}
/** One plugin in the Toolbox, from `GET /api/toolbox`. */
export interface Tool {
  /** Content revision on polled responses; absent on older services and writes. */
  rev?: string;
  id: string;
  /** Shipped with ComputeDeck, installed from a marketplace (with its tier), or directly. */
  /** Unknown while installed-plugins.json cannot be read (a note says why). */
  origin: {
    kind: 'builtin' | 'marketplace' | 'direct' | 'unknown';
    marketplace?: string;
    tier?: string;
  };
  name: Localized;
  description: Localized;
  enabled: boolean;
  default_enabled: boolean;
  page: string | null;
  /** An icon name from the manifest; see toolIcons.ts. */
  icon?: string;
  permissions: Localized[];
  version: string | null;
  package: string | null;
  author: string | null;
  homepage: string | null;
  requires: string | null;
  /** Why the plugin cannot run on this version, when it cannot. */
  rejected: Message | null;
  /** Base URL of the plugin package's web bundle. */
  web: string | null;
  /** Notices about the plugin, e.g. a declared web bundle that was not built. */
  notes: Message[];
  settings: SettingField[];
  values: Record<string, string | number | boolean | null>;
  health: Record<string, unknown>;
  errors: Record<string, { at: string; error: string }>;
}
/** Something that changed between two collections, from `GET /api/events`. */
export interface DeckEvent {
  id: number;
  group?: {
    count: number;
    ids: number[];
    first_at: string;
    last_at: string;
    names: { name: string; count: number }[];
    outcomes?: Record<string, number>;
    /** Failures among them that an earlier `job.failed` had already reported. */
    announced?: number;
    observed_time?: boolean;
    since?: string | null;
    events: DeckEvent[];
  };
  delivery?: ('sent' | 'failed' | 'suppressed' | 'grouped' | 'dropped')[];
  type:
    | 'job.finished'
    | 'job.started'
    | 'job.ended'
    | 'job.failed'
    | 'source.failed'
    | 'source.recovered'
    | string;
  at: string;
  source_id: string | null;
  data: {
    subject_id?: string;
    name?: string;
    action?: string;
    fields?: string[];
    counts?: { sources: number; nodes: number; instances: number };
    outcome?: string;
    failure_announced?: boolean;
    outcome_reason?: 'outcomes_unavailable' | 'outcome_not_reported' | 'outside_lookback' | null;
    state?: string | null;
    exit_code?: string | null;
    submitted_at?: string | null;
    started_at?: string | null;
    ended_at?: string | null;
    observed_at?: string;
    since?: string;
    /** A day that has passed the cost limit. */
    amount?: number;
    limit?: number;
    currency?: string;
    from?: string;
    to?: string;
    unobserved_from?: string;
    unobserved_to?: string;
    failures_checked_from?: string | null;
    source_name?: string;
    driver?: string;
    cluster_id?: string;
    username?: string;
    job?: Partial<Job> & { exit_code?: string | null; end?: string | null };
    error?: Message | string;
  };
}
/** A plugin offered by an added marketplace, from `GET /api/marketplace`. */
export interface MarketPlugin {
  name: string;
  display_name: Localized | null;
  description: Localized | null;
  version: string;
  category: string | null;
  tags: string[];
  permissions: Localized[];
  requires: string | null;
  homepage: string | null;
  license: string | null;
  author: string | null;
  source_type: 'pypi' | 'wheel' | 'git' | 'path';
  marketplace: string;
  tier: 'official' | 'internal' | 'community' | 'local' | string;
  installed_version: string | null;
  update: boolean;
  compatible: boolean;
  blocked: boolean;
  command: string;
}
export interface Marketplaces {
  marketplaces: {
    name: string;
    kind: string;
    source: string;
    tier: string;
    updated_at: string;
    plugins: number;
    /** Why a catalog saved by an older version cannot be used; its plugins are not listed. */
    error?: string | null;
  }[];
  plugins: MarketPlugin[];
  policy_error: string | null;
}

/** Opt-in history rollups; absent from the dashboard poll. */
export interface UsageRollups {
  start: string;
  end: string;
  buckets: {
    at: string;
    end: string;
    observed_seconds: number;
    groups: Record<
      string,
      {
        gpu_hours: number | null;
        gpu_observed_seconds: number;
        spend: Record<string, number>;
        observed_seconds: number;
        gpu_partial: boolean;
        spend_partial: boolean;
        spend_known: boolean;
      }
    >;
  }[];
}

/** Opt-in breakdowns of the same range, in the rollup shape: `groups` is keyed by a login
 * (a source id, or a platform key for machines without one) or by "cluster/account". */
export interface UsageBreakdowns {
  login: UsageRollups;
  account: UsageRollups;
  /** What each paid machine cost, by its id, with what it was called: some have ended since. */
  machine?: UsageRollups & { machines: Record<string, RecordedMachine> };
}

export interface RecordedMachine {
  name: string;
  group: string;
  gpu_type: string | null;
  gpu_count: number | null;
  /** When it was last seen running. */
  last: string;
}
