import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { Button } from "@relay/ui-react/components/button";
import { Field, FieldError, FieldLabel } from "@relay/ui-react/components/field";
import { Input } from "@relay/ui-react/components/input";
import { FolderCode, FolderOpen, Monitor } from "lucide-react";
import { macTestSchema, requiresPointer, type MacTest } from "@relay/protocol";
import { ControlFields, GroupScope } from "./desktop-step-editor";
import { createE2EProjectService } from "../data/e2e-project-service";
import { useDesktopRecording, RecordingPanel, ReplayPreview } from "./desktop-recording";

export function NewTestDesktop({ onBusy }: { onBusy(busy: boolean): void }) {
  const { platform, queryClient } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [existing, setExisting] = useState(false);
  const [app, setApp] = useState("");
  const [target, setTarget] = useState<Pick<MacTest, "role" | "label">>({
    role: "button",
    label: "",
  });
  const [scope, setScope] = useState("");
  const [title, setTitle] = useState("");
  const [append, setAppend] = useState(false);
  const [another, setAnother] = useState(false);
  const [saved, setSaved] = useState<{ id: string; name: string }>();
  const [suite, setSuite] = useState("");
  const [folder, setFolder] = useState("");
  const [project, setProject] = useState("");
  const path = (existing ? project : append ? suite : folder).trim();
  const capture = useDesktopRecording(platform.desktopRecorder);
  const recorded = capture.steps.length > 0;
  const pointer = requiresPointer(capture.steps);
  function selectApp(value: string) {
    setApp(value);
    capture.resetProfile();
  }
  const [pickerError, setPickerError] = useState("");
  const picker = (kind: "app" | "parent" | "project") => {
    const recorder = platform.desktopRecorder;
    if (!recorder) return null;
    const name =
      kind === "app"
        ? "Choose app"
        : kind === "parent"
          ? "Choose parent folder"
          : "Choose project folder";
    return (
      <Button
        type="button"
        variant="outline"
        size="icon"
        title={name}
        aria-label={name}
        disabled={capture.active || add.isPending || (kind === "app" && recorded)}
        onClick={async () => {
          setPickerError("");
          try {
            const selected = await recorder.choosePath(kind);
            if (!selected) return;
            if (kind === "app") selectApp(selected);
            else if (kind === "project") (existing ? setProject : setSuite)(selected);
            else {
              const name = folder.trim().split("/").pop() || "desktop-tests";
              setFolder(selected.replace(/\/$/, "") + "/" + name);
            }
          } catch {
            setPickerError("Could not open the picker. Enter the path directly or try again.");
          }
        }}
      >
        <FolderOpen />
      </Button>
    );
  };
  useEffect(() => {
    onBusy(capture.active);
  }, [capture.active, onBusy]);
  const draft = {
    app,
    ...target,
    ...(scope.trim() ? { scope } : {}),
    ...(title.trim() ? { title } : {}),
    ...(append ? { append: true } : {}),
    ...(capture.isolated ? { isolatedProfile: true } : {}),
    ...(recorded ? { steps: capture.steps } : {}),
    ...(pointer && capture.physical ? { physicalInput: true } : {}),
  };
  const details = macTestSchema.safeParse(draft);
  const ready = !capture.active && path.startsWith("/") && (existing || details.success);
  const add = useMutation({
    mutationFn: () =>
      createE2EProjectService(platform).open(
        path,
        existing ? undefined : macTestSchema.parse(draft),
      ),
    retry: false,
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    onSuccess: async ({ project }) => {
      await queryClient.invalidateQueries({ queryKey: ["e2e-projects"] });
      if (!existing && recorded && another) {
        setSaved({ id: project.id, name: project.name });
        setSuite(path);
        setAppend(true);
        setFolder("");
        setScope("");
        setTitle("");
        setTarget({ role: "button", label: "" });
        capture.clearSteps();
        requestAnimationFrame(() => document.getElementById("desktop-app")?.focus());
        return;
      }
      await navigate({ to: "/tests", search: { e2eProject: project.id } });
    },
  });
  const disabled = add.isPending || capture.active;
  const review = recorded && !capture.active && !existing;
  const saveHint =
    !review || ready
      ? undefined
      : capture.issues.some(Boolean)
        ? "Finish reviewing the marked steps."
        : !target.label.trim()
          ? "Enter the control to check when the test finishes."
          : !path.startsWith("/")
            ? "Choose a project folder."
            : pointer && !capture.physical
              ? "Review physical input or remove the coordinate clicks and drags."
              : undefined;
  return (
    <div className="@container/desktop min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8 sm:px-6 sm:pt-8 lg:pt-10">
      <form
        aria-label="Desktop test"
        className={`mx-auto grid max-w-xl grid-cols-1 items-start gap-4 ${review ? "@4xl/desktop:max-w-5xl @4xl/desktop:grid-cols-[minmax(0,1fr)_22rem] @4xl/desktop:gap-x-8" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          if (!append && !existing && ready && !add.isPending) add.mutate();
        }}
      >
        <div className="col-span-full grid gap-1">
          <h2 className="text-2xl font-semibold tracking-tight">
            {existing
              ? "Open a desktop project"
              : review
                ? "Review your recording"
                : "Test a desktop app"}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {existing
              ? "Import a trusted E2E project for macOS. Review its tests before running them."
              : review
                ? "Replay performs real actions in the selected app. Check each step before you run the test."
                : platform.desktopRecorder
                  ? "Record a workflow or check what appears when an app opens."
                  : "Choose a Mac app and a control to check when it opens."}
          </p>
        </div>
        {!existing ? (
          <div className="grid min-w-0 grid-cols-1 gap-4">
            {saved && !recorded && !capture.active ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span className="min-w-0 wrap-anywhere">
                  Saved to {saved.name}. Ready for the next test.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => void navigate({ to: "/tests", search: { e2eProject: saved.id } })}
                >
                  View project
                </Button>
              </div>
            ) : null}
            <Field>
              <FieldLabel htmlFor="desktop-app">App bundle ID or .app path</FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id="desktop-app"
                  placeholder="com.example.app"
                  value={app}
                  disabled={disabled}
                  readOnly={recorded}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => selectApp(event.currentTarget.value)}
                />
                {picker("app")}
              </div>
              {app.trim() && details.error?.issues.some((issue) => issue.path[0] === "app") ? (
                <FieldError>Enter a bundle ID or an absolute .app path.</FieldError>
              ) : null}
            </Field>
            {platform.desktopRecorder ? (
              <RecordingPanel capture={capture} app={app} disabled={add.isPending} />
            ) : null}
            {review && details.success ? <ReplayPreview test={details.data} /> : null}
          </div>
        ) : null}
        <div className="grid min-w-0 grid-cols-1 gap-4">
          {!existing ? (
            <>
              <section className="grid min-w-0 grid-cols-1 gap-2" aria-label="Expected result">
                <h3 className="text-sm font-semibold">Expected result</h3>
                <ControlFields target={target} change={setTarget} disabled={disabled} />
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer py-1 font-medium wrap-anywhere">
                    {scope.trim() ? "Within group “" + scope + "”" : "Limit the check to a group"}
                  </summary>
                  <div className="mt-2 text-foreground">
                    <GroupScope scope={scope} change={setScope} disabled={disabled} />
                  </div>
                </details>
              </section>
              <details
                key={review ? "review" : "setup"}
                open={review || capture.isolated || undefined}
                className="min-w-0"
              >
                <summary className="cursor-pointer text-sm font-medium">
                  Test name and replay settings
                </summary>
                <div className="mt-3 grid min-w-0 gap-3">
                  <section className="grid min-w-0 grid-cols-1 gap-2">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <input
                        type="checkbox"
                        checked={capture.isolated}
                        disabled={disabled}
                        onChange={(e) => capture.setIsolated(e.currentTarget.checked)}
                      />
                      Use a temporary Chromium profile
                    </label>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {capture.isolated
                        ? "For Chromium apps such as Electron. E2E reads embedded controls and can bring the app forward. You may need to sign in again."
                        : "For Electron apps, turn this on to check embedded web content."}
                    </p>
                  </section>
                  <Field className="gap-1.5">
                    <FieldLabel htmlFor="desktop-title">Test name (optional)</FieldLabel>
                    <Input
                      id="desktop-title"
                      autoComplete="off"
                      maxLength={100}
                      value={title}
                      placeholder="Use the expected result"
                      disabled={disabled}
                      onChange={(event) => setTitle(event.currentTarget.value)}
                    />
                  </Field>
                </div>
              </details>
              <div
                className="flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg border bg-muted/40 p-0.5"
                role="group"
                aria-label="Save test to"
              >
                {[false, true].map((value) => (
                  <Button
                    key={String(value)}
                    type="button"
                    size="sm"
                    variant={value === append ? "secondary" : "ghost"}
                    disabled={disabled}
                    aria-pressed={append === value}
                    onClick={() => {
                      setPickerError("");
                      add.reset();
                      setAppend(value);
                    }}
                  >
                    {value ? "Add to project" : "New project"}
                  </Button>
                ))}
              </div>
            </>
          ) : null}
          <Field className="gap-1.5">
            <FieldLabel htmlFor="desktop-folder">
              {existing
                ? "Project folder"
                : append
                  ? "Existing project folder"
                  : "New project folder"}
            </FieldLabel>
            <div className="flex items-center gap-2">
              <Input
                id="desktop-folder"
                value={existing ? project : append ? suite : folder}
                placeholder="/absolute/path/to/desktop-tests"
                autoComplete="off"
                spellCheck={false}
                disabled={disabled}
                onChange={(event) =>
                  (existing ? setProject : append ? setSuite : setFolder)(event.currentTarget.value)
                }
              />
              {picker(existing || append ? "project" : "parent")}
            </div>
            {path && !path.startsWith("/") ? (
              <FieldError>Enter an absolute folder path.</FieldError>
            ) : null}
            <p className="text-xs leading-relaxed text-muted-foreground">
              {existing
                ? "Opening a project runs its configuration and test files on this computer. They can control your apps and devices."
                : append
                  ? pointer
                    ? "Choose a trusted Relay project for this app and profile that already allows physical input. Opening it runs project code."
                    : "Choose a trusted Relay project with the same app and profile. Opening it runs project code."
                  : "Choose a new folder. Replay needs Accessibility permission and can use saved account data."}
            </p>
          </Field>
          {review ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={another}
                disabled={disabled}
                onChange={(e) => setAnother(e.currentTarget.checked)}
              />
              Record another test here after saving
            </label>
          ) : null}
          {pickerError ? <FieldError>{pickerError}</FieldError> : null}
          {add.error ? <FieldError>{add.error.message}</FieldError> : null}
          {saveHint ? (
            <p
              id="desktop-save-hint"
              role="status"
              className="text-xs leading-5 text-muted-foreground"
            >
              {saveHint}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                add.reset();
                setPickerError("");
                setExisting(!existing);
              }}
            >
              {existing ? <Monitor /> : <FolderCode />}
              {existing ? "Create a Mac test" : "Import code tests"}
            </Button>
            <Button
              type={existing || append ? "button" : "submit"}
              onClick={existing || append ? () => add.mutate() : undefined}
              disabled={!ready || add.isPending}
              aria-describedby={saveHint ? "desktop-save-hint" : undefined}
            >
              {add.isPending
                ? "Opening project…"
                : existing
                  ? "Trust project and open"
                  : append
                    ? "Trust and add test"
                    : recorded
                      ? "Save recording"
                      : "Create test"}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
