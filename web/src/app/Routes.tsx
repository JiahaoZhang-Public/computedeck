import { Suspense } from 'react';
import { lazyView } from './lazyView';
import type { ComponentType } from 'react';
import type { Ctx } from '../pages/shared';
import { routeHash } from '../routes';
import type { CorePage, Page } from '../routes';
import { t } from '../i18n';
import { Empty } from '../ui';
import { Loading } from './LoadState';
import { OverviewPage } from '../pages/Overview';

const SourcesPage = lazyView(async () => ({
  default: (await import('../pages/Sources')).SourcesPage,
}));
const CloudPage = lazyView(async () => ({ default: (await import('../pages/Cloud')).CloudPage }));
const ClustersPage = lazyView(async () => ({
  default: (await import('../pages/Clusters')).ClustersPage,
}));
const ActivityPage = lazyView(async () => ({
  default: (await import('../pages/Activity')).ActivityPage,
}));
const JobsPage = lazyView(async () => ({ default: (await import('../pages/Jobs')).JobsPage }));
const PlanPage = lazyView(async () => ({ default: (await import('../pages/Plan')).PlanPage }));
const UsagePage = lazyView(async () => ({ default: (await import('../pages/Usage')).UsagePage }));
const ToolboxPage = lazyView(async () => ({
  default: (await import('../pages/Toolbox')).ToolboxPage,
}));
const NotifyPage = lazyView(async () => ({
  default: (await import('../pages/Notify')).NotifyPage,
}));
const ChatPage = lazyView(async () => ({ default: (await import('../pages/Chat')).ChatPage }));
const SettingsPage = lazyView(async () => ({
  default: (await import('../pages/Settings')).SettingsPage,
}));
const HelpPage = lazyView(async () => ({ default: (await import('../pages/Help')).HelpPage }));
const Gallery = lazyView(async () => ({ default: (await import('../Gallery')).Gallery }));

const routeTable: Record<CorePage, ComponentType<{ ctx: Ctx }>> = {
  overview: OverviewPage,
  jobs: JobsPage,
  activity: ActivityPage,
  resources: ClustersPage,
  cloud: CloudPage,
  sources: SourcesPage,
  plan: PlanPage,
  usage: UsagePage,
  toolbox: ToolboxPage,
  notify: NotifyPage,
  chat: ChatPage,
  settings: SettingsPage,
  help: HelpPage,
};

export function Routes({ page, ctx, compat }: { page: Page; ctx: Ctx; compat: boolean }) {
  const PageComponent = routeTable[page as CorePage] ?? OverviewPage;
  return (
    <Suspense fallback={<Loading />}>
      {page === '__gallery' ? (
        <Gallery compat={compat} data={ctx.data} notify={ctx.notify} />
      ) : (
        <PageComponent ctx={ctx} />
      )}
    </Suspense>
  );
}

/** An address that leads nowhere says so, and offers the page to start from. */
export function MissingPage() {
  return (
    <section className="panel">
      <Empty
        title={t('page.missing')}
        action={
          <a className="button" href={routeHash('overview')}>
            {t('page.toOverview')}
          </a>
        }
      />
    </section>
  );
}
