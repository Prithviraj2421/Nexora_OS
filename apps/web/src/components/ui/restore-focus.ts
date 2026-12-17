/**
 * Radix Dialog only returns focus to a <Dialog.Trigger>. All our dialogs/drawers are opened by ordinary buttons (controlled `open`),
 * so on close focus fell back to <body> and keyboard users lost their place. We remember the last focused element outside any
 * dialog and hand focus back to it from `onCloseAutoFocus`.
 */
let lastOutside: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', (e) => {
    const t = e.target as HTMLElement | null;
    if (t && t !== document.body && !t.closest('[role="dialog"],[role="alertdialog"]')) lastOutside = t;
  }, true);
}

export function restoreFocusOnClose(e: Event): void {
  e.preventDefault();
  const el = lastOutside;
  if (el && el.isConnected) el.focus({ preventScroll: true });
}
