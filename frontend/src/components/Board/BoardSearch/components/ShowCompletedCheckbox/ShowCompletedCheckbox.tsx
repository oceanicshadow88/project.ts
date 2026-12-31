import React from 'react';
import styles from './ShowCompletedCheckbox.module.scss';

interface ShowCompletedCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  dataTestId?: string;
}

export default function ShowCompletedCheckbox(props: ShowCompletedCheckboxProps) {
  const { checked, onChange, label = 'Show completed sprints', dataTestId } = props;
  const inputId = React.useId();

  return (
    <label className={styles.label} htmlFor={inputId} data-testid={dataTestId}>
      <input
        id={inputId}
        type="checkbox"
        className={styles.checkbox}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={styles.text}>{label}</span>
    </label>
  );
}

ShowCompletedCheckbox.defaultProps = {
  label: 'Show completed sprints',
  dataTestId: undefined
};
