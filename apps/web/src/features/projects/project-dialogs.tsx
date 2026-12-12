import { Button, Dialog, InlineError, Input, Label, Textarea } from "@marble-studio/ui";
import {
  ProjectCreateSchema,
  ProjectUpdateSchema,
  type ProjectCreate,
} from "@marble-studio/shared-types";
import { useEffect, useId, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import type { ProjectSummary } from "@/lib/types";

function issueMap(issues: Array<{ path: PropertyKey[]; message: string }>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path[0];
    if (typeof key === "string" && !result[key]) {
      result[key] = issue.message;
    }
  }
  return result;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed";
}

export function CreateProjectDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const formId = useId();
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setDescription("");
      setFieldErrors({});
      setSubmitError(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);

    const parsed = ProjectCreateSchema.safeParse({ name, description });
    if (!parsed.success) {
      setFieldErrors(issueMap(parsed.error.issues));
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const input: ProjectCreate = parsed.data;
      await api.projects.create(input);
      onOpenChange(false);
      onCreated();
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create project"
      description="Projects group races, tracks, thumbnails and renders."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={submitting}>
            {submitting ? "Creating…" : "Create project"}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div className="space-y-2">
          <Label htmlFor={nameId}>Project name</Label>
          <Input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="World Championship 2026"
            aria-invalid={Boolean(fieldErrors.name)}
          />
          {fieldErrors.name ? <InlineError>{fieldErrors.name}</InlineError> : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor={descriptionId}>Description (optional)</Label>
          <Textarea
            id={descriptionId}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What this project is for"
            aria-invalid={Boolean(fieldErrors.description)}
          />
          {fieldErrors.description ? <InlineError>{fieldErrors.description}</InlineError> : null}
        </div>
        {submitError ? <InlineError>{submitError}</InlineError> : null}
      </form>
    </Dialog>
  );
}

export function RenameProjectDialog({
  project,
  open,
  onOpenChange,
  onUpdated,
}: {
  project: ProjectSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdated: () => void;
}) {
  const formId = useId();
  const nameId = useId();
  const descriptionId = useId();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open && project) {
      setName(project.name);
      setDescription(project.description);
      setFieldErrors({});
      setSubmitError(null);
      setSubmitting(false);
    }
  }, [open, project]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!project) {
      return;
    }
    setSubmitError(null);

    const parsed = ProjectUpdateSchema.safeParse({ name, description });
    if (!parsed.success) {
      setFieldErrors(issueMap(parsed.error.issues));
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      await api.projects.update(project.id, parsed.data);
      onOpenChange(false);
      onUpdated();
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Rename project"
      description="Changes are saved to the database immediately."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={submitting}>
            {submitting ? "Saving…" : "Save changes"}
          </Button>
        </>
      }
    >
      <form id={formId} className="space-y-4" onSubmit={handleSubmit} noValidate>
        <div className="space-y-2">
          <Label htmlFor={nameId}>Project name</Label>
          <Input
            id={nameId}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(fieldErrors.name)}
          />
          {fieldErrors.name ? <InlineError>{fieldErrors.name}</InlineError> : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor={descriptionId}>Description</Label>
          <Textarea
            id={descriptionId}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-invalid={Boolean(fieldErrors.description)}
          />
          {fieldErrors.description ? <InlineError>{fieldErrors.description}</InlineError> : null}
        </div>
        {submitError ? <InlineError>{submitError}</InlineError> : null}
      </form>
    </Dialog>
  );
}

export function DeleteProjectDialog({
  project,
  open,
  onOpenChange,
  onDeleted,
}: {
  project: ProjectSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
}) {
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setSubmitError(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleDelete = async () => {
    if (!project) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await api.projects.remove(project.id);
      onOpenChange(false);
      onDeleted();
    } catch (error) {
      setSubmitError(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Delete project"
      description={
        project
          ? `Delete “${project.name}”? Races, tracks and thumbnails are removed with it. This cannot be undone.`
          : undefined
      }
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleDelete} disabled={submitting}>
            {submitting ? "Deleting…" : "Delete project"}
          </Button>
        </>
      }
    >
      {submitError ? <InlineError>{submitError}</InlineError> : null}
    </Dialog>
  );
}
