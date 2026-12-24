import { besideMedia, phoneMedia } from '../breakpoints';
import { useLayoutEffect, useState } from 'react';
import type { KeyboardEventHandler, ReactNode, Ref } from 'react';
import { useLayer, useMedia, fieldKey, captureOpener } from './stack';
import { useSheetDrag } from './useSheetDrag';

type Props = {
  children: ReactNode;
  labelledBy: string;
  close: () => void;
  className?: string;
  initial?: string;
  returnFocusId?: string;
  returnFocus?: () => HTMLElement | null;
  opener?: HTMLElement | null;
};
export function Sheet({
  children,
  labelledBy,
  close,
  className = '',
  initial,
  returnFocusId,
  returnFocus,
  opener,
  dismissOutside = true,
  onKeyDown,
}: Props & { dismissOutside?: boolean; onKeyDown?: KeyboardEventHandler }) {
  const ref = useLayer({
    modal: true,
    close,
    outside: dismissOutside,
    initial,
    returnFocusId,
    returnFocus,
    anchor: opener,
  });
  useSheetDrag(ref, close, dismissOutside);
  const phone = useMedia(phoneMedia);
  useLayoutEffect(() => {
    const node = ref.current!;
    // Lazy forms and translated, wrapping action bars can change height after opening.
    const stuck = '.modal-header, .modal-footer, .drawer-actions';
    const tallest = (selector: string) =>
      Math.max(
        0,
        ...[...node.querySelectorAll<HTMLElement>(selector)]
          .filter((bar) => bar.closest('dialog') === node)
          .map((bar) => bar.getBoundingClientRect().height),
      );
    const measure = () => {
      node.style.scrollPaddingBottom = `${tallest('.modal-footer, .drawer-actions') + 8}px`;
      // Where a dialog has a header that stays, a field scrolled to is not left behind it, nor
      // is the name above the field.
      const head = tallest('.modal-header');
      if (head) node.style.scrollPaddingTop = `${head + 40}px`;
    };
    const resize = new ResizeObserver(measure);
    const observe = () => {
      resize.disconnect();
      resize.observe(node);
      node.querySelectorAll(stuck).forEach((bar) => resize.observe(bar));
      measure();
    };
    const content = new MutationObserver(observe);
    content.observe(node, { childList: true, subtree: true });
    observe();
    return () => {
      content.disconnect();
      resize.disconnect();
    };
  }, [ref]);
  return (
    <dialog
      ref={ref as Ref<HTMLDialogElement>}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      tabIndex={-1}
      className={`layer-sheet ${className}`}
      onKeyDown={onKeyDown}
    >
      {/* What closes on a tap outside is a sheet on a phone, and can be pulled down there. */}
      {dismissOutside && phone && <div className="sheet-grabber" aria-hidden="true" />}
      {children}
    </dialog>
  );
}
export function FocusView(props: Props) {
  return (
    <Sheet
      {...props}
      className={`modal focus-view ${props.className ?? ''}`}
      dismissOutside={false}
    />
  );
}
export function ContextPanel({
  onStep,
  ...props
}: Props & { onStep?: (direction: number, from: Element) => void }) {
  const wide = useMedia(besideMedia);
  const [opener] = useState(captureOpener);
  const onKeyDown: KeyboardEventHandler = (event) => {
    if (!onStep || fieldKey(event.nativeEvent) || event.shiftKey || !['j', 'k'].includes(event.key))
      return;
    const target = event.target as Element;
    // A question asked over the pane keeps its keys.
    const dialog = target.closest('dialog');
    if (dialog && dialog !== event.currentTarget) return;
    event.preventDefault();
    onStep(event.key === 'j' ? 1 : -1, target);
  };
  return wide ? (
    <Beside {...props} opener={opener} onKeyDown={onKeyDown} />
  ) : (
    <Sheet
      {...props}
      opener={opener}
      className={`drawer ${props.className ?? ''}`}
      onKeyDown={onKeyDown}
    />
  );
}
function Beside({
  children,
  labelledBy,
  close,
  className = '',
  returnFocusId,
  returnFocus,
  opener,
  onKeyDown,
}: Props & { onKeyDown: KeyboardEventHandler }) {
  const ref = useLayer({ modal: false, close, returnFocusId, returnFocus, anchor: opener });
  return (
    <aside
      className={`drawer context-panel ${className}`}
      ref={ref}
      aria-labelledby={labelledBy}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      {children}
    </aside>
  );
}
