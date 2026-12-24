import { t } from '../i18n';
import { Panel } from '../ui';
import { StatusLabel, StatusShape } from './Status';
import { shapes } from './shapes';
import type { StatusKind } from './shapes';
import { Time } from './Time';

const kinds = Object.keys(shapes) as StatusKind[];
export function DisplayGallery({ at }: { at?: string | null }) {
  return (
    <>
      <Panel title={t('gallery.shapes')}>
        <div className="shape-gallery">
          {['normal', 'grayscale'].map((mode) => (
            <div
              className={`shape-samples ${mode}`}
              style={{ filter: mode === 'grayscale' ? 'grayscale(1)' : undefined }}
              key={mode}
            >
              {mode === 'grayscale' && <h3 className="meta">{t('gallery.grayscale')}</h3>}
              {[8, 10, 12, 16].map((size) => (
                <div className="toolbar" key={size} data-size={size}>
                  <span>{size}</span>
                  {kinds.map((kind) => (
                    <span key={kind} className="nowrap" data-kind={kind}>
                      <StatusShape kind={kind} size={size} /> {t(`display.status.${kind}`)}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="toolbar">
          {kinds.map((kind) => (
            <StatusLabel kind={kind} key={kind} />
          ))}
        </div>
      </Panel>
      {at && (
        <Panel title={t('gallery.display')}>
          <div className="toolbar">
            <Time value={at} />
          </div>
        </Panel>
      )}
    </>
  );
}
