import { useId, useState } from "react";
import { isVerificationPhoneAlias, type AppMapScenarioTestStep } from "@relay/protocol";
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

// Keep drafts in this dialog. Only a validated public alias and the app's
// signed-in confirmation belong in the test, never anything from Messages.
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
  const target = original?.verifyAfter?.target;
  // Retain a custom selector intact instead of silently reducing it to a label.
  const custom = target && Object.keys(target).some((key) => key !== "label");
  const [label, setLabel] = useState(target?.label ?? "");
  const valid = isVerificationPhoneAlias(phone);
  const ready =
    valid &&
    (custom || Boolean(label.trim())) &&
    !busy &&
    (phone !== original?.verificationPhone || (!custom && label.trim() !== target?.label));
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
            {original
              ? "Use a dedicated test phone for this sign-in."
              : "Pause for up to two minutes while a person completes sign-in in the app."}
          </DialogDescription>
        </div>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!ready) return;
            onSave({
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
            });
            onClose();
          }}
        >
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
              Use a public name. Never enter a phone number or verification code.
            </p>
            {phone && !valid ? (
              <p role="alert" className="text-xs text-destructive">
                Start with a lowercase letter. Use lowercase letters, hyphens and up to three digits
                total.
              </p>
            ) : null}
          </div>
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
                maxLength={256}
                aria-describedby={id + "-proof"}
              />
              <p id={id + "-proof"} className="text-xs text-muted-foreground">
                Choose a label that only appears when signed in. Relay checks it after you resume.
              </p>
            </div>
          )}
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
          Edit verification · {binding.verificationPhone}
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
