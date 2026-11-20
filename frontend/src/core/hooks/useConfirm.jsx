import { useCallback, useRef, useState } from 'react';
import ConfirmDialog from '../../shared/components/ConfirmDialog';

/**
 * A promise-based confirm box that looks like the rest of the app, in place of
 * the browser's window.confirm (which can't be styled, reads badly on phones
 * and blocks the page).
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   if (!(await confirm({ title: 'Delete it?', message: '…', confirmText: 'Delete', variant: 'danger' }))) return;
 *   …
 *   return <>{…}{confirmDialog}</>;
 */
export const useConfirm = () => {
  const [options, setOptions] = useState(null);
  const resolver = useRef(null);

  const confirm = useCallback((opts) => new Promise((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    setOptions(opts);
  }), []);

  const finish = (answer) => {
    resolver.current?.(answer);
    resolver.current = null;
    setOptions(null);
  };

  const dialog = (
    <ConfirmDialog
      isOpen={Boolean(options)}
      onClose={() => finish(false)}
      onConfirm={() => finish(true)}
      title={options?.title}
      message={options?.message}
      confirmText={options?.confirmText || 'Confirm'}
      cancelText={options?.cancelText || 'Cancel'}
      variant={options?.variant || 'warning'}
    />
  );

  return [confirm, dialog];
};

export default useConfirm;
