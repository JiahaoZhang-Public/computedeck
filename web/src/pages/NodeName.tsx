import { clusterNodes } from '../domain';
import { openNode } from '../layers/routes';
import type { Job } from '../types';
import type { Ctx } from './shared';
import './node.css';

/** A job's node by name: the way to its panel, where the cluster's node list has it. */
export function NodeName({ job, ctx }: { job: Job; ctx: Ctx }) {
  const node = clusterNodes(ctx.data, job.cluster_id).nodes.find((item) => item.name === job.node);
  return node ? (
    <button type="button" className="link node-name" onClick={() => openNode(node.id)}>
      {node.name}
    </button>
  ) : (
    job.node
  );
}
