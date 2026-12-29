export function ClockField({
  label,
  value,
  onChange,
  step = 0.001,
}: {
  label: string;
  value: number | null;
  onChange: (value: number) => void;
  step?: number;
}) {
  return (
    <label>
      {label}{' '}
      <input
        type="number"
        min="0"
        step={step}
        value={value === null ? '' : value / 1_000_000}
        onChange={(event) => onChange(Math.round(Math.max(0, Number(event.target.value)) * 1_000_000))}
      />
    </label>
  );
}
