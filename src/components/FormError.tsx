import Icon from "./Icon";

export default function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="form-error" role="alert">
      <Icon name="warning" size={16} />
      <span>{message}</span>
    </div>
  );
}
