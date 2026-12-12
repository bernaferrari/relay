import { Pencil } from "lucide-react";
import { Field, FieldDescription, FieldLabel } from "@relay/ui-react/components/field";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import type { useRecordingNameDraft } from "../data/use-recording-name-draft";

export function RecordingNameField({
  nameDraft,
  disabled,
}: {
  nameDraft: ReturnType<typeof useRecordingNameDraft>;
  disabled: boolean;
}) {
  const { testName, nameSaveError, nameSaveState } = nameDraft;
  return (
    <Field orientation="horizontal" className="-ml-2.5 w-auto min-w-0 shrink gap-1">
      <Input
        variant="title"
        id="review-test-name"
        // Reads as the page's heading; the field chrome appears on hover and focus.
        className="h-8 w-auto max-w-xl min-w-20 field-sizing-content"
        title={testName}
        value={testName}
        disabled={disabled}
        onChange={(event) => nameDraft.changeName(event.currentTarget.value)}
        placeholder="Name this test"
        maxLength={160}
        autoComplete="off"
        spellCheck
        required
      />
      <FieldLabel
        className="h-8 min-w-6 shrink-0 cursor-text items-center text-muted-foreground"
        htmlFor="review-test-name"
        title="Edit test name"
      >
        <Pencil aria-hidden="true" className="size-3.5" />
        <span className="sr-only">Test name</span>
      </FieldLabel>
      {nameSaveError ? <FieldDescription>{nameSaveError}</FieldDescription> : null}
      {nameDraft.canRetryNameSave ? (
        <Button
          variant="outline"
          size="sm"
          disabled={nameSaveState === "saving"}
          onClick={nameDraft.retryNameSave}
        >
          Retry saving name
        </Button>
      ) : null}
    </Field>
  );
}
