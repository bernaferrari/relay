import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { Button } from "@relay/ui-react/components/button";
import { Field, FieldError, FieldLabel } from "@relay/ui-react/components/field";
import { Input } from "@relay/ui-react/components/input";
import { FolderCode, FolderOpen, Monitor } from "lucide-react";
import { macTestSchema, requiresPointer, recordedCursorChat } from "@relay/protocol";
import { SelectField } from "../components/filter-select";
import { createE2EProjectService } from "../data/e2e-project-service";
import { controls, useDesktopRecording, RecordingPanel, ReplayPreview } from "./desktop-recording";

export function NewTestDesktop({ onBusy }: { onBusy(busy: boolean): void }) {
  const { platform, queryClient } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [existing, setExisting] = useState(false);
  const [app, setApp] = useState("");
  const [role, setRole] = useState("button");
  const [label, setLabel] = useState("");
  const [folder, setFolder] = useState("");
  const [project, setProject] = useState("");
  const path = (existing ? project : folder).trim();
  const capture = useDesktopRecording(platform.desktopRecorder);
  const recorded = capture.steps.length > 0;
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
            if (kind === "app") setApp(selected);
            else if (kind === "project") setProject(selected);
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
    role,
    label,
    ...(recorded ? { steps: capture.steps } : {}),
    ...(requiresPointer(capture.steps) && capture.physical ? { physicalInput: true } : {}),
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
      await navigate({ to: "/tests", search: { e2eProject: project.id } });
    },
  });
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-8 sm:pt-8 lg:pt-10">
      <form
        aria-label="Desktop test"
        className="mx-auto grid max-w-xl grid-cols-1 gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !add.isPending) add.mutate();
        }}
      >
        <div className="grid gap-2">
          <h2 className="text-2xl font-semibold tracking-tight">Test a desktop app</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {existing
              ? "Import a trusted e2e project for a native Mac app or Electron. Review the tests before you run them."
              : platform.desktopRecorder
                ? "Record actions or check a control on launch. E2E supports native Mac controls. Use CUA for accessible web content in desktop apps."
                : "Create a native macOS test that opens a fresh copy of your app and checks for a visible control."}
          </p>
        </div>
        {!existing ? (
          <>
            <Field>
              <FieldLabel htmlFor="desktop-app">App bundle ID or .app path</FieldLabel>
              <div className="flex items-center gap-2">
                <Input
                  id="desktop-app"
                  placeholder="com.apple.calculator"
                  value={app}
                  disabled={add.isPending || capture.active || recorded}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setApp(event.currentTarget.value)}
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
            {recorded && !capture.active ? (
              <h3 className="text-sm font-semibold -mb-3">Expected result</h3>
            ) : null}
            <div className="grid grid-cols-[auto_1fr] items-end gap-3">
              <SelectField
                label="Control"
                options={controls}
                value={role}
                onValueChange={setRole}
                disabled={add.isPending || capture.active}
              />
              <Field>
                <FieldLabel htmlFor="desktop-label">
                  {role === "id" ? "Test ID" : "Visible label"}
                </FieldLabel>
                <Input
                  id="desktop-label"
                  placeholder="7"
                  value={label}
                  maxLength={256}
                  disabled={add.isPending || capture.active}
                  autoComplete="off"
                  onChange={(event) => setLabel(event.currentTarget.value)}
                />
              </Field>
            </div>
            {recorded && details.success && !capture.active ? (
              <>
                {recordedCursorChat(details.data) ? (
                  <p className="text-sm text-muted-foreground">
                    Running this test signs in with a fresh profile and sends one real message.
                    Browser approval is required. The conversation can remain in account history.
                  </p>
                ) : null}
                <ReplayPreview test={details.data} />
              </>
            ) : null}
          </>
        ) : null}
        <Field>
          <FieldLabel htmlFor="desktop-folder">
            {existing ? "Project folder" : "New project folder"}
          </FieldLabel>
          <div className="flex items-center gap-2">
            <Input
              id="desktop-folder"
              value={existing ? project : folder}
              placeholder="/absolute/path/to/desktop-tests"
              autoComplete="off"
              spellCheck={false}
              disabled={add.isPending || capture.active}
              onChange={(event) => (existing ? setProject : setFolder)(event.currentTarget.value)}
            />
            {picker(existing ? "project" : "parent")}
          </div>
          {path && !path.startsWith("/") ? (
            <FieldError>Enter an absolute folder path.</FieldError>
          ) : null}
          <p className="text-sm leading-relaxed text-muted-foreground">
            {existing
              ? "Opening a project runs its configuration and test files on this computer. They can control your apps and devices."
              : "Choose a new folder. Replay opens a fresh app process and needs Accessibility permission. The app may retain saved data."}
          </p>
        </Field>
        {pickerError ? <FieldError>{pickerError}</FieldError> : null}
        {add.error ? <FieldError>{add.error.message}</FieldError> : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={add.isPending || capture.active}
            onClick={() => {
              add.reset();
              setExisting(!existing);
            }}
          >
            {existing ? <Monitor /> : <FolderCode />}
            {existing ? "Create a Mac test" : "Import code tests"}
          </Button>
          <Button type="submit" disabled={!ready || add.isPending}>
            {add.isPending
              ? "Opening project…"
              : existing
                ? "Trust project and open"
                : recorded
                  ? "Save recording"
                  : "Create test"}
          </Button>
        </div>
      </form>
    </div>
  );
}
