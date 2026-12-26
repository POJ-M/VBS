import React, { useLayoutEffect, useRef } from 'react';

// The browser manages modal focus, background inertness and focus restoration.
export default function DialogSurface({ label, onClose, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} aria-label={label} className="modal-overlay dialog-surface"
      onCancel={event => { event.preventDefault(); onClose?.(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose?.(); }}>
      {children}
    </dialog>
  );
}
