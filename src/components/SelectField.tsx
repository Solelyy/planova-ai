interface Option {
  value: string;
  label: string;
}

interface Props {
  label?: string;
  options: (string | Option)[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
}

export default function SelectField({ label, options, value, defaultValue, onChange }: Props) {
  return (
    <label className="field">
      {label && <span>{label}</span>}
      <select value={value} defaultValue={defaultValue} onChange={onChange ? (e) => onChange(e.target.value) : undefined}>
        {options.map((option) => {
          const o = typeof option === "string" ? { value: option, label: option } : option;
          return (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          );
        })}
      </select>
    </label>
  );
}
