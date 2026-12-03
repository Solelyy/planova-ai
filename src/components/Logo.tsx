import Icon from "./Icon";

export default function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="logo">
      <span className="logo-mark">
        <Icon name="sparkles" size={22} />
      </span>
      {!compact && (
        <strong>
          Planova <em>AI</em>
        </strong>
      )}
    </div>
  );
}
