import { createContext, useCallback, useContext, useRef, useState } from 'react';
import Modal from '../components/common/Modal.jsx';

const ConfirmContext = createContext(null);

export function ConfirmProvider({ children }) {
  const [state, setState] = useState(null);
  const resolverRef = useRef(null);

  const confirm = useCallback((message, title = 'تأیید عملیات') => {
    // A second confirm() while one is open must not strand the first caller's
    // promise — answer it "no" before replacing it.
    resolverRef.current?.(false);
    setState({ message, title });
    return new Promise((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const respond = (result) => {
    resolverRef.current?.(result);
    setState(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {state && (
        <Modal
          title={state.title}
          onClose={() => respond(false)}
          width={380}
          footer={
            <>
              <button className="dc-btn" onClick={() => respond(false)}>انصراف</button>
              <button className="dc-btn dc-btn--danger" onClick={() => respond(true)}>تأیید</button>
            </>
          }
        >
          <p style={{ margin: 0 }}>{state.message}</p>
        </Modal>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used within ConfirmProvider');
  return ctx;
}
