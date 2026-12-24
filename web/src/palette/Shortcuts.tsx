import { useId } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { fullName, goKeyOf, menuOrder, pageTitles } from '../app/nav';
import { t } from '../i18n';
import { FocusView } from '../layers/Surface';
import { modKey, useKeyShortcuts } from '../shortcuts';
import { saveKeyShortcuts } from '../theme/preferences';
import { Switch } from '../ui';

function Row({ keys, children }: { keys: string[]; children: ReactNode }) {
  return (
    <>
      <dt>{children}</dt>
      <dd>
        {keys.map((key, index) =>
          // "then" between the keys of a sequence, each key in its own cap.
          key === '>' ? (
            <span key={index}>{t('shortcuts.then')}</span>
          ) : (
            <kbd key={index}>{key}</kbd>
          ),
        )}
      </dd>
    </>
  );
}

/** Every keyboard shortcut, and the switch for the ones made of a single plain key. */
export function Shortcuts({ close }: { close: () => void }) {
  const id = useId();
  const enabled = useKeyShortcuts();
  return (
    <FocusView labelledBy={id} close={close} className="shortcuts" initial=".modal-close">
      <button className="icon-button modal-close" aria-label={t('common.close')} onClick={close}>
        <X size={16} />
      </button>
      <header className="modal-header">
        <h2 id={id}>{t('shortcuts.title')}</h2>
      </header>
      <div className="shortcuts-groups">
        <section>
          <h3>{t('shortcuts.general')}</h3>
          <dl>
            <Row keys={[modKey(), 'K']}>{t('shortcuts.palette')}</Row>
            <Row keys={['/']}>{t('shortcuts.search')}</Row>
            <Row keys={['R']}>{t('topbar.refresh')}</Row>
            <Row keys={['[']}>{t('shortcuts.sidebar')}</Row>
            <Row keys={['?']}>{t('shortcuts.help')}</Row>
            <Row keys={['Esc']}>{t('shortcuts.close')}</Row>
          </dl>
        </section>
        <section>
          <h3>{t('shortcuts.lists')}</h3>
          <dl>
            <Row keys={['J']}>{t('shortcuts.next')}</Row>
            <Row keys={['K']}>{t('shortcuts.previous')}</Row>
            <Row keys={['↵']}>{t('shortcuts.open')}</Row>
            <Row keys={[modKey(), '↵']}>{t('shortcuts.openTab', { key: modKey() })}</Row>
          </dl>
        </section>
        <section>
          <h3>{t('shortcuts.go')}</h3>
          <dl>
            {menuOrder.map((page) => {
              const key = goKeyOf(page);
              return (
                key && (
                  <Row key={key} keys={['G', '>', key.toUpperCase()]}>
                    {fullName(page, t(pageTitles[page]))}
                  </Row>
                )
              );
            })}
          </dl>
        </section>
      </div>
      <footer className="modal-footer">
        <Switch checked={enabled} label={t('shortcuts.single')} onChange={saveKeyShortcuts} />
      </footer>
    </FocusView>
  );
}
