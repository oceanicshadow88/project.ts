import React, { useContext, useState } from 'react';
import { ModalContext } from '../../../../../context/ModalProvider';
import Modal from '../../../../../lib/Modal/Modal';
import DefaultModalHeader from '../../../../../lib/Modal/ModalHeader/DefaultModalHeader/DefaultModalHeader';
import DefaultModalBody from '../../../../../lib/Modal/ModalBody/DefaultModalHeader/DefaultModalBody';
import ButtonV2 from '../../../../../lib/FormV2/ButtonV2/ButtonV2';
import Dropdown from '../../../../../lib/FormV3/Dropdown/Dropdown';
import styles from './DeleteBoardColumnModal.module.scss';

interface IDeleteBoardColumnModalProps {
  statusName: string;
  replacementOptions: { label: string; value: string }[];
  onDelete: (replacementStatusId: string) => Promise<void>;
}

export default function DeleteBoardColumnModal({
  statusName,
  replacementOptions,
  onDelete
}: Readonly<IDeleteBoardColumnModalProps>) {
  const { closeModal } = useContext(ModalContext);
  const [loading, setLoading] = useState(false);
  const [replacementStatusId, setReplacementStatusId] = useState(
    replacementOptions[0]?.value || ''
  );
  const [error, setError] = useState('');

  const handleClose = () => {
    if (!loading) closeModal('delete-board-column');
  };

  const handleDelete = () => {
    if (loading) return;
    setLoading(true);
    setError('');
    onDelete(replacementStatusId)
      .then(() => closeModal('delete-board-column'))
      .catch(() => {
        setLoading(false);
        setError('Failed to delete column. Please try again.');
      });
  };

  return (
    <Modal classesName={styles.modal}>
      <DefaultModalHeader title="Delete column" onClickClose={handleClose} />
      <DefaultModalBody defaultPadding={false} classesName={styles.body}>
        <p className={styles.message}>Tickets in &quot;{statusName}&quot; will be moved to:</p>
        <Dropdown
          label="Move tickets to"
          name="replacementStatus"
          dataTestId="delete-column-replacement"
          options={replacementOptions}
          value={replacementStatusId}
          onValueChanged={(e) => setReplacementStatusId(e.target.value ?? '')}
        />
        {error && <p className={styles.error}>{error}</p>}
        <div className={styles.btnContainer}>
          <ButtonV2
            text="Cancel"
            customStyles={styles.cancelButton}
            onClick={handleClose}
            disabled={loading}
          />
          <ButtonV2
            text={loading ? 'Deleting…' : 'Delete'}
            danger
            customStyles={styles.deleteButton}
            onClick={handleDelete}
            disabled={loading}
          />
        </div>
      </DefaultModalBody>
    </Modal>
  );
}
