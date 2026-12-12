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
    <Field className="-ml-2.5 w-auto min-w-0 shrink flex-row items-center gap-2">
      <FieldLabel className="sr-only" htmlFor="review-test-name">
        Test name
      </FieldLabel>
      <Input
        variant="title"
        id="review-test-name"
        // Reads as the page's heading; the field chrome appears on hover and focus.
        className="h-8 w-auto max-w-xl min-w-40 field-sizing-content"
        value={testName}
        disabled={disabled}
        onChange={(event) => nameDraft.changeName(event.currentTarget.value)}
        placeholder="Name this test"
        maxLength={160}
        autoComplete="off"
        spellCheck
        required
      />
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
