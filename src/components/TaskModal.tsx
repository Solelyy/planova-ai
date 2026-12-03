import { useState } from "react";
import { TASK_TYPES, type Priority, type Task, type TaskType } from "../types";
import { addTask, daysFromNow, deleteTask, updateTask, validateTask, type TaskInput } from "../services/store";
import { FIXED_TYPES } from "../services/scheduler";
import Button from "./Button";
import Field from "./Field";
import FormError from "./FormError";
import Modal from "./Modal";
import SelectField from "./SelectField";

interface Props {
  task?: Task | null; // edit mode when provided
  defaultType?: TaskType;
  initial?: Partial<TaskInput>; // prefill for new tasks (e.g. from "Can I take this on?")
  onClose: () => void;
}

export default function TaskModal({ task, defaultType = "Assignment", initial, onClose }: Props) {
  const editing = Boolean(task);
  const [form, setForm] = useState({
    title: task?.title ?? initial?.title ?? "",
    type: task?.type ?? initial?.type ?? defaultType,
    deadline: task?.deadline ?? initial?.deadline ?? daysFromNow(1, 17),
    estHours: String(task?.estHours ?? initial?.estHours ?? 2),
    priority: task?.priority ?? initial?.priority ?? ("Medium" as Priority),
    progress: String(task?.progress ?? 0),
    notes: task?.notes ?? initial?.notes ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fixed = FIXED_TYPES.includes(form.type as TaskType);
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));

  const save = () => {
    const input: TaskInput = {
      title: form.title,
      type: form.type as TaskType,
      deadline: form.deadline,
      estHours: Number(form.estHours),
      priority: form.priority as Priority,
      progress: Number(form.progress),
      notes: form.notes.trim() || undefined,
    };
    const problem = validateTask(input);
    if (problem) return setError(problem);
    if (task) updateTask(task.id, input);
    else addTask({ ...input, source: initial?.source ?? "manual", externalId: initial?.externalId });
    onClose();
  };

  return (
    <Modal title={editing ? "Edit task" : "Add a task"} subtitle={editing ? "Update the details or progress." : "Plan the work, then protect time for it."} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div className="form-grid">
          <Field label="Task title" placeholder="e.g. Capstone Chapter 4" value={form.title} onChange={set("title")} required />
          <SelectField label="Type" options={[...TASK_TYPES]} value={form.type} onChange={set("type")} />
          <Field label={fixed ? "Starts" : "Deadline"} type="datetime-local" value={form.deadline} onChange={set("deadline")} required />
          <Field label={fixed ? "Duration (hours)" : "Estimated hours"} type="number" min={0.25} max={200} step={0.25} value={form.estHours} onChange={set("estHours")} />
          <SelectField label="Priority" options={["High", "Medium", "Low"]} value={form.priority} onChange={set("priority")} />
          {fixed
            ? <div className="field"><span>Fixed commitment</span><small className="field-hint fixed-hint">Blocks this time on your calendar. Planova schedules work around it.</small></div>
            : <Field label="Progress %" type="number" min={0} max={100} step={5} value={form.progress} onChange={set("progress")} />}
        </div>
        <label className="field" style={{ marginTop: 13 }}>
          <span>Notes (optional)</span>
          <textarea rows={2} value={form.notes} onChange={(e) => set("notes")(e.target.value)} placeholder="Links, subtasks, reminders…" />
        </label>
        <FormError message={error} />
        <div className="modal-actions">
          {editing && (confirmDelete
            ? <Button variant="danger" icon="trash" className="mr-auto" onClick={() => { deleteTask(task!.id); onClose(); }}>Confirm delete</Button>
            : <Button variant="ghost" icon="trash" className="mr-auto" onClick={() => setConfirmDelete(true)}>Delete</Button>)}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" icon={editing ? "check" : undefined}>{editing ? "Save changes" : "Add task"}</Button>
        </div>
      </form>
    </Modal>
  );
}
