import { t } from '../i18n';
import { login } from '../sourceHelp';
import type { Source } from '../types';
import { Command } from '../ui/Command';
import type { Ctx } from './shared';
import './node.css';

/**
 * Where no reason came with a node that is out, say where Slurm may tell it: `ask` is the
 * command to run there, from the reader's own machine where the route is known.
 */
export function NodeReason({ ctx, source, ask }: { ctx: Ctx; source: Source; ask: string }) {
  const route = login({ source, node: ctx.nodes?.find((node) => node.id === source.node) });
  const command = route ? `${route} ${ask}` : ask;
  const name = ctx.groups.find((group) => group.key === source.cluster_id)?.label ?? source.name;
  return (
    <div className="node-reason">
      <p className="meta">{t(route ? 'clusters.reason' : 'clusters.reasonThere', { name })}</p>
      <Command
        text={command}
        label={t('clusters.reason.copy')}
        copy={() => void ctx.copy(command, { kind: 'command' })}
      />
    </div>
  );
}
