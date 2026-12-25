import { Loading } from '../app/LoadState';
import { t } from '../i18n';
import { Empty, Panel } from '../ui';
import type { Ctx } from './shared';

/** The list of tools has not arrived, which says nothing about what is installed or on. */
export function ToolsPending({ ctx }: { ctx: Ctx }) {
  if (ctx.toolsPending === 'loading') return <Loading />;
  return (
    <Panel>
      <div role="alert">
        <Empty
          title={t('page.failed')}
          action={
            <button className="button" onClick={() => void ctx.reload()}>
              {t('common.retry')}
            </button>
          }
        />
      </div>
    </Panel>
  );
}
