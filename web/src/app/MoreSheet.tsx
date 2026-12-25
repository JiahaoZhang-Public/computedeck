import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { Sheet } from '../layers/Surface';
import { t } from '../i18n';

/** A phone's way to everything that is not a tab: it rises from the button that opens it. */
export function MoreSheet({ children, close }: { children: ReactNode; close: () => void }) {
  return (
    <Sheet
      labelledBy="more-title"
      className="drawer more-sheet"
      close={close}
      returnFocus={() => document.querySelector<HTMLElement>('.tabbar button')}
    >
      <header className="drawer-header" style={{ alignItems: 'center' }}>
        <h2 id="more-title">{t('nav.more')}</h2>
        <button className="icon-button" aria-label={t('common.close')} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="drawer-body">{children}</div>
    </Sheet>
  );
}
