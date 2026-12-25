import { ClockText } from '../data/ClockText';
import { clusterNodes, listedJobs, relativeTime, freeMemory } from '../domain';
import { gpuModel } from '../format';
import { groupLabel, sourceLabel } from '../groups';
import { listText, t } from '../i18n';
import type { MessageKey } from '../i18n';
import { ownership } from '../jobFacts';
import { jobTerms } from '../labels';
import {
  cellsOf,
  freeCores,
  freeGpus,
  memoryText,
  jobsOnNode,
  nodeStateKey,
  nodeStateText,
  otherGpus,
  PLANNED,
  unexplained,
} from '../nodeFacts';
import { routeHash } from '../routes';
import type { ComputeNode } from '../types';
import { GpuCells, List } from '../ui/board';
import { JobRow } from './JobRows';
import { NodeReason } from './NodeReason';
import type { Ctx } from './shared';

/** The one thing to know about a node in this state, under its answer. */
const NOTES: Partial<Record<MessageKey, MessageKey>> = {
  'clusters.state.down': 'node.note.down',
  'clusters.state.silent': 'node.note.silent',
  'clusters.state.drain': 'node.note.drain',
  'clusters.state.maint': 'node.note.maint',
  'clusters.state.reserved': 'node.note.reserved',
  'clusters.noPartition': 'node.note.noPartition',
  'clusters.future': 'node.note.future',
};

/** What to run on the cluster to learn why a node cannot take work. */
function question(node: ComputeNode, key: MessageKey | null) {
  if (key === 'clusters.state.maint' || key === 'clusters.state.reserved')
    return 'scontrol show reservation';
  return `${key ? 'sinfo -R -n' : 'scontrol show node'} ${node.name}`;
}

/** What the panel says first: the GPUs a job could get, else what stands in the way. */
function answer(node: ComputeNode): { text: string; tone?: 'red' | 'amber' } {
  const key = nodeStateKey(node);
  if (node.health === 'on_demand') return { text: t('node.onDemand') };
  if (node.health === 'unavailable')
    return {
      text: key ? t(key) : t('clusters.abnormalTab'),
      tone: key === 'clusters.state.down' || key === 'clusters.state.silent' ? 'red' : 'amber',
    };
  const count = node.gpu_count;
  if (count === 0) {
    const cores = freeCores(node);
    return {
      text:
        cores == null
          ? nodeStateText(node)
          : t('node.cores', { free: cores, count: node.cpu_count }),
    };
  }
  if (count == null) return { text: t('node.countUnknown') };
  const free = freeGpus(node);
  return { text: free == null ? t('clusters.use.unknown') : t('node.free', { free, count }) };
}

/** One node of a cluster: what is free on it, and who of the listed jobs runs there. */
export function NodeDetail({ node, ctx }: { node: ComputeNode; ctx: Ctx }) {
  const { data, groups } = ctx;
  // Only a login without a current list remembers this node: nothing here is "now".
  const old = clusterNodes(data, node.cluster_id).old.has(node.id);
  const source = data.sources.find((item) => item.id === node.source_id);
  const key = nodeStateKey(node);
  const said = answer(node);
  const cells = old ? null : cellsOf(node);
  const cores = !old && node.gpu_count !== 0 ? freeCores(node) : null;
  const memory = old ? null : freeMemory(node);
  const listed = listedJobs(data);
  const jobs = jobsOnNode(listed.jobs, node);
  const others = old ? null : otherGpus(node, jobs);
  // A login without a current job list may be the one that holds them.
  const silent = data.sources.filter(
    (item) =>
      item.enabled &&
      item.cluster_id === node.cluster_id &&
      data.summary.jobs.missing_source_ids.includes(item.id),
  );
  const lens = { groups, stale: listed.stale, owner: ownership(data.sources, data.jobs).owner };
  const read = () => relativeTime(node.observed_at);
  const partition = t(jobTerms(source?.driver ?? '').partition).toLocaleLowerCase();
  // Slurm's own word, where ours does not say all of it.
  const word =
    !PLANNED.includes(key) &&
    !/^(idle|mixed|allocated)$/i.test(node.state) &&
    node.state !== said.text;
  const note = old || !key ? undefined : NOTES[key];
  const plan = node.gpu_type ? `?model=${encodeURIComponent(node.gpu_type)}` : '';
  return (
    <>
      <div className="drawer-body pane node-panel">
        <div className="pane-head">
          <p className="meta">
            {[
              groupLabel(groups, node.cluster_id),
              node.gpu_count !== 0 && gpuModel(node.gpu_type),
              node.partitions.length > 0 && `${partition} ${node.partitions.join(', ')}`,
            ]
              .filter(Boolean)
              .join(' · ')}
            {word && (
              <>
                {' · '}
                <code>{node.state}</code>
              </>
            )}
          </p>
          <p className={`figure pane-answer ${old ? 'amber' : (said.tone ?? '')}`}>
            {old ? t('node.old') : said.text}
          </p>
          {old && (
            <p>
              <ClockText>{() => t('node.lastSeen', { age: read(), what: said.text })}</ClockText>
            </p>
          )}
          {node.reason && (
            <p>
              {node.reason}
              {node.reason_at && (
                <span className="meta">
                  {' · '}
                  <ClockText>{() => relativeTime(node.reason_at)}</ClockText>
                </span>
              )}
            </p>
          )}
          {note && <p>{t(note)}</p>}
          {cells && <GpuCells nodes={[cells]} label={cells.title!} />}
          {cores != null && <p>{t('node.cores', { free: cores, count: node.cpu_count })}</p>}
          {memory != null && (
            <p>{t('node.memory', { memory: memoryText(memory, node.memory_mb!) })}</p>
          )}
        </div>
        {(jobs.length > 0 || !!others) && (
          <section className="drawer-section job-rows">
            <h3>{t('node.jobs')}</h3>
            {jobs.length > 0 && (
              <List label={t('node.jobs')}>
                {jobs.map((job) => (
                  <JobRow
                    key={job.id}
                    job={job}
                    lens={lens}
                    selected={false}
                    onOpen={ctx.openJob}
                    here
                  />
                ))}
              </List>
            )}
            {!!others && <p className="meta">{t('node.others', { count: others })}</p>}
            {!!others && silent.length > 0 && (
              <p className="meta">
                {t('jobs.missing.text', {
                  sources: listText(silent.map((item) => sourceLabel(groups, item))),
                })}
              </p>
            )}
          </section>
        )}
        {unexplained(node) && source?.driver === 'slurm' && (
          <NodeReason ctx={ctx} source={source} ask={question(node, key)} />
        )}
        {!old && (
          <p className="meta">
            <ClockText>{() => t('connections.updated', { age: read() })}</ClockText>
          </p>
        )}
      </div>
      {(old || node.gpu_count !== 0) && (
        <div className="drawer-actions">
          {old && source && (
            <button type="button" className="button primary" onClick={() => ctx.diagnose(source)}>
              {t(ctx.readOnly ? 'clusters.details' : 'clusters.fix')}
            </button>
          )}
          {node.gpu_count !== 0 && (
            <a className={old ? 'button' : 'button primary'} href={`${routeHash('plan')}${plan}`}>
              {t('nav.plan')}
            </a>
          )}
        </div>
      )}
    </>
  );
}
