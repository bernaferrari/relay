import { useId, useState } from "react";
import {
  isLabSms,
  isLabSmsLabel,
  isVerificationPhoneAlias,
  validPhoneCheckpoint,
  type AppMapScenarioTestStep,
} from "@relay/protocol";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@relay/ui-react/components/dialog";
import { Input } from "@relay/ui-react/components/input";
import { Smartphone } from "lucide-react";

export type PhonePause = Extract<
  Extract<AppMapScenarioTestStep, { kind: "manual" }>["binding"],
  { status: "resolved" }
>;

// Keep drafts local. The test stores only a public alias and app controls.
export function VerificationPhoneDialog({
  original,
  busy,
  onClose,
  onSave,
}: {
  original?: PhonePause;
  busy: boolean;
  onClose(): void;
  onSave(binding: PhonePause): void;
}) {
  const id = useId();
  const [phone, setPhone] = useState(original?.verificationPhone ?? "");
  const [automatic, setAutomatic] = useState(Boolean(original?.labSms));
  const [field, setField] = useState(original?.labSms?.fieldLabel ?? "");
  const [submit, setSubmit] = useState(original?.labSms?.submitLabel ?? "");
  const target = original?.verifyAfter?.target;
  // Retain a custom selector intact instead of silently reducing it to a label.
  const custom = target && Object.keys(target).some((key) => key !== "label");
  const [label, setLabel] = useState(target?.label ?? "");
  const valid = isVerificationPhoneAlias(phone);
  const binding: PhonePause = {
    status: "resolved",
    kind: "pause",
    reason: "verification",
    message: "Check the SMS for this sign-in.",
    resumeLabel: "Continue test",
    timeoutMs: 120_000,
    ...original,
    verificationPhone: phone,
    verifyAfter: {
      ...original?.verifyAfter,
      condition: "visible",
      target: custom ? target : { label: label.trim() },
    },
  };
  if (automatic) {
    binding.labSms = {
      fieldLabel: field.trim(),
      ...(submit ? { submitLabel: submit.trim() } : {}),
    };
  } else {
    delete binding.labSms;
  }
  const changed =
    phone !== original?.verificationPhone ||
    (!custom && label.trim() !== target?.label) ||
    binding.labSms?.fieldLabel !== original?.labSms?.fieldLabel ||
    binding.labSms?.submitLabel !== original?.labSms?.submitLabel;
  const validBinding = validPhoneCheckpoint(binding);
  const fieldInvalid = Boolean(field) && !isLabSmsLabel(field.trim());
  const submitInvalid = Boolean(submit) && !isLabSmsLabel(submit.trim());
  const duplicate =
    Boolean(field && submit) && !fieldInvalid && !submitInvalid && !isLabSms(binding.labSms);
  const proofInvalid =
    automatic && valid && (custom || Boolean(label)) && isLabSms(binding.labSms) && !validBinding;
  const ready = changed && !busy && validBinding;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] gap-4 overflow-y-auto p-5 sm:max-w-md">
        <div className="grid gap-1.5 pr-6">
          <DialogTitle>Phone verification</DialogTitle>
          <DialogDescription>
            Choose how to complete sign-in with a dedicated test phone.
          </DialogDescription>
        </div>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!ready) return;
            onSave(binding);
            onClose();
          }}
        >
          <div className="grid gap-2">
            <div
              role="group"
              aria-label="Verification method"
              className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/40 p-1"
            >
              {["Operator", "Automatic"].map((name) => (
                <Button
                  key={name}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={automatic === (name === "Automatic")}
                  onClick={() => setAutomatic(name === "Automatic")}
                >
                  {name}
                </Button>
              ))}
            </div>
            <p className="text-sm text-muted-foreground">
              {automatic
                ? "Requires a self-hosted lab configured for synthetic SMS and a staging app built to use it. If verification fails, start a new run to retry."
                : original
                  ? "Relay pauses until the operator completes sign-in and resumes the test."
                  : "Pause for up to two minutes while a person completes sign-in in the app."}
            </p>
          </div>
          <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor={id + "-alias"}>
              Test phone alias
            </label>
            <Input
              id={id + "-alias"}
              value={phone}
              onChange={(event) => setPhone(event.currentTarget.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="lab-west"
              required
              maxLength={48}
              aria-invalid={Boolean(phone) && !valid}
              aria-describedby={id + "-hint"}
            />
            <p id={id + "-hint"} className="text-xs text-muted-foreground">
              Use public labels only. Never enter a phone number, account or code.
            </p>
            {phone && !valid ? (
              <p role="alert" className="text-xs text-destructive">
                Start with a lowercase letter. Use lowercase letters, hyphens and up to three digits
                total.
              </p>
            ) : null}
          </div>
          {automatic ? (
            <div className="grid gap-1.5">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm font-medium">
                  Code field label
                  <Input
                    value={field}
                    onChange={(event) => setField(event.currentTarget.value)}
                    autoComplete="off"
                    placeholder="Verification code"
                    required
                    aria-invalid={fieldInvalid || duplicate}
                    aria-describedby={id + "-controls"}
                  />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">
                  Submit button label
                  <Input
                    value={submit}
                    onChange={(event) => setSubmit(event.currentTarget.value)}
                    autoComplete="off"
                    placeholder="Verify"
                    aria-invalid={submitInvalid || duplicate}
                    aria-describedby={id + "-controls"}
                  />
                </label>
              </div>
              <p id={id + "-controls"} className="text-xs text-muted-foreground">
                Match the app’s labels exactly. Leave the button blank if the app submits
                automatically.
              </p>
              {fieldInvalid || submitInvalid || duplicate ? (
                <p role="alert" className="text-xs text-destructive">
                  {duplicate
                    ? "Use different labels for the field and button."
                    : "Use a static app label with at least one letter and up to 128 characters. Use up to three digits. Omit codes and variables."}
                </p>
              ) : null}
            </div>
          ) : null}
          {custom ? (
            <p className="text-sm text-muted-foreground">
              Relay will keep the existing check for a successful sign-in.
            </p>
          ) : (
            <div className="grid gap-1.5">
              <label className="text-sm font-medium" htmlFor={id + "-label"}>
                Visible after sign-in
              </label>
              <Input
                id={id + "-label"}
                value={label}
                onChange={(event) => setLabel(event.currentTarget.value)}
                autoComplete="off"
                placeholder="My account"
                required
                maxLength={automatic ? undefined : 256}
                aria-invalid={proofInvalid}
                aria-describedby={id + "-proof"}
              />
              <p id={id + "-proof"} className="text-xs text-muted-foreground">
                Choose a label that only appears when signed in.
                {automatic ? "" : " Relay checks it after you resume."}
              </p>
            </div>
          )}
          {proofInvalid ? (
            <p role="alert" className="text-xs text-destructive">
              Use a different, fixed sign-in check with a public label of up to 128 characters.
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready}>
              {original ? "Save verification" : "Add verification"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function VerificationPhoneEditor({
  binding,
  busy,
  onSave,
}: {
  binding: PhonePause;
  busy: boolean;
  onSave(binding: PhonePause): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-auto min-h-9 justify-start whitespace-normal"
        disabled={busy}
        onClick={() => setOpen(true)}
      >
        <Smartphone aria-hidden="true" />
        <span className="min-w-0 text-left wrap-anywhere">
          {binding.labSms ? "Edit automatic SMS" : "Edit verification"} ·{" "}
          {binding.verificationPhone}
        </span>
      </Button>
      {open && (
        <VerificationPhoneDialog
          original={binding}
          busy={busy}
          onClose={() => setOpen(false)}
          onSave={onSave}
        />
      )}
    </>
  );
}
