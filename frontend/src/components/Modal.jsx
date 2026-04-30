export default function Modal({ modal, close }) {
  return (
    <div className="modal-backdrop" onClick={close}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{modal.title}</h3>
        <p>{modal.message}</p>
        <div className="actions">
          {modal.type === "confirm" ? (
            <>
              <button onClick={close}>Cancel</button>
              <button
                className="primary"
                onClick={() => { close(); modal.onConfirm?.(); }}
              >{modal.confirmLabel || "Confirm"}</button>
            </>
          ) : (
            <button className="primary" onClick={close}>OK</button>
          )}
        </div>
      </div>
    </div>
  );
}
