import type { ChangeEvent } from "react";

interface Props {
  label?: string;
  type?: string;
  placeholder?: string;
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number | string;
  autoComplete?: string;
  hint?: string;
}

export default function Field({ label, onChange, hint, ...input }: Props) {
  return (
    <label className="field">
      {label && <span>{label}</span>}
      <input {...input} onChange={onChange ? (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value) : undefined} />
      {hint && <small className="field-hint">{hint}</small>}
    </label>
  );
}
